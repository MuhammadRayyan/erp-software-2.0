import type { TradeSaveOptions } from "@/modules/documents/engine/trade-document-engine";
import { listRelatedPurchaseInvoices } from "@/modules/purchase-invoices/related-invoices";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { purchaseQuoteLines, purchaseQuotes, suppliers } from "@/core/db/business-schema";
import { purchaseQuoteInputSchema, type PurchaseQuoteInput } from "./purchase-quote-input";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { NOT_INVOICED, listPurchaseOrderBilling } from "@/modules/purchase-orders/order-billing";
import { buildDocumentListWhere, decoratePricedLine, firstReference, inForceSql, loadLineLookups, quoteFamilySql, withProjectNames } from "@/modules/documents/engine/document-sql";
import {
  cancelTradeDocument,
  closeTradeDocument,
  declineTradeDocument,
  reopenTradeDocument,
  createTradeDocumentRevision,
  makeTradeDocumentRevisionCurrent,
  deleteTradeDocument,
  issueTradeDocument,
  listTradeDocumentRevisions,
  saveTradeDocument,
  tradeDocumentState,
  type TradeDocumentConfig,
} from "@/modules/documents/engine/trade-document-engine";

export type PurchaseQuoteStatus = "draft" | "pending_approval" | "sent" | "accepted" | "rejected" | "superseded" | "cancelled";
export type PurchaseQuoteIntent = "draft" | "issue";

export const purchaseQuoteDocument: TradeDocumentConfig = {
  entityType: "purchase_quote",
  label: "purchase quote",
  module: "purchases",
  numbering: "purchaseQuote",
  schema: purchaseQuoteInputSchema,
  table: "purchase_quotes",
  numberColumn: "quote_number",
  statusColumn: "document_status",
  dateColumn: "quote_date",
  expected: { column: "expiry_date", field: "expiryDate", empty: "" },
  numberDetailKey: "quoteNumber",
  extraHeader: (data) => ({ subject: typeof data.subject === "string" && data.subject ? data.subject : null }),
  party: { table: "suppliers", column: "supplier_id", field: "supplierId", inactiveMessage: "Choose an active supplier." },
  lines: {
    table: "purchase_quote_lines",
    parentColumn: "quote_id",
    calculation: { accountTypeFilter: "expense", taxDirection: "purchases" },
    customFieldEntity: "purchase_quote_line",
  },
  statuses: { open: "sent", closed: "accepted", declined: "rejected" },
  messages: {
    lockedStatuses: ["rejected", "cancelled"],
    notEditable: "This quote is declined or cancelled. Reopen it to change it.",
    issueOnlyDraft: "Only a draft purchase quote can be issued.",
    closeOnlyOpen: "Only an issued purchase quote can be accepted.",
    cancelClosed: "This quote is accepted. Reopen it first, then cancel it.",
  },
  activity: { saveIssueVerb: "Issued", issueVerb: "Issued", closeVerb: "Accepted", revisionSource: "purchase quote", revisionSourceIdKey: "sourceQuoteId" },
  revision: { headerTable: "purchase_quotes", lineTable: "purchase_quote_lines", headerIdColumn: "id", lineHeaderIdColumn: "quote_id", documentNumberColumn: "quote_number" },
  newRevisionFamily: true,
  wordsWhenClosed: true,
  followers: [
    { table: "purchase_proformas", column: "purchase_quote_id", numberColumn: "proforma_number", label: "supplier pro forma" },
    { table: "purchase_orders", column: "purchase_quote_id", numberColumn: "order_number", label: "order", draftStatus: "status" },
  ],
  referencedBy: (sqlite, quoteId) => firstReference(sqlite, quoteId, [
    { table: "purchase_orders", column: "purchase_quote_id", numberColumn: "order_number", label: "order" },
    { table: "goods_receipts", column: "purchase_quote_id", numberColumn: "receipt_number", label: "goods receipt" },
  ]),
  liveDownstream(sqlite, quoteId, beyondDraft) {
    const order = sqlite.prepare(`SELECT o.order_number FROM purchase_orders o WHERE o.purchase_quote_id = ? AND ${inForceSql("o", "status")} ${beyondDraft ? "AND o.status <> 'draft'" : ""} LIMIT 1`).pluck().get(quoteId) as string | undefined;
    return order ? `order ${order}` : null;
  },
  deliveredOn: (sqlite, quoteId) => sqlite.prepare(`SELECT id, receipt_number AS number, supplier_id AS partyId FROM goods_receipts WHERE purchase_quote_id IN (${quoteFamilySql("purchase_quotes")}) AND document_status = 'posted' ORDER BY date, created_at`).all(quoteId) as { id: string; number: string; partyId: string }[],
};

export function listPurchaseQuotes(
  businessId: string,
  userId: string,
  filters?: { supplierId?: string; from?: string; to?: string; onlyLatest?: boolean },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { whereClause, params } = buildDocumentListWhere("pq", { ...filters, partyId: filters?.supplierId }, { party: "supplier_id", date: "quote_date" });
  const rows = sqlite.prepare(`SELECT pq.*, s.name AS supplier_name,
    pq.quote_date AS date, pq.expiry_date AS expected_date, pq.document_status AS documentStatus,
    COALESCE(pq.revision_number, 0) AS revision_number,
    COALESCE(pq.is_latest_revision, 1) AS is_latest_revision,
    (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, pq.project_id)) FROM purchase_quote_lines l WHERE l.quote_id = pq.id) AS project_ids,
    (SELECT COUNT(*) FROM purchase_orders po WHERE po.purchase_quote_id = pq.id AND ${inForceSql("po", "status")}) AS order_count,
    cur.minor_unit AS currency_minor_unit
    FROM purchase_quotes pq INNER JOIN suppliers s ON s.id = pq.supplier_id
    INNER JOIN currencies cur ON cur.code = pq.currency_code ${whereClause}
    ORDER BY pq.quote_date DESC, pq.created_at DESC, pq.rowid DESC`).all(...params) as {
      id: string; quote_number: string; base_quote_number: string | null; root_quote_id: string | null;
      revision_number: number; is_latest_revision: number;
      supplier_id: string; supplier_name: string; date: string;
      expected_date: string | null; reference: string | null;
      documentStatus: PurchaseQuoteStatus; subtotal_minor: number; tax_minor: number; total_minor: number; currency_code: string; currency_minor_unit: number;
      created_by: string; created_at: string; updated_at: string;
      order_count: number; project_id: string | null; project_ids: string | null;
    }[];
  return withProjectNames(sqlite, rows);
}

/** Every bill of the quote, made through one of its orders, with that order (the purchase quote page's "Invoices"). */
export function listPurchaseQuoteInvoices(businessId: string, userId: string, quoteId: string) {
  return listRelatedPurchaseInvoices(getBusinessDb(businessId, userId).sqlite, { quoteId });
}

export function getPurchaseQuote(businessId: string, userId: string, quoteId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ quote: purchaseQuotes, supplier: suppliers }).from(purchaseQuotes)
    .innerJoin(suppliers, eq(suppliers.id, purchaseQuotes.supplierId)).where(eq(purchaseQuotes.id, quoteId)).get();
  if (!header) return null;
  const lines = context.db.select().from(purchaseQuoteLines).where(eq(purchaseQuoteLines.quoteId, quoteId)).orderBy(asc(purchaseQuoteLines.position)).all();
  const lookups = loadLineLookups(context.sqlite);
  const orders = context.sqlite
    .prepare(`SELECT id, order_number, date, status, total_minor, currency_code FROM purchase_orders WHERE purchase_quote_id = ? AND ${inForceSql("purchase_orders", "status")} ORDER BY created_at`)
    .all(quoteId) as { id: string; order_number: string; date: string; status: string; total_minor: number; currency_code: string }[];
  const billing = listPurchaseOrderBilling(context.sqlite, orders.map((order) => order.id));
  const linkedOrders = orders.map((order) => {
    const summary = billing.get(order.id) ?? NOT_INVOICED;
    return { ...order, invoicing_status: summary.status, invoiced_minor: summary.invoicedTotalMinor };
  });
  // Bills made through one of this quote's orders.
  const linkedInvoices = context.sqlite
    .prepare(
      `SELECT id, internal_number, document_status, total_minor, currency_code FROM purchase_invoices
       WHERE document_status <> 'void'
         AND purchase_order_id IN (SELECT id FROM purchase_orders WHERE purchase_quote_id = ? AND ${inForceSql("purchase_orders", "status")})
       ORDER BY invoice_date, created_at`
    )
    .all(quoteId) as { id: string; internal_number: string; document_status: string; total_minor: number; currency_code: string }[];
  const customFields = getCustomFieldValuesForEntities(businessId, userId, "purchase_quote_line", lines.map((l) => l.id));
  return {
    ...header,
    project: header.quote.projectId ? lookups.projectById.get(header.quote.projectId) ?? null : null,
    lines: lines.map((line) => decoratePricedLine(line, lookups, { headerProjectId: header.quote.projectId, customFields })),
    linkedOrders,
    linkedInvoices,
    state: tradeDocumentState(purchaseQuoteDocument, businessId, userId, quoteId),
  };
}

export function savePurchaseQuote(businessId: string, userId: string, input: PurchaseQuoteInput, intent: PurchaseQuoteIntent, quoteId?: string, options?: Pick<TradeSaveOptions, "copiedCurrency">) {
  return saveTradeDocument(purchaseQuoteDocument, businessId, userId, input, intent, quoteId, options);
}

export function issuePurchaseQuote(businessId: string, userId: string, quoteId: string) {
  issueTradeDocument(purchaseQuoteDocument, businessId, userId, quoteId);
}

export function closePurchaseQuote(businessId: string, userId: string, quoteId: string) {
  closeTradeDocument(purchaseQuoteDocument, businessId, userId, quoteId);
}

export function declinePurchaseQuote(businessId: string, userId: string, quoteId: string) {
  declineTradeDocument(purchaseQuoteDocument, businessId, userId, quoteId);
}

/** Accepted by mistake, declined or cancelled: issued again, or a draft when it never was. */
export function reopenPurchaseQuote(businessId: string, userId: string, quoteId: string) {
  reopenTradeDocument(purchaseQuoteDocument, businessId, userId, quoteId);
}

export function cancelPurchaseQuote(businessId: string, userId: string, quoteId: string) {
  cancelTradeDocument(purchaseQuoteDocument, businessId, userId, quoteId);
}

export function deletePurchaseQuote(businessId: string, userId: string, quoteId: string) {
  return deleteTradeDocument(purchaseQuoteDocument, businessId, userId, quoteId);
}

export function createPurchaseQuoteRevision(businessId: string, userId: string, sourceQuoteId: string): string {
  return createTradeDocumentRevision(purchaseQuoteDocument, businessId, userId, sourceQuoteId);
}

/** Makes an earlier revision current again (e.g. the customer prefers R1). */
export function makePurchaseQuoteRevisionCurrent(businessId: string, userId: string, revisionId: string) {
  return makeTradeDocumentRevisionCurrent(purchaseQuoteDocument, businessId, userId, revisionId);
}

export function listPurchaseQuoteRevisions(businessId: string, userId: string, quoteId: string) {
  return listTradeDocumentRevisions(purchaseQuoteDocument, businessId, userId, quoteId, "quote_date") as {
    id: string;
    quote_number: string;
    revision_number: number;
    is_latest_revision: number;
    document_status: PurchaseQuoteStatus;
    total_minor: number;
    currency_code: string;
    quote_date: string;
    created_at: string;
  }[];
}
