import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { salesOrderLines, salesOrders, customers } from "@/core/db/business-schema";
import { salesOrderInputSchema, type SalesOrderInput } from "./sales-order-input";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { createInvoice, derivePaymentStatus, type DocumentStatus } from "@/modules/sales-invoices/invoice-service";
import { getOrderInvoicing, listOrderInvoicingStatuses, orderInvoiceLinesInput, resyncSalesOrderAfterEdit, type OrderInvoiceChoice } from "./order-invoicing";
import { defaultInvoiceLineAccountId, documentCurrencyMinorUnit, withLineAccount } from "@/modules/documents/engine/document-input-helpers";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getBusinessTodayIso } from "@/core/format";
import { addDaysIso } from "@/core/dates";
import { buildDocumentListWhere, decoratePricedLine, loadLineLookups, withProjectNames } from "@/modules/documents/engine/document-sql";
import {
  cancelTradeDocument,
  closeTradeDocument,
  createTradeDocumentRevision,
  makeTradeDocumentRevisionCurrent,
  deleteTradeDocument,
  issueTradeDocument,
  listTradeDocumentRevisions,
  saveTradeDocument,
  type TradeDocumentConfig,
} from "@/modules/documents/engine/trade-document-engine";

export type SalesOrderStatus = "draft" | "active" | "completed" | "cancelled" | "superseded";
export type SalesOrderIntent = "draft" | "issue";

export const salesOrderDocument: TradeDocumentConfig = {
  entityType: "sales_order",
  extraHeader: (data) => ({ subject: typeof data.subject === "string" && data.subject ? data.subject : null }),
  label: "sales order",
  module: "sales",
  numbering: "salesOrder",
  schema: salesOrderInputSchema,
  table: "sales_orders",
  numberColumn: "order_number",
  statusColumn: "document_status",
  dateColumn: "order_date",
  expected: { column: "delivery_date", field: "expectedDate", empty: "" },
  numberDetailKey: "orderNumber",
  party: { table: "customers", column: "customer_id", field: "customerId", inactiveMessage: "Choose an active customer." },
  lines: {
    table: "sales_order_lines",
    parentColumn: "order_id",
    calculation: { accountTypeFilter: "income", taxDirection: "sales" },
    customFieldEntity: "sales_order_line",
  },
  statuses: { open: "active", closed: "completed" },
  messages: {
    lockedStatuses: ["cancelled"],
    notEditable: "Cancelled sales orders cannot be edited.",
    issueOnlyDraft: "Only a draft sales order can be activated.",
    closeOnlyOpen: "Only an active sales order can be closed.",
    cancelClosed: "A completed sales order cannot be cancelled.",
  },
  activity: { saveIssueVerb: "Confirmed", issueVerb: "Activated", closeVerb: "Completed", revisionSource: "sales order", revisionSourceIdKey: "sourceOrderId" },
  revision: { headerTable: "sales_orders", lineTable: "sales_order_lines", headerIdColumn: "id", lineHeaderIdColumn: "order_id", documentNumberColumn: "order_number" },
  source: {
    table: "sales_quotes",
    column: "sales_quote_id",
    field: "salesQuoteId",
    invalidParentMessage: "Cannot create a sales order for a cancelled sales quote.",
    linkFromReference: false,
    // A customer can order a quote in parts (separate LPOs per phase or site).
    allowSeveral: true,
  },
  // A completed order can still be edited (extra work); its status follows its invoices again after the save.
  editClosed: true,
  afterSave: (sqlite, orderId) => resyncSalesOrderAfterEdit(sqlite, orderId),
  liveDownstream(sqlite, orderId) {
    const invoice = sqlite.prepare("SELECT invoice_number FROM sales_invoices WHERE sales_order_id = ? AND document_status <> 'void' LIMIT 1").get(orderId) as { invoice_number: string } | undefined;
    if (invoice) return `invoice ${invoice.invoice_number}`;
    // Delivery notes made from the order itself are linked to it; a revision would lose them (and their quantities).
    const delivery = sqlite.prepare("SELECT delivery_number FROM delivery_notes WHERE sales_order_id = ? AND document_status <> 'void' LIMIT 1").get(orderId) as { delivery_number: string } | undefined;
    return delivery ? `delivery note ${delivery.delivery_number}` : null;
  },
};

export function listSalesOrders(
  businessId: string,
  userId: string,
  /** `withInvoicing: false` for pickers that show only the number (skips working out each order's invoicing). */
  filters?: { customerId?: string; from?: string; to?: string; onlyLatest?: boolean; withInvoicing?: boolean },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { whereClause, params } = buildDocumentListWhere("po", { ...filters, partyId: filters?.customerId }, { party: "customer_id", date: "order_date" });
  const rows = sqlite.prepare(`SELECT po.*,
    po.order_date AS date, po.delivery_date AS expected_date, po.document_status AS documentStatus,
    s.name AS customer_name,
    (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, po.project_id)) FROM sales_order_lines l WHERE l.order_id = po.id) AS project_ids,
    (SELECT COUNT(*) FROM sales_invoices pi WHERE pi.sales_order_id = po.id AND pi.document_status <> 'void') AS invoice_count,
    cur.minor_unit AS currency_minor_unit
    FROM sales_orders po INNER JOIN customers s ON s.id = po.customer_id
    INNER JOIN currencies cur ON cur.code = po.currency_code ${whereClause}
    ORDER BY po.order_date DESC, po.created_at DESC`).all(...params) as {
      id: string; order_number: string; customer_id: string; customer_name: string; date: string;
      expected_date: string | null; reference: string | null; notes: string | null;
      documentStatus: SalesOrderStatus; subtotal_minor: number; tax_minor: number; total_minor: number; currency_code: string; currency_minor_unit: number;
      created_by: string; created_at: string; updated_at: string;
      invoice_count: number; project_id: string | null; project_ids: string | null;
    }[];
  const statuses = filters?.withInvoicing === false ? new Map() : listOrderInvoicingStatuses(sqlite, rows.filter((row) => row.invoice_count > 0).map((row) => row.id));
  return withProjectNames(sqlite, rows.map((row) => ({ ...row, invoicing_status: statuses.get(row.id) ?? ("not_invoiced" as const) })));
}

export function getSalesOrder(businessId: string, userId: string, orderId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ order: salesOrders, customer: customers }).from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId)).where(eq(salesOrders.id, orderId)).get();
  if (!header) return null;
  const lines = context.db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId)).orderBy(asc(salesOrderLines.position)).all();
  const lookups = loadLineLookups(context.sqlite);
  const relatedInvoices = context.sqlite.prepare(`SELECT si.id, si.invoice_number, si.invoice_date, si.due_date, si.document_status,
      si.subtotal_minor, si.total_minor, si.currency_code,
      COALESCE((SELECT SUM(ra.amount_minor) FROM receipt_allocations ra
        INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted' WHERE ra.sales_invoice_id = si.id), 0) AS paid_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM sales_credit_note_allocations a
        INNER JOIN sales_credit_notes cn ON cn.id = a.credit_note_id AND cn.document_status = 'posted' WHERE a.sales_invoice_id = si.id), 0) AS credited_minor,
      COALESCE((SELECT SUM(cn.total_minor) FROM sales_credit_notes cn WHERE cn.source_invoice_id = si.id AND cn.document_status = 'posted'), 0) AS credit_noted_minor
    FROM sales_invoices si WHERE si.sales_order_id = ? AND si.document_status <> 'void'
    ORDER BY si.invoice_date, si.created_at`).all(orderId) as {
      id: string; invoice_number: string; invoice_date: string; due_date: string; document_status: DocumentStatus;
      subtotal_minor: number; total_minor: number; currency_code: string; paid_minor: number; credited_minor: number; credit_noted_minor: number;
    }[];
  const goodsReceipts = [] as { id: string; receipt_number: string; date: string; document_status: string }[];
  // Delivered: posted delivery notes made from this order's invoices, or from the order itself.
  const deliveredRows = context.sqlite.prepare(
    `SELECT dnl.item_id, SUM(dnl.quantity_micros) AS delivered_micros
     FROM delivery_note_lines dnl
     INNER JOIN delivery_notes dn ON dn.id = dnl.delivery_note_id AND dn.document_status = 'posted'
     WHERE dn.sales_invoice_id IN (SELECT id FROM sales_invoices WHERE sales_order_id = ? AND document_status <> 'void')
        OR (dn.sales_invoice_id IS NULL AND dn.sales_order_id = ?)
     GROUP BY dnl.item_id`
  ).all(orderId, orderId) as { item_id: string; delivered_micros: number }[];
  const deliveredPool = new Map(deliveredRows.map((row) => [row.item_id, row.delivered_micros]));
  const deliveredFor = (itemId: string | null, quantityMicros: number) => {
    if (!itemId) return 0;
    const delivered = Math.min(Math.max(0, quantityMicros), deliveredPool.get(itemId) ?? 0);
    deliveredPool.set(itemId, (deliveredPool.get(itemId) ?? 0) - delivered);
    return delivered;
  };
  const linkedQuote = header.order.salesQuoteId
    ? (context.sqlite.prepare("SELECT id, quote_number, document_status FROM sales_quotes WHERE id = ?").get(header.order.salesQuoteId) as { id: string; quote_number: string; document_status: string } | undefined)
    : undefined;
  const customFields = getCustomFieldValuesForEntities(businessId, userId, "sales_order_line", lines.map((l) => l.id));
  return {
    ...header,
    project: header.order.projectId ? lookups.projectById.get(header.order.projectId) ?? null : null,
    // "received" is the delivered quantity: the fields keep the order-line shape shared with purchase orders.
    lines: lines.map((line) => {
      const receivedMicros = deliveredFor(line.itemId, line.quantityMicros);
      return decoratePricedLine(line, lookups, {
        headerProjectId: header.order.projectId,
        customFields,
        extra: { receivedMicros, remainingMicros: Math.max(0, line.quantityMicros - receivedMicros) },
      });
    }),
    relatedInvoices: relatedInvoices.map((invoice) => ({
      ...invoice,
      balance_minor: invoice.document_status === "posted" ? Math.max(0, invoice.total_minor - invoice.paid_minor - invoice.credited_minor) : null,
      // Cancelled by credit notes for its full amount: it no longer counts towards the order (as in
      // order-invoicing), so it reads as credited, not paid, and stays out of the order's payment figures.
      payment_status: invoice.document_status === "posted" && invoice.total_minor > 0 && invoice.credit_noted_minor >= invoice.total_minor
        ? "credited" as const
        : derivePaymentStatus(invoice.document_status, invoice.total_minor, invoice.paid_minor + invoice.credited_minor, invoice.due_date, invoice.paid_minor),
    })),
    invoicing: getOrderInvoicing(context.sqlite, orderId)!,
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, header.order.currencyCode),
    goodsReceipts,
    linkedQuote,
  };
}

export function saveSalesOrder(businessId: string, userId: string, input: SalesOrderInput, intent: SalesOrderIntent, orderId?: string) {
  return saveTradeDocument(salesOrderDocument, businessId, userId, input, intent, orderId);
}

export function issueSalesOrder(businessId: string, userId: string, orderId: string) {
  issueTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

export function closeSalesOrder(businessId: string, userId: string, orderId: string) {
  closeTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

export function cancelSalesOrder(businessId: string, userId: string, orderId: string) {
  cancelTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

export function deleteSalesOrder(businessId: string, userId: string, orderId: string) {
  deleteTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

export function createSalesOrderRevision(businessId: string, userId: string, sourceOrderId: string): string {
  return createTradeDocumentRevision(salesOrderDocument, businessId, userId, sourceOrderId);
}

/** Makes an earlier revision current again (e.g. the customer prefers R1). */
export function makeSalesOrderRevisionCurrent(businessId: string, userId: string, revisionId: string) {
  return makeTradeDocumentRevisionCurrent(salesOrderDocument, businessId, userId, revisionId);
}

export function listSalesOrderRevisions(businessId: string, userId: string, orderId: string) {
  return listTradeDocumentRevisions(salesOrderDocument, businessId, userId, orderId, "order_date") as {
    id: string;
    order_number: string;
    revision_number: number;
    is_latest_revision: number;
    document_status: SalesOrderStatus;
    total_minor: number;
    currency_code: string;
    order_date: string;
    created_at: string;
  }[];
}

/**
 * Creates a draft invoice for an active order: what is left of it (all of it
 * the first time), a percentage of the whole order, or an amount net of VAT.
 * Every line points at the order line it invoices; the order stays open
 * until its invoices cover it in full. Returns the new invoice's id.
 */
export function createInvoiceFromSalesOrder(businessId: string, userId: string, orderId: string, choice: OrderInvoiceChoice = { mode: "remaining" }) {
  const orderData = getSalesOrder(businessId, userId, orderId);
  if (!orderData) throw new Error("Order not found.");
  if (orderData.order.documentStatus !== "active" && orderData.order.documentStatus !== "completed") throw new Error("Only an active or completed order can be invoiced.");
  const part = orderInvoiceLinesInput(getBusinessDb(businessId, userId).sqlite, orderData, choice);
  return createDraftInvoiceFromPart(businessId, userId, orderData.order, part, { salesOrderId: orderId, quoteId: orderData.order.salesQuoteId ?? "" });
}

/**
 * A draft tax invoice for part of a document (an order, or a pro forma): its
 * customer, project, wording and the part's lines, dated today and due on the
 * customer's terms (30 days by default).
 */
export function createDraftInvoiceFromPart(
  businessId: string,
  userId: string,
  source: {
    customerId: string; projectId: string | null; amountsIncludeTax: boolean; reference: string | null; notes: string | null; terms: string | null;
    currencyCode: string; subject?: string | null; contentSections?: unknown; termsSections?: unknown;
  },
  part: Pick<ReturnType<typeof orderInvoiceLinesInput>, "lines" | "documentDiscountType" | "documentDiscountValue">,
  links: { salesOrderId: string; quoteId: string },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const terms = (sqlite.prepare("SELECT payment_terms_days FROM customers WHERE id = ?").get(source.customerId) as { payment_terms_days: number | null } | undefined)?.payment_terms_days;
  const today = getBusinessTodayIso();
  const accountId = defaultInvoiceLineAccountId(sqlite, "sales", getFormDefaults(businessId, userId, "sales-invoice").defaultSalesAccountId);
  return createInvoice(businessId, userId, {
    customerId: source.customerId,
    projectId: source.projectId || "",
    amountsIncludeTax: source.amountsIncludeTax,
    documentDiscountType: part.documentDiscountType,
    documentDiscountValue: part.documentDiscountValue,
    ...documentSectionsInputOf(source),
    invoiceDate: today,
    dueDate: addDaysIso(today, terms !== null && terms !== undefined ? Number(terms) : 30),
    // The customer's PO number; the order itself is the link.
    reference: source.reference || "",
    ...links,
    notes: source.notes || "",
    terms: source.terms || "",
    // The tax invoice takes the rate for its own date (CBUAE when VAT applies), not the source's.
    currencyCode: source.currencyCode,
    lines: withLineAccount(part.lines, "salesAccountId", accountId),
  }, "draft");
}

/** Just the order's status (saves need nothing more). */
export function salesOrderStatus(businessId: string, userId: string, orderId: string) {
  return (getBusinessDb(businessId, userId).sqlite.prepare("SELECT document_status FROM sales_orders WHERE id = ?").get(orderId) as { document_status: SalesOrderStatus } | undefined)?.document_status;
}

/** What the next invoice for an order would come to (net, VAT, total), for the convert dialog. */
export function previewInvoiceFromSalesOrder(businessId: string, userId: string, orderId: string, choice: OrderInvoiceChoice) {
  const orderData = getSalesOrder(businessId, userId, orderId);
  if (!orderData) throw new Error("Order not found.");
  return orderInvoiceLinesInput(getBusinessDb(businessId, userId).sqlite, orderData, choice).preview;
}
