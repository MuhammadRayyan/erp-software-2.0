import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { purchaseProformaLines, purchaseProformas, suppliers } from "@/core/db/business-schema";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { buildDocumentListWhere, decoratePricedLine, loadLineLookups, logDocumentActivity, withProjectNames } from "@/modules/documents/engine/document-sql";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { documentInvoiceLinesInput, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import {
  cancelTradeDocument,
  closeTradeDocument,
  deleteTradeDocument,
  issueTradeDocument,
  saveTradeDocument,
  type TradeDocumentConfig,
} from "@/modules/documents/engine/trade-document-engine";
import { assertProformaLinks, listProformasFor, proformaLinks, PURCHASE_PROFORMA_SIDE, storeProformaRequest } from "@/modules/proformas/proforma-engine";
import { purchaseOrderBillLinesInput } from "@/modules/purchase-orders/order-billing";
import { getPurchaseOrder } from "@/modules/purchase-orders/purchase-order-service";
import { purchaseProformaInputSchema, type PurchaseProformaInput } from "./proforma-input";

/**
 * Supplier pro formas (v77): a supplier's pro forma invoice asking us for
 * money (an advance) before their tax invoice, recorded with its number as the
 * reference. Never posted; see proforma-engine.ts for the shared rules.
 */

export type PurchaseProformaStatus = "draft" | "sent" | "invoiced" | "cancelled";
export type PurchaseProformaIntent = "draft" | "issue";

const text = (value: unknown) => (typeof value === "string" && value ? value : null);

export const purchaseProformaDocument: TradeDocumentConfig = {
  entityType: "purchase_proforma",
  label: "supplier pro forma",
  module: "purchases",
  numbering: "purchaseProforma",
  schema: purchaseProformaInputSchema,
  table: "purchase_proformas",
  numberColumn: "proforma_number",
  statusColumn: "document_status",
  dateColumn: "proforma_date",
  expected: { column: "expiry_date", field: "expectedDate", empty: null },
  numberDetailKey: "proformaNumber",
  party: { table: "suppliers", column: "supplier_id", field: "supplierId", inactiveMessage: "Choose an active supplier." },
  lines: {
    table: "purchase_proforma_lines",
    parentColumn: "proforma_id",
    calculation: { accountTypeFilter: "expense", taxDirection: "purchases" },
    customFieldEntity: "purchase_proforma_line",
  },
  statuses: { open: "sent", closed: "invoiced" },
  messages: {
    lockedStatuses: ["invoiced", "cancelled"],
    notEditable: "An invoiced or cancelled supplier pro forma cannot be edited.",
    issueOnlyDraft: "Only a draft supplier pro forma can be recorded.",
    closeOnlyOpen: "Only a recorded supplier pro forma can be marked as invoiced.",
    cancelClosed: "An invoiced supplier pro forma cannot be cancelled.",
  },
  activity: { saveIssueVerb: "Recorded", issueVerb: "Recorded", closeVerb: "Marked as invoiced", revisionSource: "supplier pro forma", revisionSourceIdKey: "sourceQuoteId" },
  revision: { headerTable: "purchase_proformas", lineTable: "purchase_proforma_lines", headerIdColumn: "id", lineHeaderIdColumn: "proforma_id", documentNumberColumn: "proforma_number" },
  withoutRevisions: true,
  extraHeader: (data) => ({
    subject: text(data.subject),
    purchase_order_id: text(data.purchaseOrderId),
    purchase_quote_id: text(data.purchaseQuoteId),
    request_mode: (data.requestMode as string) || "full",
    request_value: data.requestMode === "full" ? "" : String(data.requestValue ?? "").trim(),
    request_includes_vat: data.requestMode === "amount" && data.requestIncludesVat ? 1 : 0,
    show_full_value: data.showFullValue === false ? 0 : 1,
  }),
  afterSave: (sqlite, id) => storeProformaRequest(sqlite, PURCHASE_PROFORMA_SIDE, id),
};

export function listPurchaseProformas(businessId: string, userId: string, filters?: { supplierId?: string; from?: string; to?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { whereClause, params } = buildDocumentListWhere("p", { ...filters, partyId: filters?.supplierId }, { party: "supplier_id", date: "proforma_date" });
  const rows = sqlite.prepare(`SELECT p.*, s.name AS supplier_name,
      p.proforma_date AS date, p.expiry_date AS expected_date, p.document_status AS documentStatus,
      po.order_number, pi.internal_number AS invoice_number,
      (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, p.project_id)) FROM purchase_proforma_lines l WHERE l.proforma_id = p.id) AS project_ids,
      COALESCE((SELECT SUM(sp.amount_minor) FROM supplier_payments sp WHERE sp.purchase_proforma_id = p.id AND sp.document_status = 'posted' AND sp.currency_code = p.currency_code), 0) AS paid_minor,
      cur.minor_unit AS currency_minor_unit
    FROM purchase_proformas p INNER JOIN suppliers s ON s.id = p.supplier_id
    INNER JOIN currencies cur ON cur.code = p.currency_code
    LEFT JOIN purchase_orders po ON po.id = p.purchase_order_id
    LEFT JOIN purchase_invoices pi ON pi.id = p.purchase_invoice_id
    ${whereClause}
    ORDER BY p.proforma_date DESC, p.created_at DESC`).all(...params) as {
      id: string; proforma_number: string; supplier_id: string; supplier_name: string; date: string; expected_date: string | null;
      reference: string | null; documentStatus: PurchaseProformaStatus; request_mode: string; request_value: string;
      request_total_minor: number; subtotal_minor: number; tax_minor: number; total_minor: number; paid_minor: number;
      currency_code: string; currency_minor_unit: number; order_number: string | null; invoice_number: string | null;
      purchase_order_id: string | null; purchase_invoice_id: string | null; project_id: string | null; project_ids: string | null;
    }[];
  return withProjectNames(sqlite, rows);
}

export function getPurchaseProforma(businessId: string, userId: string, proformaId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ proforma: purchaseProformas, supplier: suppliers }).from(purchaseProformas)
    .innerJoin(suppliers, eq(suppliers.id, purchaseProformas.supplierId)).where(eq(purchaseProformas.id, proformaId)).get();
  if (!header) return null;
  const lines = context.db.select().from(purchaseProformaLines).where(eq(purchaseProformaLines.proformaId, proformaId)).orderBy(asc(purchaseProformaLines.position)).all();
  const lookups = loadLineLookups(context.sqlite);
  const customFields = getCustomFieldValuesForEntities(businessId, userId, "purchase_proforma_line", lines.map((line) => line.id));
  const { proforma } = header;
  return {
    ...header,
    project: proforma.projectId ? lookups.projectById.get(proforma.projectId) ?? null : null,
    lines: lines.map((line) => decoratePricedLine(line, lookups, { headerProjectId: proforma.projectId, customFields })),
    links: proformaLinks(context.sqlite, PURCHASE_PROFORMA_SIDE, {
      id: proforma.id, orderId: proforma.purchaseOrderId, quoteId: proforma.purchaseQuoteId, invoiceId: proforma.purchaseInvoiceId, currencyCode: proforma.currencyCode,
    }),
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, proforma.currencyCode),
  };
}

export function savePurchaseProforma(businessId: string, userId: string, input: PurchaseProformaInput, intent: PurchaseProformaIntent, proformaId?: string) {
  const data = purchaseProformaInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const current = proformaId
    ? (sqlite.prepare("SELECT purchase_order_id AS orderId, purchase_quote_id AS quoteId FROM purchase_proformas WHERE id = ?").get(proformaId) as { orderId: string | null; quoteId: string | null } | undefined)
    : undefined;
  assertProformaLinks(sqlite, PURCHASE_PROFORMA_SIDE, { partyId: data.supplierId, orderId: data.purchaseOrderId, quoteId: data.purchaseQuoteId, currencyCode: data.currencyCode }, current);
  return saveTradeDocument(purchaseProformaDocument, businessId, userId, input, intent, proformaId);
}

export function issuePurchaseProforma(businessId: string, userId: string, proformaId: string) {
  issueTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

export function markPurchaseProformaInvoiced(businessId: string, userId: string, proformaId: string) {
  closeTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

export function cancelPurchaseProforma(businessId: string, userId: string, proformaId: string) {
  cancelTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

export function deletePurchaseProforma(businessId: string, userId: string, proformaId: string) {
  deleteTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

export function reopenPurchaseProforma(businessId: string, userId: string, proformaId: string) {
  assertMutationPermission(businessId, userId, "purchases", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare(`SELECT p.proforma_number, p.document_status, pi.internal_number AS invoice_number, pi.document_status AS invoice_status
    FROM purchase_proformas p LEFT JOIN purchase_invoices pi ON pi.id = p.purchase_invoice_id WHERE p.id = ?`).get(proformaId) as
    { proforma_number: string; document_status: string; invoice_number: string | null; invoice_status: string | null } | undefined;
  if (!row) throw new Error("Supplier pro forma not found.");
  if (row.document_status !== "invoiced") throw new Error("Only an invoiced supplier pro forma can be reopened.");
  if (row.invoice_number && row.invoice_status !== "void") throw new Error(`It was copied to purchase invoice ${row.invoice_number}: void or delete that invoice to reopen it.`);
  sqlite.prepare("UPDATE purchase_proformas SET document_status = 'sent', purchase_invoice_id = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), proformaId);
  logDocumentActivity(businessId, "reopen", { userId, action: "updated", entityType: "purchase_proforma", entityId: proformaId, entityNumber: row.proforma_number, summary: `Reopened supplier pro forma ${row.proforma_number}`, sqlite });
}

function liveOrder(businessId: string, userId: string, orderId: string | null) {
  const order = orderId ? getPurchaseOrder(businessId, userId, orderId) : null;
  return order && (order.order.status === "issued" || order.order.status === "closed") ? order : null;
}

/**
 * The supplier's invoice copied from their pro forma, as bill form input:
 * through the purchase order when it has a live one (the bill is the order's
 * and counts towards it), else from the pro forma's own lines.
 */
export function purchaseProformaBillInput(businessId: string, userId: string, proformaId: string, choice: OrderInvoiceChoice) {
  const record = getPurchaseProforma(businessId, userId, proformaId);
  if (!record) throw new Error("Supplier pro forma not found.");
  if (record.proforma.documentStatus !== "sent") throw new Error("Only a recorded supplier pro forma can be copied to a purchase invoice.");
  const { sqlite } = getBusinessDb(businessId, userId);
  const order = liveOrder(businessId, userId, record.proforma.purchaseOrderId);
  const part = order
    ? purchaseOrderBillLinesInput(sqlite, order, choice)
    : documentInvoiceLinesInput(sqlite, { table: "purchase_proformas", lineTable: "purchase_proforma_lines", lineParent: "proforma_id", selfAssessable: true },
        { order: { id: record.proforma.id, currencyCode: record.proforma.currencyCode }, lines: record.lines }, choice);
  return { record, orderId: order ? order.order.id : null, part };
}

/** Where the bill dialog stands: the amounts of the purchase order the bill will count towards, or of the pro forma itself. */
export function purchaseProformaInvoicingBasis(businessId: string, userId: string, proformaId: string) {
  const record = getPurchaseProforma(businessId, userId, proformaId);
  if (!record) return null;
  const order = liveOrder(businessId, userId, record.proforma.purchaseOrderId);
  if (order) return { noun: "order", amounts: order.invoicing.amounts, amountsIncludeTax: order.order.amountsIncludeTax };
  const { subtotalMinor, taxMinor, totalMinor } = record.proforma;
  const full = { net: subtotalMinor, vat: taxMinor, total: totalMinor };
  const none = { net: 0, vat: 0, total: 0 };
  return { noun: "pro forma", amounts: { ordered: full, invoiced: none, inDraft: none, remaining: full }, amountsIncludeTax: record.proforma.amountsIncludeTax };
}

export function previewBillFromPurchaseProforma(businessId: string, userId: string, proformaId: string, choice: OrderInvoiceChoice) {
  return purchaseProformaBillInput(businessId, userId, proformaId, choice).part.preview;
}

export function listPurchaseProformasFor(businessId: string, userId: string, link: "order" | "quote", documentId: string) {
  return listProformasFor(getBusinessDb(businessId, userId).sqlite, PURCHASE_PROFORMA_SIDE, link, documentId);
}
