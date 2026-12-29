import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { customers, salesProformaLines, salesProformas } from "@/core/db/business-schema";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { decoratePricedLine, loadLineLookups } from "@/modules/documents/engine/document-sql";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { documentInvoiceLinesInput, getProformaInvoicing, liveOrderOfQuote, SALES_ORDER_SIDE, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import {
  cancelTradeDocument,
  deleteTradeDocument,
  issueTradeDocument,
  reopenTradeDocument,
  saveTradeDocument,
  tradeDocumentState,
  type TradeDocumentConfig,
} from "@/modules/documents/engine/trade-document-engine";
import {
  assertProformaLinks,
  forgetInvoiceOfAnotherParty,
  currentProformaLinks,
  isDeadStatus,
  isLiveOrderStatus,
  linkProformaToInvoice,
  listProformasFor,
  proformaLinks,
  proformaRequestHeader,
  proformaStartChoice,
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
    notEditable: "This pro forma is cancelled. Reopen it to change it.",
    issueOnlyDraft: "Only a draft pro forma invoice can be issued.",
    closeOnlyOpen: "A pro forma invoice is not closed.",
    cancelClosed: "A pro forma invoice is not closed.",
  },
  activity: { saveIssueVerb: "Issued", issueVerb: "Issued", closeVerb: "Marked as invoiced", revisionSource: "pro forma invoice", revisionSourceIdKey: "sourceQuoteId" },
  revision: { headerTable: "sales_proformas", lineTable: "sales_proforma_lines", headerIdColumn: "id", lineHeaderIdColumn: "proforma_id", documentNumberColumn: "proforma_number" },
  withoutRevisions: true,
  extraHeader: (data) => ({
    subject: text(data.subject),
    sales_order_id: text(data.salesOrderId),
    sales_quote_id: text(data.salesQuoteId),
    ...proformaRequestHeader(data),
  }),
  afterSave: (sqlite, id) => storeProformaRequest(sqlite, SALES_PROFORMA_SIDE, id),
};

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
      orderId: proforma.salesOrderId, quoteId: proforma.salesQuoteId, invoiceId: proforma.salesInvoiceId,
    }),
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, proforma.currencyCode),
    state: tradeDocumentState(salesProformaDocument, businessId, userId, proformaId),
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

/** A cancelled pro forma is issued again (a draft when it never was). */
export function reopenSalesProforma(businessId: string, userId: string, proformaId: string) {
  reopenTradeDocument(salesProformaDocument, businessId, userId, proformaId);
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

/**
 * The order the invoice will count towards: the one the pro forma names (none
 * while that is a draft), else the one made from its quote since. `notice`:
 * why the quote's order is not taken.
 */
function liveOrder(businessId: string, userId: string, proforma: SalesProformaRecord["proforma"]) {
  const named = proforma.salesOrderId ? getSalesOrder(businessId, userId, proforma.salesOrderId) : null;
  if (named && !isDeadStatus(named.order.documentStatus)) return { order: isLiveOrderStatus(SALES_PROFORMA_SIDE, named.order.documentStatus) ? named : null, notice: "" };
  const { orderId, notice } = liveOrderOfQuote(getBusinessDb(businessId, userId).sqlite, SALES_ORDER_SIDE, proforma.salesQuoteId, proforma.customerId, proforma.currencyCode);
  return { order: orderId ? getSalesOrder(businessId, userId, orderId) : null, notice };
}

type SalesProformaRecord = NonNullable<ReturnType<typeof getSalesProforma>>;

/**
 * The lines of the invoice copied from a pro forma: through its order when it
 * has a live one (the invoice is the order's and counts towards it, after what
 * is already invoiced), else from the pro forma's own lines.
 */
function invoiceLinesFromProforma(businessId: string, userId: string, record: SalesProformaRecord, choice: OrderInvoiceChoice) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { order } = liveOrder(businessId, userId, record.proforma);
  if (order) return { order: order.order, part: orderInvoiceLinesInput(sqlite, order, choice) };
  return {
    order: null,
    part: documentInvoiceLinesInput(sqlite, SALES_ORDER_SIDE, SALES_PROFORMA_SIDE, { order: { id: record.proforma.id, currencyCode: record.proforma.currencyCode }, lines: record.lines }, choice, getProformaInvoicing(sqlite, SALES_ORDER_SIDE, record.proforma.id)),
  };
}

/**
 * Where the invoice dialog stands: the amounts of the order the invoice will
 * count towards, or of the pro forma itself; what it starts on; and without an
 * order, the invoices already made (`invoices`; `copied`: from this pro forma).
 */
export function salesProformaInvoicingBasis(businessId: string, userId: string, record: SalesProformaRecord) {
  const { order, notice } = liveOrder(businessId, userId, record.proforma);
  const { proforma } = record;
  const start = (copied: boolean, remainingMinor: number) => proformaStartChoice(proformaInvoiceChoice(proforma), proforma.requestSubtotalMinor, { copied, remainingMinor });
  if (order) {
    const copied = order.relatedInvoices.some((invoice) => invoice.id === proforma.salesInvoiceId && invoice.payment_status !== "credited");
    return { noun: "order", amounts: order.invoicing.amounts, amountsIncludeTax: order.order.amountsIncludeTax, notice, invoices: [], copied, start: start(copied, order.invoicing.remainingMinor) };
  }
  const { invoicing, invoices, copied } = getProformaInvoicing(getBusinessDb(businessId, userId).sqlite, SALES_ORDER_SIDE, proforma.id);
  return { noun: "pro forma", amounts: invoicing.amounts, amountsIncludeTax: proforma.amountsIncludeTax, notice, invoices, copied, start: start(copied, invoicing.remainingMinor) };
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
  const { order, part } = invoiceLinesFromProforma(businessId, userId, record, choice);
  // The order's lines come with the order's prices (with or without VAT), and its customer's PO number.
  const source = order ? { ...proforma, amountsIncludeTax: order.amountsIncludeTax, reference: proforma.reference || order.reference } : proforma;
  const invoiceId = createDraftInvoiceFromPart(businessId, userId, source, part, { salesOrderId: order?.id ?? "", quoteId: order ? "" : proforma.salesQuoteId ?? "" }, ["sales_proformas", proformaId]);
  linkProformaToInvoice(sqlite, SALES_PROFORMA_SIDE, proformaId, invoiceId);
  recordActivity(businessId, { userId, action: "updated", entityType: "sales_proforma", entityId: proformaId, entityNumber: proforma.proformaNumber, summary: `Copied pro forma invoice ${proforma.proformaNumber} to an invoice`, details: { invoiceId }, sqlite });
  return invoiceId;
}

/** Pro formas made for a sales order or quote, or copied to an invoice (shown there). */
export function listSalesProformasFor(businessId: string, userId: string, link: "order" | "quote" | "invoice", documentId: string) {
  return listProformasFor(getBusinessDb(businessId, userId).sqlite, SALES_PROFORMA_SIDE, link, documentId);
}
