import type { TradeSaveOptions } from "@/modules/documents/engine/trade-document-engine";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { salesQuoteLines, salesQuotes, customers } from "@/core/db/business-schema";
import { salesQuoteInputSchema, type SalesQuoteInput } from "./quote-input";

import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { NOT_INVOICED, listSalesOrderInvoicing } from "@/modules/sales-orders/order-invoicing";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { firstLiveInvoice, getQuoteInvoicing, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { listRelatedSalesInvoices } from "@/modules/sales-invoices/related-invoices";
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

export type SalesQuoteStatus = "draft" | "pending_approval" | "sent" | "accepted" | "rejected" | "superseded" | "cancelled";
export type SalesQuoteIntent = "draft" | "issue";

export const salesQuoteDocument: TradeDocumentConfig = {
  entityType: "sales_quote",
  extraHeader: (data) => ({ subject: typeof data.subject === "string" && data.subject ? data.subject : null }),
  label: "sales quote",
  module: "sales",
  numbering: "salesQuote",
  schema: salesQuoteInputSchema,
  table: "sales_quotes",
  numberColumn: "quote_number",
  statusColumn: "document_status",
  dateColumn: "quote_date",
  expected: { column: "expiry_date", field: "expectedDate", empty: "" },
  numberDetailKey: "quoteNumber",
  party: { table: "customers", column: "customer_id", field: "customerId", inactiveMessage: "Choose an active customer." },
  lines: {
    table: "sales_quote_lines",
    parentColumn: "quote_id",
    calculation: { accountTypeFilter: "income", taxDirection: "sales" },
    customFieldEntity: "sales_quote_line",
  },
  statuses: { open: "sent", closed: "accepted", declined: "rejected" },
  messages: {
    lockedStatuses: ["rejected", "cancelled"],
    notEditable: "This quote is declined or cancelled. Reopen it to change it.",
    issueOnlyDraft: "Only a draft sales quote can be issued.",
    closeOnlyOpen: "Only an issued sales quote can be accepted.",
    cancelClosed: "This quote is accepted. Reopen it first, then cancel it.",
  },
  activity: { saveIssueVerb: "Issued", issueVerb: "Issued", closeVerb: "Accepted", revisionSource: "quote", revisionSourceIdKey: "sourceQuoteId" },
  revision: { headerTable: "sales_quotes", lineTable: "sales_quote_lines", headerIdColumn: "id", lineHeaderIdColumn: "quote_id", documentNumberColumn: "quote_number" },
  newRevisionFamily: true,
  wordsWhenClosed: true,
  followers: [
    { table: "sales_proformas", column: "sales_quote_id", numberColumn: "proforma_number", label: "pro forma" },
    { table: "sales_orders", column: "sales_quote_id", numberColumn: "order_number", label: "order", draftStatus: "document_status" },
    { table: "sales_invoices", column: "quote_id", numberColumn: "invoice_number", label: "invoice", draftStatus: "document_status" },
  ],
  referencedBy: (sqlite, quoteId) => firstReference(sqlite, quoteId, [
    { table: "sales_orders", column: "sales_quote_id", numberColumn: "order_number", label: "order" },
    { table: "sales_invoices", column: "quote_id", numberColumn: "invoice_number", label: "invoice" },
    { table: "delivery_notes", column: "sales_quote_id", numberColumn: "delivery_number", label: "delivery note" },
  ]),
  liveDownstream(sqlite, quoteId, beyondDraft) {
    const order = sqlite.prepare(`SELECT o.order_number FROM sales_orders o WHERE o.sales_quote_id = ? AND ${inForceSql("o", "document_status")} ${beyondDraft ? "AND o.document_status <> 'draft'" : ""} LIMIT 1`).pluck().get(quoteId) as string | undefined;
    if (order) return `order ${order}`;
    const invoice = firstLiveInvoice(sqlite, SALES_ORDER_SIDE, "quote_id", quoteId, { beyondDraft });
    return invoice ? `invoice ${invoice}` : null;
  },
  deliveredOn: (sqlite, quoteId) => sqlite.prepare(`SELECT id, delivery_number AS number, customer_id AS partyId FROM delivery_notes WHERE sales_quote_id IN (${quoteFamilySql("sales_quotes")}) AND document_status = 'posted' ORDER BY date, created_at`).all(quoteId) as { id: string; number: string; partyId: string }[],
};

export function listSalesQuotes(
  businessId: string,
  userId: string,
  filters?: { customerId?: string; from?: string; to?: string; onlyLatest?: boolean },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { whereClause, params } = buildDocumentListWhere("po", { ...filters, partyId: filters?.customerId }, { party: "customer_id", date: "quote_date" });
  const rows = sqlite.prepare(`SELECT po.*, s.name AS customer_name,
    po.quote_date AS date, po.expiry_date AS expected_date, po.document_status AS documentStatus,
    COALESCE(po.revision_number, 0) AS revision_number,
    COALESCE(po.is_latest_revision, 1) AS is_latest_revision,
    (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, po.project_id)) FROM sales_quote_lines l WHERE l.quote_id = po.id) AS project_ids,
    (SELECT COUNT(*) FROM sales_invoices pi
     INNER JOIN sales_orders so ON so.id = pi.sales_order_id
     WHERE so.sales_quote_id = po.id) AS invoice_count,
    cur.minor_unit AS currency_minor_unit
    FROM sales_quotes po INNER JOIN customers s ON s.id = po.customer_id
    INNER JOIN currencies cur ON cur.code = po.currency_code ${whereClause}
    ORDER BY po.quote_date DESC, po.created_at DESC, po.rowid DESC`).all(...params) as {
      id: string; quote_number: string; base_quote_number: string | null; root_quote_id: string | null;
      revision_number: number; is_latest_revision: number;
      customer_id: string; customer_name: string; date: string;
      expected_date: string | null; reference: string | null;
      documentStatus: SalesQuoteStatus; subtotal_minor: number; tax_minor: number; total_minor: number; currency_code: string; currency_minor_unit: number;
      created_by: string; created_at: string; updated_at: string;
      invoice_count: number; project_id: string | null; project_ids: string | null;
    }[];
  return withProjectNames(sqlite, rows);
}

/** Every invoice of the quote, made from it directly or through one of its orders, with that order (the quote page's "Invoices"). */
export function listSalesQuoteInvoices(businessId: string, userId: string, quoteId: string) {
  return listRelatedSalesInvoices(getBusinessDb(businessId, userId).sqlite, { quoteId });
}

export function getSalesQuote(businessId: string, userId: string, quoteId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ quote: salesQuotes, customer: customers }).from(salesQuotes)
    .innerJoin(customers, eq(customers.id, salesQuotes.customerId)).where(eq(salesQuotes.id, quoteId)).get();
  if (!header) return null;
  const lines = context.db.select().from(salesQuoteLines).where(eq(salesQuoteLines.quoteId, quoteId)).orderBy(asc(salesQuoteLines.position)).all();
  const lookups = loadLineLookups(context.sqlite);
  const orders = context.sqlite
    .prepare(`SELECT id, order_number, order_date AS date, document_status, total_minor, currency_code FROM sales_orders WHERE sales_quote_id = ? AND ${inForceSql("sales_orders", "document_status")} ORDER BY created_at`)
    .all(quoteId) as { id: string; order_number: string; date: string; document_status: string; total_minor: number; currency_code: string }[];
  const invoicing = listSalesOrderInvoicing(context.sqlite, orders.map((order) => order.id));
  const linkedOrders = orders.map((order) => {
    const summary = invoicing.get(order.id) ?? NOT_INVOICED;
    return { ...order, invoicing_status: summary.status, invoiced_minor: summary.invoicedTotalMinor };
  });
  // Invoices made from this quote directly or through one of its orders.
  const linkedInvoices = context.sqlite
    .prepare(
      `SELECT id, invoice_number, document_status, total_minor, currency_code FROM sales_invoices
       WHERE document_status <> 'void'
         AND (quote_id = ? OR sales_order_id IN (SELECT id FROM sales_orders WHERE sales_quote_id = ? AND ${inForceSql("sales_orders", "document_status")}))
       ORDER BY invoice_date, created_at`
    )
    .all(quoteId, quoteId) as { id: string; invoice_number: string; document_status: string; total_minor: number; currency_code: string }[];
  const customFields = getCustomFieldValuesForEntities(businessId, userId, "sales_quote_line", lines.map((l) => l.id));
  return {
    ...header,
    project: header.quote.projectId ? lookups.projectById.get(header.quote.projectId) ?? null : null,
    lines: lines.map((line) => decoratePricedLine(line, lookups, { headerProjectId: header.quote.projectId, customFields })),
    linkedOrders,
    linkedInvoices,
    /** What its own invoices, those without an order, leave to invoice. */
    invoicing: getQuoteInvoicing(context.sqlite, SALES_ORDER_SIDE, quoteId),
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, header.quote.currencyCode),
    state: tradeDocumentState(salesQuoteDocument, businessId, userId, quoteId),
    /** Invoices made straight from the quote, without an order. */
    directInvoices: listRelatedSalesInvoices(context.sqlite, { directFromQuoteId: quoteId }),
  };
}

export function saveSalesQuote(businessId: string, userId: string, input: SalesQuoteInput, intent: SalesQuoteIntent, quoteId?: string, options?: Pick<TradeSaveOptions, "copiedCurrency">) {
  return saveTradeDocument(salesQuoteDocument, businessId, userId, input, intent, quoteId, options);
}

export function issueSalesQuote(businessId: string, userId: string, quoteId: string) {
  issueTradeDocument(salesQuoteDocument, businessId, userId, quoteId);
}

export function closeSalesQuote(businessId: string, userId: string, quoteId: string) {
  closeTradeDocument(salesQuoteDocument, businessId, userId, quoteId);
}

export function declineSalesQuote(businessId: string, userId: string, quoteId: string) {
  declineTradeDocument(salesQuoteDocument, businessId, userId, quoteId);
}

/** Accepted by mistake, declined or cancelled: issued again, or a draft when it never was. */
export function reopenSalesQuote(businessId: string, userId: string, quoteId: string) {
  reopenTradeDocument(salesQuoteDocument, businessId, userId, quoteId);
}

export function cancelSalesQuote(businessId: string, userId: string, quoteId: string) {
  cancelTradeDocument(salesQuoteDocument, businessId, userId, quoteId);
}

export function deleteSalesQuote(businessId: string, userId: string, quoteId: string) {
  return deleteTradeDocument(salesQuoteDocument, businessId, userId, quoteId);
}

export function createSalesQuoteRevision(businessId: string, userId: string, sourceQuoteId: string): string {
  return createTradeDocumentRevision(salesQuoteDocument, businessId, userId, sourceQuoteId);
}

/** Makes an earlier revision current again (e.g. the customer prefers R1). */
export function makeSalesQuoteRevisionCurrent(businessId: string, userId: string, revisionId: string) {
  return makeTradeDocumentRevisionCurrent(salesQuoteDocument, businessId, userId, revisionId);
}

export function listSalesQuoteRevisions(businessId: string, userId: string, quoteId: string) {
  return listTradeDocumentRevisions(salesQuoteDocument, businessId, userId, quoteId, "quote_date") as {
    id: string;
    quote_number: string;
    revision_number: number;
    is_latest_revision: number;
    document_status: SalesQuoteStatus;
    total_minor: number;
    currency_code: string;
    quote_date: string;
    created_at: string;
  }[];
}
