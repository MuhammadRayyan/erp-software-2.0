import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { customers, salesProformaLines, salesProformas } from "@/core/db/business-schema";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { buildDocumentListWhere, decoratePricedLine, loadLineLookups, logDocumentActivity, withProjectNames } from "@/modules/documents/engine/document-sql";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { documentInvoiceLinesInput, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import {
  cancelTradeDocument,
  deleteTradeDocument,
  issueTradeDocument,
  saveTradeDocument,
  type TradeDocumentConfig,
} from "@/modules/documents/engine/trade-document-engine";
import {
  assertProformaLinks,
  forgetInvoiceOfAnotherParty,
  currentProformaLinks,
  isLiveOrderStatus,
  linkProformaToInvoice,
  listProformasFor,
  proformaLinks,
  proformaDeleteRules,
  proformaOwnAmounts,
  proformaRequestHeader,
  SALES_PROFORMA_SIDE,
  storeProformaRequest,
} from "@/modules/proformas/proforma-engine";
import { orderInvoiceLinesInput } from "@/modules/sales-orders/order-invoicing";
import { createDraftInvoiceFromPart, getSalesOrder } from "@/modules/sales-orders/sales-order-service";
import { salesProformaInputSchema, type SalesProformaInput } from "./proforma-input";

/**
 * Pro forma invoices (sales, v77): ask a customer for money before the tax
 * invoice — all of the value, a percentage (a 40% advance) or an amount. Not a
 * tax invoice and never posted; see proforma-engine.ts for the shared rules.
 */

/** "invoiced" is no longer reached (v80 turned the old ones back to "sent"); kept for the shared status type. */
export type SalesProformaStatus = "draft" | "sent" | "invoiced" | "cancelled";
export type SalesProformaIntent = "draft" | "issue";

const text = (value: unknown) => (typeof value === "string" && value ? value : null);

export const salesProformaDocument: TradeDocumentConfig = {
  entityType: "sales_proforma",
  label: "pro forma invoice",
  module: "sales",
  numbering: "salesProforma",
  schema: salesProformaInputSchema,
  table: "sales_proformas",
  numberColumn: "proforma_number",
  statusColumn: "document_status",
  dateColumn: "proforma_date",
  expected: { column: "expiry_date", field: "expectedDate", empty: null },
  numberDetailKey: "proformaNumber",
  party: { table: "customers", column: "customer_id", field: "customerId", inactiveMessage: "Choose an active customer." },
  lines: {
    table: "sales_proforma_lines",
    parentColumn: "proforma_id",
    calculation: { accountTypeFilter: "income", taxDirection: "sales" },
    customFieldEntity: "sales_proforma_line",
  },
  // Never closed: a pro forma stays issued until cancelled (the engine needs a closed status; nothing sets it).
  statuses: { open: "sent", closed: "invoiced" },
  messages: {
    lockedStatuses: ["cancelled"],
    notEditable: "A cancelled pro forma invoice cannot be edited.",
    issueOnlyDraft: "Only a draft pro forma invoice can be issued.",
    closeOnlyOpen: "A pro forma invoice is not closed.",
    cancelClosed: "A pro forma invoice is not closed.",
  },
  activity: { saveIssueVerb: "Issued", issueVerb: "Issued", closeVerb: "Marked as invoiced", revisionSource: "pro forma invoice", revisionSourceIdKey: "sourceQuoteId" },
  revision: { headerTable: "sales_proformas", lineTable: "sales_proforma_lines", headerIdColumn: "id", lineHeaderIdColumn: "proforma_id", documentNumberColumn: "proforma_number" },
  withoutRevisions: true,
  ...proformaDeleteRules(SALES_PROFORMA_SIDE),
  extraHeader: (data) => ({
    subject: text(data.subject),
    sales_order_id: text(data.salesOrderId),
    sales_quote_id: text(data.salesQuoteId),
    ...proformaRequestHeader(data),
  }),
  afterSave: (sqlite, id) => storeProformaRequest(sqlite, SALES_PROFORMA_SIDE, id),
};

export function listSalesProformas(businessId: string, userId: string, filters?: { customerId?: string; from?: string; to?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { whereClause, params } = buildDocumentListWhere("p", { ...filters, partyId: filters?.customerId }, { party: "customer_id", date: "proforma_date" });
  const rows = sqlite.prepare(`SELECT p.id, p.proforma_number, p.customer_id, p.reference, p.request_mode, p.request_value, p.request_total_minor,
      p.subtotal_minor, p.tax_minor, p.total_minor, p.currency_code, p.sales_order_id, p.sales_invoice_id, p.project_id, c.name AS customer_name,
      p.proforma_date AS date, p.expiry_date AS expected_date, p.document_status AS documentStatus,
      so.order_number, si.invoice_number,
      (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, p.project_id)) FROM sales_proforma_lines l WHERE l.proforma_id = p.id) AS project_ids,
      COALESCE((SELECT SUM(r.amount_minor) FROM receipts r WHERE r.sales_proforma_id = p.id AND r.document_status = 'posted' AND r.currency_code = p.currency_code), 0) AS paid_minor,
      cur.minor_unit AS currency_minor_unit
    FROM sales_proformas p INNER JOIN customers c ON c.id = p.customer_id
    INNER JOIN currencies cur ON cur.code = p.currency_code
    LEFT JOIN sales_orders so ON so.id = p.sales_order_id
    LEFT JOIN sales_invoices si ON si.id = p.sales_invoice_id
    ${whereClause}
    ORDER BY p.proforma_date DESC, p.created_at DESC`).all(...params) as {
      id: string; proforma_number: string; customer_id: string; customer_name: string; date: string; expected_date: string | null;
      reference: string | null; documentStatus: SalesProformaStatus; request_mode: string; request_value: string;
      request_total_minor: number; subtotal_minor: number; tax_minor: number; total_minor: number; paid_minor: number;
      currency_code: string; currency_minor_unit: number; order_number: string | null; invoice_number: string | null;
      sales_order_id: string | null; sales_invoice_id: string | null; project_id: string | null; project_ids: string | null;
    }[];
  return withProjectNames(sqlite, rows);
}

export function getSalesProforma(businessId: string, userId: string, proformaId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ proforma: salesProformas, customer: customers }).from(salesProformas)
    .innerJoin(customers, eq(customers.id, salesProformas.customerId)).where(eq(salesProformas.id, proformaId)).get();
  if (!header) return null;
  const lines = context.db.select().from(salesProformaLines).where(eq(salesProformaLines.proformaId, proformaId)).orderBy(asc(salesProformaLines.position)).all();
  const lookups = loadLineLookups(context.sqlite);
  const customFields = getCustomFieldValuesForEntities(businessId, userId, "sales_proforma_line", lines.map((line) => line.id));
  const { proforma } = header;
  return {
    ...header,
    project: proforma.projectId ? lookups.projectById.get(proforma.projectId) ?? null : null,
    lines: lines.map((line) => decoratePricedLine(line, lookups, { headerProjectId: proforma.projectId, customFields })),
    links: proformaLinks(context.sqlite, SALES_PROFORMA_SIDE, {
      id: proforma.id, orderId: proforma.salesOrderId, quoteId: proforma.salesQuoteId, invoiceId: proforma.salesInvoiceId, currencyCode: proforma.currencyCode,
    }),
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, proforma.currencyCode),
  };
}

export function saveSalesProforma(businessId: string, userId: string, input: SalesProformaInput, intent: SalesProformaIntent, proformaId?: string) {
  const data = salesProformaInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  assertProformaLinks(sqlite, SALES_PROFORMA_SIDE, { partyId: data.customerId, orderId: data.salesOrderId, quoteId: data.salesQuoteId, currencyCode: data.currencyCode }, currentProformaLinks(sqlite, SALES_PROFORMA_SIDE, proformaId));
  const savedId = saveTradeDocument(salesProformaDocument, businessId, userId, input, intent, proformaId);
  forgetInvoiceOfAnotherParty(sqlite, SALES_PROFORMA_SIDE, savedId);
  return savedId;
}

export function issueSalesProforma(businessId: string, userId: string, proformaId: string) {
  issueTradeDocument(salesProformaDocument, businessId, userId, proformaId);
}

export function cancelSalesProforma(businessId: string, userId: string, proformaId: string) {
  cancelTradeDocument(salesProformaDocument, businessId, userId, proformaId);
}

export function deleteSalesProforma(businessId: string, userId: string, proformaId: string) {
  deleteTradeDocument(salesProformaDocument, businessId, userId, proformaId);
}

/** The pro forma's choice as the invoice dialog's starting point: what it asked for. */
export function proformaInvoiceChoice(proforma: { requestMode: string; requestValue: string; requestIncludesVat: boolean }): OrderInvoiceChoice {
  if (proforma.requestMode === "percentage") return { mode: "percentage", value: proforma.requestValue };
  if (proforma.requestMode === "amount") return { mode: "amount", value: proforma.requestValue, amountIncludesVat: proforma.requestIncludesVat };
  return { mode: "remaining" };
}

/** The order the invoice will count towards, when the pro forma names one that can still be invoiced. */
function liveOrder(businessId: string, userId: string, orderId: string | null) {
  const order = orderId ? getSalesOrder(businessId, userId, orderId) : null;
  return order && isLiveOrderStatus(SALES_PROFORMA_SIDE, order.order.documentStatus) ? order : null;
}

type SalesProformaRecord = NonNullable<ReturnType<typeof getSalesProforma>>;

/**
 * The lines of the invoice copied from a pro forma: through its order when it
 * has a live one (the invoice is the order's and counts towards it, after what
 * is already invoiced), else from the pro forma's own lines.
 */
function invoiceLinesFromProforma(businessId: string, userId: string, record: SalesProformaRecord, choice: OrderInvoiceChoice) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const order = liveOrder(businessId, userId, record.proforma.salesOrderId);
  if (order) return { orderId: order.order.id, part: orderInvoiceLinesInput(sqlite, order, choice) };
  return {
    orderId: null,
    part: documentInvoiceLinesInput(sqlite, SALES_PROFORMA_SIDE, { order: { id: record.proforma.id, currencyCode: record.proforma.currencyCode }, lines: record.lines }, choice),
  };
}

/** Where the invoice dialog stands: the amounts of the order the invoice will count towards, or of the pro forma itself. */
export function salesProformaInvoicingBasis(businessId: string, userId: string, record: SalesProformaRecord) {
  const order = liveOrder(businessId, userId, record.proforma.salesOrderId);
  if (order) return { noun: "order", amounts: order.invoicing.amounts, amountsIncludeTax: order.order.amountsIncludeTax };
  return { noun: "pro forma", amounts: proformaOwnAmounts(record.proforma), amountsIncludeTax: record.proforma.amountsIncludeTax };
}

export function previewInvoiceFromSalesProforma(businessId: string, userId: string, proformaId: string, choice: OrderInvoiceChoice) {
  const record = getSalesProforma(businessId, userId, proformaId);
  if (!record) throw new Error("Pro forma invoice not found.");
  return invoiceLinesFromProforma(businessId, userId, record, choice).part.preview;
}

/**
 * Copies an issued pro forma's values to a draft tax invoice (the order's when
 * it names a live one). The pro forma only remembers the invoice ("copied
 * to"); it stays issued and can be copied again. Returns the invoice's id.
 */
export function createInvoiceFromSalesProforma(businessId: string, userId: string, proformaId: string, choice: OrderInvoiceChoice) {
  assertMutationPermission(businessId, userId, "sales", "create");
  const record = getSalesProforma(businessId, userId, proformaId);
  if (!record) throw new Error("Pro forma invoice not found.");
  if (record.proforma.documentStatus !== "sent") throw new Error("Only an issued pro forma invoice can be copied to an invoice.");
  const { sqlite } = getBusinessDb(businessId, userId);
  const { proforma } = record;
  const { orderId, part } = invoiceLinesFromProforma(businessId, userId, record, choice);
  const invoiceId = createDraftInvoiceFromPart(businessId, userId, proforma, part, { salesOrderId: orderId ?? "", quoteId: orderId ? "" : proforma.salesQuoteId ?? "" });
  linkProformaToInvoice(sqlite, SALES_PROFORMA_SIDE, proformaId, invoiceId);
  logDocumentActivity(businessId, "convert", { userId, action: "updated", entityType: "sales_proforma", entityId: proformaId, entityNumber: proforma.proformaNumber, summary: `Copied pro forma invoice ${proforma.proformaNumber} to an invoice`, details: { invoiceId }, sqlite });
  return invoiceId;
}

/** Pro formas made for a sales order or quote, or copied to an invoice (shown there). */
export function listSalesProformasFor(businessId: string, userId: string, link: "order" | "quote" | "invoice", documentId: string) {
  return listProformasFor(getBusinessDb(businessId, userId).sqlite, SALES_PROFORMA_SIDE, link, documentId);
}
