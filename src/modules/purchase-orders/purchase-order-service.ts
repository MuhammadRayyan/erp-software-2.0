import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { asc, eq } from "drizzle-orm";
import { derivePurchasePaymentStatus, type PurchaseInvoiceStatus } from "@/modules/purchase-invoices/purchase-invoice-service";
import { getBusinessDb, runImmediateTransaction } from "@/core/db/business";
import { assignFiscalNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { purchaseOrderLines, purchaseOrders, suppliers } from "@/core/db/business-schema";
import { purchaseOrderInputSchema, type PurchaseOrderInput } from "./purchase-order-input";
import { NOT_INVOICED, getPurchaseOrderBilling, listPurchaseOrderBilling, purchaseOrderBillLinesInput, resyncPurchaseOrderAfterEdit } from "./order-billing";
import { firstLiveInvoice, PURCHASE_ORDER_SIDE, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { getOrderFulfilment, PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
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
  issueTradeDocument,
  listTradeDocumentRevisions,
  saveTradeDocument,
  type TradeDocumentConfig,
} from "@/modules/documents/engine/trade-document-engine";

type ReceivedLine = { id: string; item_id: string | null; position: number };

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
    notEditable: "Cancelled purchase orders cannot be edited.",
    issueOnlyDraft: "Only a draft purchase order can be issued.",
    closeOnlyOpen: "Only an issued purchase order can be closed.",
    cancelClosed: "A closed purchase order cannot be cancelled.",
  },
  activity: { saveIssueVerb: "Issued", issueVerb: "Issued", closeVerb: "Closed", revisionSource: "purchase order", revisionSourceIdKey: "sourceOrderId" },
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
  reopenable: true,
  followers: [{ table: "purchase_proformas", column: "purchase_order_id", numberColumn: "proforma_number", label: "supplier pro forma" }],
  referencedBy: (sqlite, orderId) => firstReference(sqlite, orderId, [
    { table: "purchase_invoices", column: "purchase_order_id", numberColumn: "internal_number", label: "purchase invoice" },
    { table: "goods_receipts", column: "purchase_order_id", numberColumn: "receipt_number", label: "goods receipt" },
    { table: "inbound_einvoice_documents", column: "purchase_order_id", numberColumn: "document_number", label: "received e-invoice" },
  ]),
  // Goods receipt lines point at the order's lines (a hint only: what is received is counted by item).
  // Kept on the same item when the order is edited; a line that goes is simply detached.
  lineLinks: {
    detach(sqlite, orderId) {
      const received = sqlite.prepare(`SELECT grl.id, pol.item_id, pol.position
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
      const lines = sqlite.prepare("SELECT id, item_id, position FROM purchase_order_lines WHERE purchase_order_id = ? ORDER BY position").all(orderId) as { id: string; item_id: string | null; position: number }[];
      const attach = sqlite.prepare("UPDATE goods_receipt_lines SET purchase_order_line_id = ? WHERE id = ?");
      for (const line of received) {
        const sameItem = lines.filter((candidate) => candidate.item_id === line.item_id);
        const target = sameItem.find((candidate) => candidate.position === line.position) ?? sameItem[0];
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
    ORDER BY po.date DESC, po.created_at DESC
  `).all(...params) as {
      id: string; order_number: string; supplier_id: string; supplier_name: string; date: string;
      expected_date: string | null; reference: string | null; notes: string | null;
      status: PurchaseOrderStatus; subtotal_minor: number; tax_minor: number; total_minor: number; currency_code: string; currency_minor_unit: number;
      created_by: string; created_at: string; updated_at: string; issued_at: string | null;
      closed_at: string | null; cancelled_at: string | null; invoice_count: number; project_id: string | null; project_ids: string | null;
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
  const relatedInvoices = (context.sqlite.prepare(`SELECT pi.id, pi.internal_number, pi.supplier_invoice_number, pi.invoice_date, pi.due_date, pi.document_status,
      pi.subtotal_minor, pi.total_minor, pi.currency_code,
      COALESCE((SELECT SUM(spa.amount_minor) FROM supplier_payment_allocations spa
        INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted' WHERE spa.purchase_invoice_id = pi.id), 0) AS paid_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM debit_note_allocations a
        INNER JOIN debit_notes dn ON dn.id = a.debit_note_id AND dn.document_status = 'posted' WHERE a.purchase_invoice_id = pi.id), 0) AS debited_minor,
      COALESCE((SELECT SUM(dn.total_minor) FROM debit_notes dn WHERE dn.purchase_invoice_id = pi.id AND dn.document_status = 'posted'), 0) AS debit_noted_minor
    FROM purchase_invoices pi WHERE pi.purchase_order_id = ? AND pi.document_status <> 'void'
    ORDER BY pi.invoice_date, pi.created_at`).all(orderId) as {
      id: string; internal_number: string; supplier_invoice_number: string; invoice_date: string; due_date: string; document_status: string;
      subtotal_minor: number; total_minor: number; currency_code: string; paid_minor: number; debited_minor: number; debit_noted_minor: number;
    }[]).map((bill) => ({
      ...bill,
      balance_minor: bill.document_status === "posted" ? Math.max(0, bill.total_minor - bill.paid_minor - bill.debited_minor) : null,
      // Cancelled by debit notes for its full amount: it no longer counts towards the order (as in order-invoicing).
      payment_status: bill.document_status === "posted" && bill.total_minor > 0 && bill.debit_noted_minor >= bill.total_minor ? "debited"
        : derivePurchasePaymentStatus(bill.document_status as PurchaseInvoiceStatus, bill.total_minor, bill.paid_minor + bill.debited_minor, bill.due_date, bill.paid_minor),
    }));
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
      const receivedMicros = fulfilment.doneByLine.get(line.id) ?? 0;
      return decoratePricedLine(line, lookups, {
        headerProjectId: header.order.projectId,
        customFields,
        extra: { receivedMicros, remainingMicros: Math.max(0, line.quantityMicros - receivedMicros) },
      });
    }),
    relatedInvoices,
    invoicing: getPurchaseOrderBilling(context.sqlite, orderId)!,
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, header.order.currencyCode),
    /** Received beyond the order's quantities, and the goods receipts that count on it. */
    fulfilment: { surplusMicros: fulfilment.surplusMicros, documents: fulfilment.documents },
    linkedQuote,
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
  options?: { bypassApprovalPolicy?: boolean },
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

/** An order closed by hand is issued again. */
export function reopenPurchaseOrder(businessId: string, userId: string, orderId: string) {
  reopenTradeDocument(purchaseOrderDocument, businessId, userId, orderId);
}

export function cancelPurchaseOrder(businessId: string, userId: string, orderId: string) {
  cancelTradeDocument(purchaseOrderDocument, businessId, userId, orderId);
}

export function deletePurchaseOrder(businessId: string, userId: string, orderId: string) {
  deleteTradeDocument(purchaseOrderDocument, businessId, userId, orderId);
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
