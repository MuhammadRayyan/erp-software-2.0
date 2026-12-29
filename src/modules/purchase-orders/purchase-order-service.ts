import { orderCancelBlock } from "@/modules/documents/engine/order-cancel";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { asc, eq } from "drizzle-orm";
import { listRelatedPurchaseInvoices } from "@/modules/purchase-invoices/related-invoices";
import { getBusinessDb, runImmediateTransaction } from "@/core/db/business";
import { assignFiscalNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { purchaseOrderLines, purchaseOrders, suppliers } from "@/core/db/business-schema";
import { purchaseOrderInputSchema, type PurchaseOrderInput } from "./purchase-order-input";
import { NOT_INVOICED, getPurchaseOrderBilling, listPurchaseOrderBilling, purchaseOrderBillLinesInput, resyncPurchaseOrderAfterEdit } from "./order-billing";
import { firstLiveInvoice, PURCHASE_ORDER_SIDE, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { lineMatchKey } from "@/modules/documents/engine/order-invoicing-math";
import { madeWithoutOrder } from "@/modules/documents/engine/made-from-quote";
import { getOrderFulfilment, lineFulfilment, PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { buildDocumentListWhere, decoratePricedLine, firstReference, loadLineLookups, withProjectNames } from "@/modules/documents/engine/document-sql";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import {
  cancelTradeDocument,
  closeTradeDocument,
  createTradeDocumentRevision,
  makeTradeDocumentRevisionCurrent,
  deleteTradeDocument,
  reopenTradeDocument,
  replaceRevisionInForce,
  issueTradeDocument,
  listTradeDocumentRevisions,
  saveTradeDocument,
  tradeDocumentState,
  type TradeDocumentConfig,
  type TradeSaveOptions,
} from "@/modules/documents/engine/trade-document-engine";

type OrderedLine = { item_id: string | null; description: string; position: number };
type ReceivedLine = OrderedLine & { id: string };

export type PurchaseOrderStatus = "draft" | "pending_approval" | "issued" | "closed" | "cancelled" | "superseded";
export type PurchaseOrderIntent = "draft" | "submit_approval" | "issue";

export const purchaseOrderDocument: TradeDocumentConfig = {
  entityType: "purchase_order",
  label: "purchase order",
  module: "purchases",
  numbering: "purchaseOrder",
  schema: purchaseOrderInputSchema,
  table: "purchase_orders",
  numberColumn: "order_number",
  statusColumn: "status",
  dateColumn: "date",
  expected: { column: "expected_date", field: "expectedDate", empty: null },
  numberDetailKey: "orderNumber",
  extraHeader: (data) => ({ subject: typeof data.subject === "string" && data.subject ? data.subject : null }),
  party: { table: "suppliers", column: "supplier_id", field: "supplierId", inactiveMessage: "Choose an active supplier." },
  lines: {
    table: "purchase_order_lines",
    parentColumn: "purchase_order_id",
    calculation: { accountTypeFilter: "expense", taxDirection: "purchases" },
    customFieldEntity: "purchase_order_line",
  },
  statuses: { open: "issued", closed: "closed" },
  messages: {
    lockedStatuses: ["cancelled"],
    notEditable: "This order is cancelled. Reopen it to change it.",
    issueOnlyDraft: "Only a draft purchase order can be issued.",
    closeOnlyOpen: "Only an issued purchase order can be completed.",
    cancelClosed: "This order is completed already.",
  },
  activity: { saveIssueVerb: "Issued", issueVerb: "Issued", closeVerb: "Completed", revisionSource: "purchase order", revisionSourceIdKey: "sourceOrderId" },
  revision: {
    headerTable: "purchase_orders",
    lineTable: "purchase_order_lines",
    headerIdColumn: "id",
    lineHeaderIdColumn: "purchase_order_id",
    documentNumberColumn: "order_number",
    statusColumn: "status",
  },
  timestamps: { issued: "issued_at", closed: "closed_at", cancelled: "cancelled_at" },
  approval: { entityType: "purchase_order", pendingStatus: "pending_approval" },
  source: {
    table: "purchase_quotes",
    column: "purchase_quote_id",
    field: "purchaseQuoteId",
    invalidParentMessage: "Cannot create a purchase order for a cancelled purchase quote.",
    // The reference is the supplier's quotation number, not our quote number.
    linkFromReference: false,
    // A supplier's quotation can be ordered in parts (several POs).
    allowSeveral: true,
  },
  // A closed order can be edited (more items, a changed price); afterSave decides again whether its bills cover it.
  editClosed: true,
  afterSave: resyncPurchaseOrderAfterEdit,
  followers: [{ table: "purchase_proformas", column: "purchase_order_id", numberColumn: "proforma_number", label: "supplier pro forma" }],
  referencedBy: (sqlite, orderId) => firstReference(sqlite, orderId, [
    { table: "purchase_invoices", column: "purchase_order_id", numberColumn: "internal_number", label: "purchase invoice" },
    { table: "goods_receipts", column: "purchase_order_id", numberColumn: "receipt_number", label: "goods receipt" },
    { table: "inbound_einvoice_documents", column: "purchase_order_id", numberColumn: "document_number", label: "received e-invoice" },
  ]),
  // Goods receipt lines point at the order's lines (a hint only: what is received is counted by item).
  // Kept on the same goods when the order is edited; a line that goes is simply detached.
  lineLinks: {
    detach(sqlite, orderId) {
      const received = sqlite.prepare(`SELECT grl.id, pol.item_id, pol.description, pol.position
        FROM goods_receipt_lines grl
        INNER JOIN purchase_order_lines pol ON pol.id = grl.purchase_order_line_id
        WHERE pol.purchase_order_id = ?`).all(orderId) as ReceivedLine[];
      if (received.length) {
        sqlite.prepare("UPDATE goods_receipt_lines SET purchase_order_line_id = NULL WHERE purchase_order_line_id IN (SELECT id FROM purchase_order_lines WHERE purchase_order_id = ?)").run(orderId);
      }
      return received;
    },
    reattach(sqlite, orderId, detached) {
      const received = detached as ReceivedLine[];
      if (received.length === 0) return;
      const lines = sqlite.prepare("SELECT id, item_id, description, position FROM purchase_order_lines WHERE purchase_order_id = ? ORDER BY position").all(orderId) as (OrderedLine & { id: string })[];
      const attach = sqlite.prepare("UPDATE goods_receipt_lines SET purchase_order_line_id = ? WHERE id = ?");
      for (const line of received) {
        // The same goods: the item, or the same typed text; a typed line reworded where it stood is still that line.
        const key = lineMatchKey(line.item_id, line.description);
        const same = lines.filter((candidate) => lineMatchKey(candidate.item_id, candidate.description) === key);
        const target = same.find((candidate) => candidate.position === line.position) ?? same[0]
          ?? lines.find((candidate) => !line.item_id && !candidate.item_id && candidate.position === line.position);
        if (target) attach.run(target.id, line.id);
      }
    },
  },
  assertEditable(sqlite, current, orderId, options) {
    if (current.status === "pending_approval" && !options?.bypassApprovalPolicy) {
      throw new Error("This purchase order is pending approval. Withdraw or reject it to draft before editing.");
    }
  },
  assertRevisable(sqlite, orderId) {
    const source = sqlite.prepare("SELECT status FROM purchase_orders WHERE id = ?").get(orderId) as { status: string } | undefined;
    if (source?.status === "pending_approval") {
      throw new Error("This purchase order is pending approval. Withdraw or reject it to draft before creating a revision.");
    }
  },
  cancelBlock: (sqlite, orderId) => orderCancelBlock(sqlite, PURCHASE_FULFILMENT, orderId),
  liveDownstream(sqlite, orderId) {
    // A bill debited in full no longer counts (the order is open again), so it doesn't hold the order either.
    const invoice = firstLiveInvoice(sqlite, PURCHASE_ORDER_SIDE, "purchase_order_id", orderId);
    if (invoice) return `purchase invoice ${invoice}`;
    const receipt = sqlite.prepare("SELECT receipt_number FROM goods_receipts WHERE purchase_order_id = ? AND document_status <> 'void' LIMIT 1").get(orderId) as { receipt_number: string } | undefined;
    return receipt ? `goods receipt ${receipt.receipt_number}` : null;
  },
};

export function listPurchaseOrders(
  businessId: string,
  userId: string,
  /** `withInvoicing: false` for pickers that show only the number (skips working out each order's billing). */
  filters?: { supplierId?: string; from?: string; to?: string; withInvoicing?: boolean }
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { whereClause, params } = buildDocumentListWhere("po", { ...filters, partyId: filters?.supplierId }, { party: "supplier_id", date: "date" });
  const rows = sqlite.prepare(`
    SELECT po.*, s.name AS supplier_name,
      (SELECT GROUP_CONCAT(DISTINCT COALESCE(l.project_id, po.project_id)) FROM purchase_order_lines l WHERE l.purchase_order_id = po.id) AS project_ids,
      (SELECT COUNT(*) FROM purchase_invoices pi WHERE pi.purchase_order_id = po.id) AS invoice_count,
      cur.minor_unit AS currency_minor_unit
    FROM purchase_orders po INNER JOIN suppliers s ON s.id = po.supplier_id
    INNER JOIN currencies cur ON cur.code = po.currency_code
    ${whereClause}
    ORDER BY po.date DESC, po.created_at DESC, po.rowid DESC
  `).all(...params) as {
      id: string; order_number: string; supplier_id: string; supplier_name: string; date: string;
      expected_date: string | null; reference: string | null; notes: string | null;
      status: PurchaseOrderStatus; subtotal_minor: number; tax_minor: number; total_minor: number; currency_code: string; currency_minor_unit: number;
      created_by: string; created_at: string; updated_at: string; issued_at: string | null;
      closed_at: string | null; cancelled_at: string | null; invoice_count: number; is_latest_revision: number; project_id: string | null; project_ids: string | null;
  }[];
  const billing = filters?.withInvoicing === false ? new Map<string, typeof NOT_INVOICED>() : listPurchaseOrderBilling(sqlite, rows.filter((row) => row.invoice_count > 0).map((row) => row.id));
  return withProjectNames(sqlite, rows.map((row) => {
    const summary = billing.get(row.id) ?? NOT_INVOICED;
    return { ...row, invoicing_status: summary.status, invoiced_minor: summary.invoicedTotalMinor };
  }));
}

/** Just the order's status (saves need nothing more). */
export function purchaseOrderStatus(businessId: string, userId: string, orderId: string) {
  return (getBusinessDb(businessId, userId).sqlite.prepare("SELECT status FROM purchase_orders WHERE id = ?").get(orderId) as { status: string } | undefined)?.status;
}

export function getPurchaseOrder(businessId: string, userId: string, orderId: string) {
  const context = getBusinessDb(businessId, userId);
  const header = context.db.select({ order: purchaseOrders, supplier: suppliers }).from(purchaseOrders)
    .innerJoin(suppliers, eq(suppliers.id, purchaseOrders.supplierId)).where(eq(purchaseOrders.id, orderId)).get();
  if (!header) return null;
  const lines = context.db.select().from(purchaseOrderLines).where(eq(purchaseOrderLines.purchaseOrderId, orderId)).orderBy(asc(purchaseOrderLines.position)).all();
  const lookups = loadLineLookups(context.sqlite);
  // The order's bills: what each came to, what was paid and debited, and what is still owed.
  const relatedInvoices = listRelatedPurchaseInvoices(context.sqlite, { orderId });
  // Received: posted goods receipts made from the order or its bills (one rule with sales orders).
  const fulfilment = getOrderFulfilment(context.sqlite, PURCHASE_FULFILMENT, orderId);
  const linkedQuote = header.order.purchaseQuoteId
    ? (context.sqlite.prepare("SELECT id, quote_number, document_status FROM purchase_quotes WHERE id = ?").get(header.order.purchaseQuoteId) as { id: string; quote_number: string; document_status: string } | undefined)
    : undefined;
  const customFields = getCustomFieldValuesForEntities(businessId, userId, "purchase_order_line", lines.map((l) => l.id));
  return {
    ...header,
    project: header.order.projectId ? lookups.projectById.get(header.order.projectId) ?? null : null,
    lines: lines.map((line) => {
      return decoratePricedLine(line, lookups, {
        headerProjectId: header.order.projectId,
        customFields,
        extra: lineFulfilment(fulfilment, line),
      });
    }),
    relatedInvoices,
    invoicing: getPurchaseOrderBilling(context.sqlite, orderId)!,
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, header.order.currencyCode),
    /** Received beyond the order's quantities, and the goods receipts that count on it. */
    fulfilment: { surplusMicros: fulfilment.surplusMicros, documents: fulfilment.documents },
    linkedQuote,
    /** What was made straight from its quote and doesn't count on it. */
    notOnOrder: header.order.purchaseQuoteId && header.order.status !== "cancelled" ? madeWithoutOrder(context.sqlite, "purchases", header.order.purchaseQuoteId) : [],
    state: tradeDocumentState(purchaseOrderDocument, businessId, userId, orderId),
  };
}

/**
 * The next bill of a purchase order as bill form input (the form opens filled
 * in; nothing is saved until the supplier's invoice number is entered and it
 * is saved): what is left, a percentage or an amount, with or without VAT.
 */
export function purchaseOrderBillInput(businessId: string, userId: string, orderId: string, choice: OrderInvoiceChoice) {
  const orderData = getPurchaseOrder(businessId, userId, orderId);
  if (!orderData) throw new Error("Purchase order not found.");
  if (orderData.order.status !== "issued" && orderData.order.status !== "closed") throw new Error("Only an issued or closed purchase order can be billed.");
  return purchaseOrderBillLinesInput(getBusinessDb(businessId, userId).sqlite, orderData, choice);
}

/** What the next bill would come to (the bill dialog's figures). */
export function previewBillFromPurchaseOrder(businessId: string, userId: string, orderId: string, choice: OrderInvoiceChoice) {
  return purchaseOrderBillInput(businessId, userId, orderId, choice).preview;
}

export function savePurchaseOrder(
  businessId: string,
  userId: string,
  input: PurchaseOrderInput,
  intent: PurchaseOrderIntent,
  orderId?: string,
  options?: TradeSaveOptions,
) {
  return saveTradeDocument(purchaseOrderDocument, businessId, userId, input, intent, orderId, options);
}

export function issuePurchaseOrder(
  businessId: string,
  userId: string,
  orderId: string,
  intent: "issue" | "submit_approval" = "issue",
): PurchaseOrderStatus {
  return issueTradeDocument(purchaseOrderDocument, businessId, userId, orderId, intent) as PurchaseOrderStatus;
}

export function issuePendingPurchaseOrder(businessId: string, userId: string, orderId: string) {
  assertMutationPermission(businessId, userId, "purchases", "approve");
  const context = getBusinessDb(businessId, userId);
  const order = context.db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId)).get();
  if (!order) throw new Error("Purchase order not found.");
  if (order.status === "issued") return;
  if (order.status !== "pending_approval" && order.status !== "draft") {
    throw new Error(`Cannot issue purchase order in "${order.status}" status.`);
  }
  const now = new Date().toISOString();
  runImmediateTransaction(context.sqlite, () => {
    replaceRevisionInForce(context.sqlite, purchaseOrderDocument, orderId);
    // An approved draft gets its purchase order number now.
    assignFiscalNumberAtPosting(context.sqlite, "purchaseOrder", orderId);
    context.db
      .update(purchaseOrders)
      .set({ status: "issued", issuedAt: now, updatedAt: now })
      .where(eq(purchaseOrders.id, orderId))
      .run();
  });
}

export function revertPurchaseOrderToDraft(businessId: string, userId: string, orderId: string) {
  assertMutationPermission(businessId, userId, "purchases", "approve");
  const context = getBusinessDb(businessId, userId);
  const order = context.db.select().from(purchaseOrders).where(eq(purchaseOrders.id, orderId)).get();
  if (!order) throw new Error("Purchase order not found.");
  if (order.status !== "pending_approval") {
    throw new Error(`Cannot return purchase order in "${order.status}" status to draft.`);
  }
  context.db
    .update(purchaseOrders)
    .set({ status: "draft", updatedAt: new Date().toISOString() })
    .where(eq(purchaseOrders.id, orderId))
    .run();
}

export function closePurchaseOrder(businessId: string, userId: string, orderId: string) {
  closeTradeDocument(purchaseOrderDocument, businessId, userId, orderId);
}

/** An order closed by hand, or cancelled, is issued again (a draft when it was never issued). */
export function reopenPurchaseOrder(businessId: string, userId: string, orderId: string) {
  reopenTradeDocument(purchaseOrderDocument, businessId, userId, orderId);
}

export function cancelPurchaseOrder(businessId: string, userId: string, orderId: string) {
  cancelTradeDocument(purchaseOrderDocument, businessId, userId, orderId);
}

export function deletePurchaseOrder(businessId: string, userId: string, orderId: string) {
  return deleteTradeDocument(purchaseOrderDocument, businessId, userId, orderId);
}

export function createPurchaseOrderRevision(businessId: string, userId: string, sourceOrderId: string): string {
  return createTradeDocumentRevision(purchaseOrderDocument, businessId, userId, sourceOrderId);
}

/** Makes an earlier revision current again (e.g. the customer prefers R1). */
export function makePurchaseOrderRevisionCurrent(businessId: string, userId: string, revisionId: string) {
  return makeTradeDocumentRevisionCurrent(purchaseOrderDocument, businessId, userId, revisionId);
}

export function listPurchaseOrderRevisions(businessId: string, userId: string, orderId: string) {
  return listTradeDocumentRevisions(purchaseOrderDocument, businessId, userId, orderId, "order_date") as {
    id: string;
    order_number: string;
    revision_number: number;
    is_latest_revision: number;
    document_status: PurchaseOrderStatus;
    total_minor: number;
    currency_code: string;
    order_date: string;
    created_at: string;
  }[];
}
