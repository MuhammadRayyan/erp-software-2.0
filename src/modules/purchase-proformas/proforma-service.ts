import { asc, eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { purchaseProformaLines, purchaseProformas, suppliers } from "@/core/db/business-schema";
import { getCustomFieldValuesForEntities } from "@/modules/custom-fields/custom-field-service";
import { decoratePricedLine, loadLineLookups } from "@/modules/documents/engine/document-sql";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { documentInvoiceLinesInput, getProformaInvoicing, liveOrderOfQuote, PURCHASE_ORDER_SIDE, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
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
  listProformasFor,
  proformaLinks,
  proformaRequestHeader,
  proformaStartChoice,
  PURCHASE_PROFORMA_SIDE,
  storeProformaRequest,
} from "@/modules/proformas/proforma-engine";
import { purchaseOrderBillLinesInput } from "@/modules/purchase-orders/order-billing";
import { getPurchaseOrder } from "@/modules/purchase-orders/purchase-order-service";
import { purchaseProformaInputSchema, type PurchaseProformaInput } from "./proforma-input";

/**
 * Supplier pro formas (v77): a supplier's pro forma invoice asking us for
 * money (an advance) before their tax invoice, recorded with its number as the
 * reference. Never posted; see proforma-engine.ts for the shared rules.
 */

/** "invoiced" is no longer reached (v80 turned the old ones back to "sent"); kept for the shared status type. */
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
  // Never closed: a pro forma stays recorded until cancelled (the engine needs a closed status; nothing sets it).
  statuses: { open: "sent", closed: "invoiced" },
  messages: {
    lockedStatuses: ["cancelled"],
    notEditable: "This pro forma is cancelled. Reopen it to change it.",
    issueOnlyDraft: "Only a draft supplier pro forma can be recorded.",
    closeOnlyOpen: "A supplier pro forma is not closed.",
    cancelClosed: "A supplier pro forma is not closed.",
  },
  activity: { saveIssueVerb: "Recorded", issueVerb: "Recorded", closeVerb: "Marked as invoiced", revisionSource: "supplier pro forma", revisionSourceIdKey: "sourceQuoteId" },
  revision: { headerTable: "purchase_proformas", lineTable: "purchase_proforma_lines", headerIdColumn: "id", lineHeaderIdColumn: "proforma_id", documentNumberColumn: "proforma_number" },
  withoutRevisions: true,
  extraHeader: (data) => ({
    subject: text(data.subject),
    purchase_order_id: text(data.purchaseOrderId),
    purchase_quote_id: text(data.purchaseQuoteId),
    ...proformaRequestHeader(data),
  }),
  afterSave: (sqlite, id) => storeProformaRequest(sqlite, PURCHASE_PROFORMA_SIDE, id),
};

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
      orderId: proforma.purchaseOrderId, quoteId: proforma.purchaseQuoteId, invoiceId: proforma.purchaseInvoiceId,
    }),
    currencyMinorUnit: documentCurrencyMinorUnit(context.sqlite, proforma.currencyCode),
    state: tradeDocumentState(purchaseProformaDocument, businessId, userId, proformaId),
  };
}

export function savePurchaseProforma(businessId: string, userId: string, input: PurchaseProformaInput, intent: PurchaseProformaIntent, proformaId?: string) {
  const data = purchaseProformaInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  assertProformaLinks(sqlite, PURCHASE_PROFORMA_SIDE, { partyId: data.supplierId, orderId: data.purchaseOrderId, quoteId: data.purchaseQuoteId, currencyCode: data.currencyCode }, currentProformaLinks(sqlite, PURCHASE_PROFORMA_SIDE, proformaId));
  const savedId = saveTradeDocument(purchaseProformaDocument, businessId, userId, input, intent, proformaId);
  forgetInvoiceOfAnotherParty(sqlite, PURCHASE_PROFORMA_SIDE, savedId);
  return savedId;
}

export function issuePurchaseProforma(businessId: string, userId: string, proformaId: string) {
  issueTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

export function cancelPurchaseProforma(businessId: string, userId: string, proformaId: string) {
  cancelTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

/** A cancelled pro forma is issued again (a draft when it never was). */
export function reopenPurchaseProforma(businessId: string, userId: string, proformaId: string) {
  reopenTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

export function deletePurchaseProforma(businessId: string, userId: string, proformaId: string) {
  deleteTradeDocument(purchaseProformaDocument, businessId, userId, proformaId);
}

/**
 * The purchase order the bill will count towards: the one the pro forma names
 * (none while that is a draft), else the one made from its quote since.
 * `notice`: why the quote's order is not taken.
 */
function liveOrder(businessId: string, userId: string, proforma: NonNullable<ReturnType<typeof getPurchaseProforma>>["proforma"]) {
  const named = proforma.purchaseOrderId ? getPurchaseOrder(businessId, userId, proforma.purchaseOrderId) : null;
  if (named && !isDeadStatus(named.order.status)) return { order: isLiveOrderStatus(PURCHASE_PROFORMA_SIDE, named.order.status) ? named : null, notice: "" };
  const { orderId, notice } = liveOrderOfQuote(getBusinessDb(businessId, userId).sqlite, PURCHASE_ORDER_SIDE, proforma.purchaseQuoteId, proforma.supplierId, proforma.currencyCode);
  return { order: orderId ? getPurchaseOrder(businessId, userId, orderId) : null, notice };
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
  const { order, notice } = liveOrder(businessId, userId, record.proforma);
  const part = order
    ? purchaseOrderBillLinesInput(sqlite, order, choice)
    : documentInvoiceLinesInput(sqlite, PURCHASE_ORDER_SIDE, PURCHASE_PROFORMA_SIDE, { order: { id: record.proforma.id, currencyCode: record.proforma.currencyCode }, lines: record.lines }, choice, getProformaInvoicing(sqlite, PURCHASE_ORDER_SIDE, proformaId));
  // The order's lines come with the order's prices, with or without VAT.
  return { record, orderId: order ? order.order.id : null, part, notice, amountsIncludeTax: Boolean((order?.order ?? record.proforma).amountsIncludeTax) };
}

/** Where the bill dialog stands (see `salesProformaInvoicingBasis`). */
export function purchaseProformaInvoicingBasis(businessId: string, userId: string, record: NonNullable<ReturnType<typeof getPurchaseProforma>>) {
  const { order, notice } = liveOrder(businessId, userId, record.proforma);
  const { proforma } = record;
  const asked: OrderInvoiceChoice = proforma.requestMode === "full" ? { mode: "remaining" } : { mode: proforma.requestMode, value: proforma.requestValue, amountIncludesVat: proforma.requestMode === "amount" && proforma.requestIncludesVat };
  const start = (copied: boolean, remainingMinor: number) => proformaStartChoice(asked, proforma.requestSubtotalMinor, { copied, remainingMinor });
  if (order) {
    const copied = order.relatedInvoices.some((invoice) => invoice.id === proforma.purchaseInvoiceId && invoice.payment_status !== "debited");
    return { noun: "order", amounts: order.invoicing.amounts, amountsIncludeTax: order.order.amountsIncludeTax, notice, invoices: [], copied, start: start(copied, order.invoicing.remainingMinor) };
  }
  const { invoicing, invoices, copied } = getProformaInvoicing(getBusinessDb(businessId, userId).sqlite, PURCHASE_ORDER_SIDE, proforma.id);
  return { noun: "pro forma", amounts: invoicing.amounts, amountsIncludeTax: proforma.amountsIncludeTax, notice, invoices, copied, start: start(copied, invoicing.remainingMinor) };
}

export function previewBillFromPurchaseProforma(businessId: string, userId: string, proformaId: string, choice: OrderInvoiceChoice) {
  return purchaseProformaBillInput(businessId, userId, proformaId, choice).part.preview;
}

/** Supplier pro formas made for a purchase order or quote, or copied to a purchase invoice (shown there). */
export function listPurchaseProformasFor(businessId: string, userId: string, link: "order" | "quote" | "invoice", documentId: string) {
  return listProformasFor(getBusinessDb(businessId, userId).sqlite, PURCHASE_PROFORMA_SIDE, link, documentId);
}
