import { carryHeaderFields, carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import { orderCancelBlock } from "@/modules/documents/engine/order-cancel";
import type { KeptFrom } from "@/modules/documents/engine/kept-records";
import { getPaymentTermRules } from "@/modules/payment-terms/payment-terms-service";
import { dueDateFor, type AgreedTerms } from "@/modules/payment-terms/terms";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { salesOrderLines, salesOrders, customers } from "@/core/db/business-schema";
import { salesOrderInputSchema, type SalesOrderInput } from "./sales-order-input";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { createInvoice } from "@/modules/sales-invoices/invoice-service";
import { listRelatedSalesInvoices } from "@/modules/sales-invoices/related-invoices";
import { NOT_INVOICED, getOrderInvoicing, listSalesOrderInvoicing, orderInvoiceLinesInput, resyncSalesOrderAfterEdit, type OrderInvoiceChoice } from "./order-invoicing";
import { firstLiveInvoice, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { madeWithoutOrder } from "@/modules/documents/engine/made-from-quote";
import { getOrderFulfilment, lineFulfilment, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { getBaseCurrency } from "@/modules/currency/currency";
import { defaultInvoiceLineAccountId, documentCurrencyMinorUnit, rateInputFrom, withLineAccount } from "@/modules/documents/engine/document-input-helpers";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getBusinessTodayIso } from "@/core/format";
import { buildDocumentListWhere, decoratePricedLine, firstReference, loadLineLookups, withProjectNames } from "@/modules/documents/engine/document-sql";
import {
  cancelTradeDocument,
  closeTradeDocument,
  createTradeDocumentRevision,
  makeTradeDocumentRevisionCurrent,
  deleteTradeDocument,
  reopenTradeDocument,
  issueTradeDocument,
  listTradeDocumentRevisions,
  saveTradeDocument,
  tradeDocumentState,
  type TradeDocumentConfig,
  type TradeSaveOptions,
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
    notEditable: "This order is cancelled. Reopen it to change it.",
    issueOnlyDraft: "Only a draft sales order can be issued.",
    closeOnlyOpen: "Only an active sales order can be completed.",
    cancelClosed: "This order is completed already.",
  },
  activity: { saveIssueVerb: "Issued", issueVerb: "Issued", closeVerb: "Completed", revisionSource: "sales order", revisionSourceIdKey: "sourceOrderId" },
  revision: { headerTable: "sales_orders", lineTable: "sales_order_lines", headerIdColumn: "id", lineHeaderIdColumn: "order_id", documentNumberColumn: "order_number" },
  source: {
    table: "sales_quotes",
    column: "sales_quote_id",
    field: "salesQuoteId",
    invalidParentMessage: "Cannot create a sales order for a cancelled sales quote.",
    linkFromReference: false,
    // A customer can order a quote in parts (separate LPOs per phase or site).
    allowSeveral: true,
    keptBy: (sqlite, quoteId) => firstLiveInvoice(sqlite, SALES_ORDER_SIDE, "quote_id", quoteId, { onlyDirect: true }),
  },
  // A completed order can still be edited (extra work); its status follows its invoices again after the save.
  editClosed: true,
  afterSave: (sqlite, orderId) => resyncSalesOrderAfterEdit(sqlite, orderId),
  followers: [{ table: "sales_proformas", column: "sales_order_id", numberColumn: "proforma_number", label: "pro forma" }],
  referencedBy: (sqlite, orderId) => firstReference(sqlite, orderId, [
    { table: "sales_invoices", column: "sales_order_id", numberColumn: "invoice_number", label: "invoice" },
    { table: "delivery_notes", column: "sales_order_id", numberColumn: "delivery_number", label: "delivery note" },
  ]),
  cancelBlock: (sqlite, orderId) => orderCancelBlock(sqlite, SALES_FULFILMENT, orderId),
  liveDownstream(sqlite, orderId) {
    // An invoice credited in full no longer counts (the order is open again), so it doesn't hold the order either.
    const invoice = firstLiveInvoice(sqlite, SALES_ORDER_SIDE, "sales_order_id", orderId);
    if (invoice) return `invoice ${invoice}`;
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
    ORDER BY po.order_date DESC, po.created_at DESC, po.rowid DESC`).all(...params) as {
      id: string; order_number: string; customer_id: string; customer_name: string; date: string;
      expected_date: string | null; reference: string | null; notes: string | null;
      documentStatus: SalesOrderStatus; subtotal_minor: number; tax_minor: number; total_minor: number; currency_code: string; currency_minor_unit: number;
      created_by: string; created_at: string; updated_at: string;
      invoice_count: number; project_id: string | null; project_ids: string | null;
    }[];
  const invoicing = filters?.withInvoicing === false ? new Map<string, typeof NOT_INVOICED>() : listSalesOrderInvoicing(sqlite, rows.filter((row) => row.invoice_count > 0).map((row) => row.id));
  return withProjectNames(sqlite, rows.map((row) => {
    const summary = invoicing.get(row.id) ?? NOT_INVOICED;
    return { ...row, invoicing_status: summary.status, invoiced_minor: summary.invoicedTotalMinor };
  }));
}

export function getSalesOrder(businessId: string, userId: string, orderId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ order: salesOrders, customer: customers }).from(salesOrders)
    .innerJoin(customers, eq(customers.id, salesOrders.customerId)).where(eq(salesOrders.id, orderId)).get();
  if (!header) return null;
  const lines = context.db.select().from(salesOrderLines).where(eq(salesOrderLines.orderId, orderId)).orderBy(asc(salesOrderLines.position)).all();
  const lookups = loadLineLookups(context.sqlite);
  const relatedInvoices = listRelatedSalesInvoices(context.sqlite, { orderId });
  // Delivered: posted delivery notes made from the order or its invoices (one rule with purchase orders).
  const fulfilment = getOrderFulfilment(context.sqlite, SALES_FULFILMENT, orderId);
  const linkedQuote = header.order.salesQuoteId
    ? (context.sqlite.prepare("SELECT id, quote_number, document_status FROM sales_quotes WHERE id = ?").get(header.order.salesQuoteId) as { id: string; quote_number: string; document_status: string } | undefined)
    : undefined;
  const customFields = getCustomFieldValuesForEntities(businessId, userId, "sales_order_line", lines.map((l) => l.id));
  return {
    ...header,
    project: header.order.projectId ? lookups.projectById.get(header.order.projectId) ?? null : null,
    // "received" is the delivered quantity: the fields keep the order-line shape shared with purchase orders.
    lines: lines.map((line) => {
      return decoratePricedLine(line, lookups, {
        headerProjectId: header.order.projectId,
        customFields,
        extra: lineFulfilment(fulfilment, line),
      });
    }),
    relatedInvoices,
    invoicing: getOrderInvoicing(context.sqlite, orderId)!,
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, header.order.currencyCode),
    /** Delivered beyond the order's quantities, and the delivery notes that count on it. */
    fulfilment: { surplusMicros: fulfilment.surplusMicros, documents: fulfilment.documents },
    linkedQuote,
    /** What was made straight from its quote and doesn't count on it. */
    notOnOrder: header.order.salesQuoteId && header.order.documentStatus !== "cancelled" ? madeWithoutOrder(context.sqlite, "sales", header.order.salesQuoteId) : [],
    state: tradeDocumentState(salesOrderDocument, businessId, userId, orderId),
  };
}

export function saveSalesOrder(businessId: string, userId: string, input: SalesOrderInput, intent: SalesOrderIntent, orderId?: string, options?: Pick<TradeSaveOptions, "ordersKnown">) {
  return saveTradeDocument(salesOrderDocument, businessId, userId, input, intent, orderId, options);
}

export function issueSalesOrder(businessId: string, userId: string, orderId: string) {
  issueTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

export function closeSalesOrder(businessId: string, userId: string, orderId: string) {
  closeTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

/** An order completed by hand, or cancelled, is active again (a draft when it was never issued). */
export function reopenSalesOrder(businessId: string, userId: string, orderId: string) {
  reopenTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

export function cancelSalesOrder(businessId: string, userId: string, orderId: string) {
  cancelTradeDocument(salesOrderDocument, businessId, userId, orderId);
}

export function deleteSalesOrder(businessId: string, userId: string, orderId: string) {
  return deleteTradeDocument(salesOrderDocument, businessId, userId, orderId);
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
  assertMutationPermission(businessId, userId, "sales", "create");
  const orderData = getSalesOrder(businessId, userId, orderId);
  if (!orderData) throw new Error("Order not found.");
  if (orderData.order.documentStatus !== "active" && orderData.order.documentStatus !== "completed") throw new Error("Only an active or completed order can be invoiced.");
  const part = orderInvoiceLinesInput(getBusinessDb(businessId, userId).sqlite, orderData, choice);
  return createDraftInvoiceFromPart(businessId, userId, orderData.order, part, { salesOrderId: orderId, quoteId: orderData.order.salesQuoteId ?? "" });
}

/**
 * A draft tax invoice for part of a document (an order, or a pro forma): its
 * customer, project, wording and the part's lines, dated today and due on the
 * customer's terms.
 */
export function createDraftInvoiceFromPart(
  businessId: string,
  userId: string,
  source: {
    customerId: string; projectId: string | null; amountsIncludeTax: boolean; reference: string | null; notes: string | null; terms: string | null;
    currencyCode: string; exchangeRateToBase: string; exchangeRateDate: string; exchangeRateSource: string; subject?: string | null; contentSections?: unknown; termsSections?: unknown;
  },
  part: Pick<ReturnType<typeof orderInvoiceLinesInput>, "lines" | "documentDiscountType" | "documentDiscountValue">,
  links: { salesOrderId: string; quoteId: string },
  copiedFrom?: KeptFrom,
) {
  // Orders and pro formas may have lines without a description; an invoice may
  // not (UAE e-invoicing needs one on every line, PINT AE ibr-125-ae).
  if (part.lines.some((line) => !line.description?.trim())) throw new Error("A line has no description. Add one before making the invoice.");
  const { sqlite } = getBusinessDb(businessId, userId);
  const agreed = sqlite.prepare("SELECT payment_terms_id AS paymentTermsId, payment_terms_days AS paymentTermsDays FROM customers WHERE id = ?").get(source.customerId) as AgreedTerms;
  const today = getBusinessTodayIso();
  const accountId = defaultInvoiceLineAccountId(sqlite, "sales", getFormDefaults(businessId, userId, "sales-invoice").defaultSalesAccountId);
  const invoiceId = createInvoice(businessId, userId, {
    customerId: source.customerId,
    projectId: source.projectId || "",
    amountsIncludeTax: source.amountsIncludeTax,
    documentDiscountType: part.documentDiscountType,
    documentDiscountValue: part.documentDiscountValue,
    ...documentSectionsInputOf(source),
    invoiceDate: today,
    dueDate: dueDateFor(today, agreed, getPaymentTermRules(businessId, userId, "sales")),
    // The customer's PO number; the order itself is the link.
    reference: source.reference || "",
    ...links,
    notes: source.notes || "",
    terms: source.terms || "",
    ...rateInputFrom(sqlite, source, source.currencyCode, getBaseCurrency(sqlite).code),
    lines: carryLineFields(businessId, userId, "sales_invoice_line", withLineAccount(part.lines, "salesAccountId", accountId)),
  }, "draft", undefined, { copiedFrom });
  carryHeaderFields(businessId, userId, { documentType: "sales-invoice", documentId: invoiceId }, [
    copiedFrom ? { documentType: "sales-proforma", documentId: copiedFrom[1] } : links.salesOrderId ? { documentType: "sales-order", documentId: links.salesOrderId } : { documentType: "sales-quote", documentId: links.quoteId },
  ]);
  return invoiceId;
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
