import { supplierPaperNameSql } from "@/modules/documents/record-names";
import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import { assertPostDraftPermission } from "@/core/permissions/mutation-permissions";
import { maySeeCosts, withKnownCosts } from "./item-costs";
import { carryLineFields, lineFieldsOf } from "@/modules/custom-fields/carry-custom-fields";
import { goodsMicrosSql, goodsWorth, goodsWorthSql, type GoodsWorthRow } from "@/modules/documents/line-part";
import { formattedDescription, storedFormattedDescription } from "@/modules/documents/line-description";
import type { BaseStoredLine } from "@/modules/documents/document-types";
import { getBusinessDb } from "@/core/db/business";
import {
  minorToInput,
  parseMoneyToMinor,
  quantityMicrosToInput,
} from "@/modules/accounting/calculations/money";
import {
  effectiveProjectId,
  validateProjectReferences,
} from "@/modules/projects/project-validation";
import { customFieldValuesForEntitiesInDb } from "@/modules/custom-fields/custom-field-service";
import { assertKnowsJob, deliveryJob, goodsReceiptLinks } from "@/modules/documents/engine/job-documents";
import { capToOrder, getOrderFulfilment, PURCHASE_FULFILMENT, quoteLinesFulfilment } from "@/modules/documents/engine/order-fulfilment";
import {
  deleteStockDocument,
  saveStockDocument,
  voidStockDocument,
  type StockDocumentConfig,
  type StockDocumentHeader,
  type StockLine,
  hasMovedStock,
  stockDocumentEditLock,
} from "@/modules/documents/engine/stock-document-engine";
import { billMadeFromReceipt, canBeInvoiced, linkDeliveryLines, suppliedOnInvoice } from "@/modules/documents/engine/invoice-deliveries";
import { isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { bookedStockDifferences, isCoverDifference, mergedStockDifferences, repostPurchaseInvoice, stockDifferenceEntries, type StockDifference } from "@/modules/accounting/services/purchase-invoice-posting-service";
import { settleDebitedGoods } from "@/modules/accounting/services/debit-note-posting-service";
import type { InventoryDocumentIntent } from "./inventory-document";
import { keptRecords } from "@/modules/documents/engine/kept-records";
import { goodsBilledForStock, linesBilledAsCost } from "./billed-goods";
import { itemsUsedSinceReceipt } from "./inventory-chronology";
import { USES_LOCATIONS_SQL } from "./inventory-location-service";
import { goodsReceiptInputSchema, type GoodsReceiptInput } from "./goods-receipt-input";
import { assertInvoiceOfOrder, assertLinkedDocument, assertLinkedInvoice, assertLinkedQuote, matchSourceLines } from "./stock-document-links";
import { documentSectionColumns, documentSectionsInputOf } from "@/modules/document-sections/sections";
import { postedBillLines, type BillLine } from "./bill-costs";
import { flowOf, itemsBilledAhead, paperOnBill } from "./paper-goods";
import {
  getStockBalance,
  insertInventoryMovement,
  averageUnitCostMicros,
  proportionalValueMinor,
  receivedValueMinor,
  unitCostMinorForValue,
  unitCostMinorToMicros,
} from "./inventory-valuation";
import { convertToBase } from "@/modules/currency/conversion";
import { getBaseCurrency } from "@/modules/currency/currency";

export type { InventoryDocumentIntent } from "./inventory-document";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

type StoredLine = BaseStoredLine & {
  purchaseInvoiceLineId: string | null;
  itemId: string | null;
  unitCostMinor: number;
  purchaseOrderLineId: string | null;
  /** Exact base-currency value when costed from a Purchase Invoice line. */
  valueMinor?: number;
};

type GoodsReceiptData = ReturnType<typeof goodsReceiptInputSchema.parse>;

type CostedLine = Pick<StoredLine, "itemId" | "purchaseInvoiceLineId" | "quantityMicros" | "unitCostMinor" | "valueMinor"> & { /** Its value in stock now, when it is there. */ stockValueMinor?: number };

/**
 * Shares a value over lines by quantity, after the quantity `taken` by other
 * receipts; the rounding is carried along, so lines that take all of it add up to it.
 */
function shareValue<Line extends CostedLine>(lines: readonly Line[], value: { quantityMicros: number; valueMinor: number }, taken = 0): Line[] {
  let quantityMicros = taken;
  let givenMinor = proportionalValueMinor(value.valueMinor, taken, value.quantityMicros);
  return lines.map((line) => {
    quantityMicros += line.quantityMicros;
    const valueMinor = proportionalValueMinor(value.valueMinor, quantityMicros, value.quantityMicros) - givenMinor;
    givenMinor += valueMinor;
    return { ...line, valueMinor, unitCostMinor: unitCostMinorForValue(valueMinor, line.quantityMicros) };
  });
}

/** Puts changed lines back where they stood. */
const inOrder = <Line extends { id: string }>(lines: readonly Line[], changed: readonly Line[]) => {
  const byId = new Map(changed.map((line) => [line.id, line]));
  return lines.map((line) => byId.get(line.id) ?? line);
};

/** Each line at the cost of the bill line it is linked to (`takenOf`: what other receipts have of it); one that is on none stays as it is. */
function applyPurchaseInvoiceCosts<Line extends CostedLine & { id: string }>(lines: readonly Line[], bill: readonly BillLine[], takenOf: (billLineId: string) => number = () => 0): Line[] {
  return inOrder(lines, bill.flatMap((source) => shareValue(lines.filter((line) => line.purchaseInvoiceLineId === source.id), { quantityMicros: source.quantityMicros, valueMinor: source.worthMinor }, takenOf(source.id))));
}

/**
 * The cost of goods received before their bill (the lines of `receiptIds`
 * together), per item over the whole bill: the person may have split or joined
 * the lines there. Lines that fit their own bill line keep its price. Of an
 * item the bill has less of than was received, the goods that came first take
 * its price and the rest, not billed yet, keeps the receipt's own cost.
 */
function costReceivedGoods<Line extends CostedLine & { id: string }>(sqlite: Sqlite, receiptIds: readonly string[], lines: readonly Line[], bill: { id: string; lines: readonly BillLine[] }): Line[] {
  // What the bill's other receipts have of it; on paper as much as the bill counts of that (`coverDifferences`).
  const others = sqlite.prepare(`SELECT grl.item_id AS itemId, grl.purchase_invoice_line_id AS billLineId, SUM(grl.quantity_micros) AS quantityMicros, SUM(im.value_delta_minor) AS valueMinor
      FROM goods_receipts gr INNER JOIN goods_receipt_lines grl ON grl.goods_receipt_id = gr.id
      INNER JOIN inventory_movements im ON im.source_type = 'goods_receipt' AND im.source_id = gr.id AND im.source_line_id = grl.id
      WHERE gr.purchase_invoice_id = ? AND gr.id NOT IN (SELECT value FROM json_each(?)) AND gr.document_status = 'posted' AND grl.item_id IS NOT NULL
      GROUP BY 1, 2`).all(bill.id, JSON.stringify(receiptIds)) as { itemId: string; billLineId: string | null; quantityMicros: number; valueMinor: number | null }[];
  const booked = others.length ? bookedStockDifferences(sqlite, bill.id).filter((entry) => !isCoverDifference(entry)) : [];
  const paper = paperOnBill(sqlite, bill.id);
  const quantity = (list: readonly { quantityMicros: number }[]) => list.reduce((sum, line) => sum + line.quantityMicros, 0);
  return inOrder(lines, [...Map.groupBy(lines.filter((line) => line.itemId), (line) => line.itemId!)].flatMap(([itemId, received]) => {
    const billed = bill.lines.filter((line) => line.itemId === itemId);
    const taken = [...others.filter((row) => row.itemId === itemId), ...(paper(itemId) ? [{ itemId, billLineId: null, quantityMicros: paper(itemId), valueMinor: null }] : [])];
    const takenOf = (billLineId: string) => quantity(taken.filter((row) => row.billLineId === billLineId));
    const whole = { quantityMicros: quantity(billed), valueMinor: billed.reduce((sum, line) => sum + line.worthMinor, 0) };
    // Shared over what the other receipts left, so all of them together are worth what the bill says.
    const takenMinor = taken.reduce((sum, row) => sum + (row.valueMinor ?? (whole.quantityMicros ? proportionalValueMinor(whole.valueMinor, row.quantityMicros, whole.quantityMicros) : 0)), 0)
      + (taken.length ? booked.filter((entry) => entry.itemId === itemId).reduce((sum, entry) => sum + entry.amountMinor, 0) : 0);
    const left = { quantityMicros: Math.max(0, whole.quantityMicros - quantity(taken)), valueMinor: Math.max(0, whole.valueMinor - takenMinor) };
    if (left.quantityMicros < quantity(received)) return !taken.length && isAnotherUnit(received, whole) ? shareValue(received, { quantityMicros: quantity(received), valueMinor: whole.valueMinor }) : costBilledFirst(received, left);
    const fits = received.every((line) => billed.some((source) => source.id === line.purchaseInvoiceLineId))
      && billed.every((source) => quantity(received.filter((line) => line.purchaseInvoiceLineId === source.id)) + takenOf(source.id) <= source.quantityMicros);
    return fits ? applyPurchaseInvoiceCosts(received, billed, takenOf) : shareValue(received, left);
  }));
}

/** What a line is worth at the receipt's own cost: its exact value in stock while that is this cost. */
const ownValue = (line: CostedLine) =>
  line.stockValueMinor !== undefined && unitCostMinorForValue(line.stockValueMinor, line.quantityMicros) === line.unitCostMinor ? line.stockValueMinor : receivedValueMinor(line.quantityMicros, line.unitCostMinor);

/**
 * More goods than the bill has (`billed`): the first take its price, the rest
 * keeps the receipt's cost. A line that is billed in part keeps its unit cost
 * too, so that it can be worked out again.
 */
function costBilledFirst<Line extends CostedLine>(lines: readonly Line[], billed: { quantityMicros: number; valueMinor: number }): Line[] {
  let taken = 0;
  let givenMinor = 0;
  return lines.map((line) => {
    const micros = Math.min(line.quantityMicros, billed.quantityMicros - taken);
    taken += micros;
    const upTo = taken ? proportionalValueMinor(billed.valueMinor, taken, billed.quantityMicros) : 0;
    const billedMinor = upTo - givenMinor;
    givenMinor = upTo;
    if (micros === line.quantityMicros) return { ...line, valueMinor: billedMinor, unitCostMinor: unitCostMinorForValue(billedMinor, micros) };
    const own = ownValue(line);
    return { ...line, valueMinor: billedMinor + own - proportionalValueMinor(own, micros, line.quantityMicros) };
  });
}

/** One box for ten pieces: at most a quarter as many as were received, for about the value (a fifth more or less) of all of them. As pieces they would cost four times as much. */
function isAnotherUnit(lines: readonly CostedLine[], billed: { quantityMicros: number; valueMinor: number }) {
  const own = lines.reduce((sum, line) => sum + ownValue(line), 0);
  return billed.quantityMicros > 0 && billed.quantityMicros * 4 <= lines.reduce((sum, line) => sum + line.quantityMicros, 0) && own > 0 && Math.abs(billed.valueMinor - own) * 5 <= own;
}

/**
 * A posted receipt saved again on the same bill: a line with the same item,
 * quantity and unit cost keeps the exact value it has in stock. The unit cost
 * is rounded, so working the value out from it again would move it.
 */
function keepStoredValues(sqlite: Sqlite, entered: readonly StoredLine[], costed: StoredLine[], receiptId: string, billId: string): StoredLine[] {
  const rows = sqlite.prepare(`SELECT grl.item_id, grl.quantity_micros, grl.unit_cost_minor, im.value_delta_minor AS value_minor
    FROM goods_receipts gr
    INNER JOIN inventory_movements im ON im.source_type = 'goods_receipt' AND im.source_id = gr.id
    INNER JOIN goods_receipt_lines grl ON grl.id = im.source_line_id
    WHERE gr.id = ? AND COALESCE(gr.purchase_invoice_id, '') = ? ORDER BY grl.position`).all(receiptId, billId) as { item_id: string; quantity_micros: number; unit_cost_minor: number; value_minor: number }[];
  return entered.map((line, index) => {
    const at = rows.findIndex((row) => row.item_id === line.itemId && row.quantity_micros === line.quantityMicros && row.unit_cost_minor === line.unitCostMinor);
    if (at < 0) return costed[index];
    const [{ value_minor: valueMinor }] = rows.splice(at, 1);
    return valueMinor === receivedValueMinor(line.quantityMicros, line.unitCostMinor) ? line : { ...line, valueMinor };
  });
}

function postMovements(
  sqlite: Sqlite,
  receipt: StockDocumentHeader,
  lines: readonly StockLine<StoredLine>[],
) {
  for (const line of lines) {
    const valueMinor = line.valueMinor ?? receivedValueMinor(line.quantityMicros, line.unitCostMinor);
    insertInventoryMovement(sqlite, {
      date: receipt.date,
      itemId: line.itemId,
      locationId: receipt.locationId,
      movementType: "goods_receipt",
      quantityDeltaMicros: line.quantityMicros,
      unitCostMicros: line.valueMinor === undefined
        ? unitCostMinorToMicros(line.unitCostMinor)
        : averageUnitCostMicros(valueMinor, line.quantityMicros),
      valueDeltaMinor: valueMinor,
      sourceType: "goods_receipt",
      sourceId: receipt.id,
      sourceLineId: line.id,
      projectId: effectiveProjectId(line.projectId, receipt.projectId),
      description: receipt.number,
      createdAt: receipt.createdAt,
    });
  }
}

const goodsReceiptDocument: StockDocumentConfig<GoodsReceiptData, StoredLine, { item_id: string; location_id: string }[]> = {
  sourceType: "goods_receipt",
  label: "Goods Receipt",
  pluralLabel: "Goods Receipts",
  lockLabel: "Goods receipt",
  schema: goodsReceiptInputSchema,
  table: "goods_receipts",
  numberColumn: "receipt_number",
  numbering: "goodsReceipt",
  scope: "goods-receipts",
  lines: {
    table: "goods_receipt_lines",
    parentColumn: "goods_receipt_id",
    columns: {
      item_id: (line) => line.itemId,
      description: (line) => line.description,
      description_rich: storedFormattedDescription,
      quantity_micros: (line) => line.quantityMicros,
      unit_cost_minor: (line) => line.unitCostMinor,
      project_id: (line) => line.projectId,
      purchase_order_line_id: (line) => line.purchaseOrderLineId,
      purchase_invoice_line_id: (line) => line.purchaseInvoiceLineId,
      position: (line) => line.lineIndex,
    },
  },
  direction: "in",
  movementType: "goods_receipt",
  missingMovementMessage: "The original Goods Receipt movement could not be found.",
  headerColumns: (data) => ({
    supplier_id: data.supplierId,
    purchase_quote_id: data.purchaseQuoteId || null,
    purchase_order_id: data.purchaseOrderId || null,
    purchase_invoice_id: data.purchaseInvoiceId || null,
    date: data.date,
    location_id: data.locationId || null,
    updates_stock: data.updatesStock ? 1 : 0,
    reference: data.reference || null,
    subject: data.subject || null,
    project_id: data.projectId || null,
    notes: data.notes || null,
    ...documentSectionColumns(data),
  }),
  validateHeader(sqlite, data, documentId) {
    const kept = keptRecords(sqlite, [["goods_receipts", documentId], ["purchase_quotes", data.purchaseQuoteId], ["purchase_orders", data.purchaseOrderId], ["purchase_invoices", data.purchaseInvoiceId]]);
    const supplier = sqlite.prepare("SELECT is_active FROM suppliers WHERE id = ?").get(data.supplierId) as { is_active: number } | undefined;
    if (!supplier || (!supplier.is_active && !kept.partyIds.includes(data.supplierId))) throw new Error("Choose an active supplier.");
    const linked = { party: "supplier_id", partyId: data.supplierId } as const;
    if (data.purchaseQuoteId) assertLinkedQuote(sqlite, { ...linked, id: data.purchaseQuoteId, table: "purchase_quotes", label: "purchase quote" }, { table: "goods_receipts", column: "purchase_quote_id", id: documentId });
    // A closed order still takes goods (closed when its bills cover it, before everything arrived).
    if (data.purchaseOrderId) assertLinkedDocument(sqlite, { ...linked, id: data.purchaseOrderId, table: "purchase_orders", status: "status", allowed: ["issued", "closed"], label: "purchase order" });
    if (data.purchaseInvoiceId) assertLinkedInvoice(sqlite, { ...linked, id: data.purchaseInvoiceId, table: "purchase_invoices", label: "purchase invoice" }, { table: "goods_receipts", column: "purchase_invoice_id", id: documentId });
    assertInvoiceOfOrder(sqlite, "purchase_invoices", data.purchaseInvoiceId, data.purchaseOrderId);
    validateProjectReferences(sqlite, {
      headerProjectId: data.projectId,
      lineProjectIds: data.lines.map((line) => line.projectId),
      keptProjectIds: kept.projectIds,
    });
    if (!documentId && data.known) assertKnowsJob(deliveryJob(sqlite, PURCHASE_FULFILMENT, goodsReceiptLinks(data)), data.known, goodsReceiptLinks(data));
  },
  prepareLine: (line, base) => ({
    ...base,
    unitPriceMinor: 0,
    netAmountMinor: 0,
    taxCodeId: "",
    taxAmountMinor: 0,
    grossAmountMinor: 0,
    unitCostMinor: parseMoneyToMinor(line.unitCost, "Unit cost"),
    purchaseOrderLineId: line.purchaseOrderLineId || null,
    purchaseInvoiceLineId: line.purchaseInvoiceLineId || null,
  }),
  validateSources(sqlite, data, lines) {
    matchSourceLines(sqlite, { table: "purchase_order_lines", parent: "purchase_order_id", id: data.purchaseOrderId }, lines, "purchaseOrderLineId");
    matchSourceLines(sqlite, { table: "purchase_invoice_lines", parent: "purchase_invoice_id", id: data.purchaseInvoiceId }, lines, "purchaseInvoiceLineId");
  },
  valueLines(sqlite, lines, data, receiptId) {
    const bill = data.purchaseInvoiceId ? postedBillLines(sqlite, data.purchaseInvoiceId) : [];
    if (!receiptId) return applyPurchaseInvoiceCosts(lines, bill);
    const madeFrom = billMadeFromReceipt(sqlite, receiptId);
    if (!madeFrom || madeFrom.id !== data.purchaseInvoiceId) return keepStoredValues(sqlite, lines, applyPurchaseInvoiceCosts(lines, bill), receiptId, data.purchaseInvoiceId ?? "");
    // The same costs as when its bill was posted (revalueReceiptsFromBill).
    const ahead = itemsBilledAhead(sqlite, flowOf(sqlite, madeFrom.id, madeFrom.orderId));
    const costed = bill.length ? costReceivedGoods(sqlite, [receiptId], lines, { id: madeFrom.id, lines: bill }) : lines;
    return keepStoredValues(sqlite, lines, costed.map((line, index) => (line.itemId && ahead.has(line.itemId) ? lines[index] : line)), receiptId, madeFrom.id);
  },
  dueInStock: (sqlite, data) => goodsBilledForStock(sqlite, data.purchaseInvoiceId),
  staysOut: (sqlite, lines, data, receiptId) => linesBilledAsCost(sqlite, lines, { id: receiptId, billId: data.purchaseInvoiceId, orderId: data.purchaseOrderId }),
  loadPostedState(sqlite, receiptId) {
    const oldMovements = sqlite.prepare(`
      SELECT item_id, location_id
      FROM inventory_movements
      WHERE source_type = 'goods_receipt' AND source_id = ?
    `).all(receiptId) as { item_id: string; location_id: string }[];
    return oldMovements;
  },
  /** Re-posting must not leave any item/location the receipt touched with negative stock. */
  afterMovementsRemoved(sqlite, oldMovements, lines, data) {
    const affected = new Set(
      oldMovements.map((movement) => `${movement.item_id}\u0000${movement.location_id}`),
    );
    const incoming = new Map<string, number>();
    for (const line of lines) {
      const key = `${line.itemId}\u0000${data.locationId}`;
      incoming.set(key, (incoming.get(key) ?? 0) + line.quantityMicros);
      affected.add(key);
    }
    for (const key of affected) {
      const [itemId, locationId] = key.split("\u0000");
      const nextQuantity = getStockBalance(sqlite, itemId, locationId).quantityMicros
        + (incoming.get(key) ?? 0);
      if (nextQuantity < 0) {
        throw new Error("Cannot edit this goods receipt because some received stock has already been consumed.");
      }
    }
  },
  stockValue: (line) => line.valueMinor ?? receivedValueMinor(line.quantityMicros, line.unitCostMinor),
  post: (sqlite, header, lines) => postMovements(sqlite, header, lines),
  beforeVoidLine(sqlite, line, locationId) {
    const balance = getStockBalance(sqlite, line.item_id, locationId);
    if (balance.quantityMicros < line.quantity_micros) {
      throw new Error("Cannot cancel this goods receipt because the stock has already been consumed.");
    }
  },
  afterStockChanged(sqlite, invoiceIds) {
    for (const invoiceId of invoiceIds) settleBillStock(sqlite, invoiceId);
  },
  afterGoodsMoved: (sqlite, actor, { invoiceIds, orderIds }) => settleDebitedGoods(sqlite, actor, { billIds: invoiceIds, orderIds }),
};

export function getGoodsReceipt(businessId: string, userId: string, receiptId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const receipt = sqlite.prepare(`
    SELECT gr.*, s.name AS supplier_name, l.code AS location_code, l.name AS location_name,
      po.order_number, pi.internal_number, pi.supplier_invoice_number, ${purchaseDocumentNameSql("pi")} AS invoice_name, pi.document_status AS invoice_status, pq.quote_number, ${supplierPaperNameSql("pq", "quote_number")} AS quote_name,
      ${canBeInvoiced(PURCHASE_FULFILMENT, "gr")} AS can_be_invoiced
    FROM goods_receipts gr
    INNER JOIN suppliers s ON s.id = gr.supplier_id
    LEFT JOIN inventory_locations l ON l.id = gr.location_id AND ${USES_LOCATIONS_SQL}
    LEFT JOIN purchase_orders po ON po.id = gr.purchase_order_id
    LEFT JOIN purchase_quotes pq ON pq.id = gr.purchase_quote_id
    LEFT JOIN purchase_invoices pi ON pi.id = gr.purchase_invoice_id
    WHERE gr.id = ?
  `).get(receiptId) as (Record<string, unknown> & { notes: string | null }) | undefined;
  if (!receipt) return null;
  const lines = sqlite.prepare(`
    SELECT grl.*, i.sku, i.name AS item_name, (SELECT p.name FROM projects p WHERE p.id = grl.project_id) AS project_name, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name,
      COALESCE((
        SELECT value_delta_minor
        FROM inventory_movements im
        WHERE im.source_type = 'goods_receipt' AND im.source_line_id = grl.id
      ), 0) AS value_minor
    FROM goods_receipt_lines grl
    LEFT JOIN inventory_items i ON i.id = grl.item_id
    WHERE grl.goods_receipt_id = ?
    ORDER BY grl.position
  `).all(receiptId) as Record<string, unknown>[];
  const customFields = customFieldValuesForEntitiesInDb(sqlite, "goods_receipt_line", lines.map((line) => String(line.id)));
  for (const line of lines) line.customFields = customFields.get(String(line.id)) ?? {};
  return { receipt, lines, movedStock: hasMovedStock(sqlite, "goods_receipt", receiptId), editLock: stockDocumentEditLock(sqlite, "goods_receipt", { id: receiptId, date: String(receipt.date), status: String(receipt.document_status) }) };
}

export function saveGoodsReceipt(
  businessId: string,
  userId: string,
  input: GoodsReceiptInput,
  intent: InventoryDocumentIntent,
  receiptId?: string,
) {
  return saveStockDocument(goodsReceiptDocument, businessId, userId, maySeeCosts(businessId, userId) ? input : costsKept(businessId, userId, input, receiptId), intent, receiptId);
}

/** Saved by somebody who may not see what it costs: the costs come from the receipt itself, its order, bill or quote, or the item. */
function costsKept(businessId: string, userId: string, input: GoodsReceiptInput, receiptId?: string) {
  const record = receiptId ? getGoodsReceipt(businessId, userId, receiptId) : null;
  const { purchaseInvoiceId: invoiceId, purchaseOrderId: orderId, purchaseQuoteId: quoteId } = input;
  const minorUnit = getBaseCurrency(getBusinessDb(businessId, userId).sqlite).minor_unit;
  const linked = [...(invoiceId ? getReceiptSourceLines(businessId, userId, { invoiceId }) : []), ...(orderId ? getReceiptSourceLines(businessId, userId, { orderId }) : []), ...(quoteId ? getReceiptSourceLines(businessId, userId, { quoteId }) : [])];
  return withKnownCosts(businessId, userId, input, record ? goodsReceiptToInput(record).lines : [], linked.map((row) => ({
    itemId: String(row.item_id ?? ""), description: "", quantity: "", purchaseOrderLineId: String(row.source_line_id), purchaseInvoiceLineId: String(row.source_line_id),
    unitCost: minorToInput(receiptSourceUnitCostMinor(row as unknown as ReceiptSourceRow, minorUnit), minorUnit),
  })) as GoodsReceiptInput["lines"]);
}

/** Posts a draft as it was saved (from its page or its list). */
export function postDraftGoodsReceipt(businessId: string, userId: string, receiptId: string) {
  assertPostDraftPermission(businessId, userId, "goods-receipts", false);
  const record = getGoodsReceipt(businessId, userId, receiptId);
  if (!record) throw new Error("Goods receipt not found.");
  if (record.receipt.document_status !== "draft") throw new Error("Only a draft goods receipt can be posted.");
  return saveStockDocument(goodsReceiptDocument, businessId, userId, goodsReceiptToInput(record), "post", receiptId, true);
}

export function voidGoodsReceipt(businessId: string, userId: string, receiptId: string, options: { day?: string } = {}) {
  voidStockDocument(goodsReceiptDocument, businessId, userId, receiptId, options);
}

export function deleteGoodsReceipt(businessId: string, userId: string, receiptId: string) {
  deleteStockDocument(goodsReceiptDocument, businessId, userId, receiptId);
}

/**
 * What a bill did to the stock value of a receipt that was there already (base
 * currency). `kept`: why its value, or `keptMinor` of it, stayed. `costs`: the
 * part of `keptMinor` that is a cost of sales, by item.
 */
/** Why a receipt that is in stock can't go on a bill (`addDeliveriesToInvoice` refuses it). */
export const GOODS_AS_COST = "the purchase invoice has the goods as a cost";

export type ReceiptRevaluation = { receiptId: string; number: string; changedMinor: number; keptMinor: number; kept: string | null; costs: StockDifference[] };

/**
 * Goods received before their bill were valued at the receipt's own cost. Once
 * the bill is posted they take its cost, which is what it put on the inventory
 * account: quantity, date and order of the movements stay. An item keeps its
 * value when it was used since (cost of sales was worked out from it) and when
 * the receipt is in a closed period. The price difference is then a cost of sales
 * (`costs`), booked with the bill, so the inventory account and the stock agree.
 * Goods billed below their value after an advance on the order keep it too: the
 * advance put the rest on the inventory account. Goods the bill has as a cost
 * are on no inventory account, so nothing of them is booked (`GOODS_AS_COST`). Call inside the transaction,
 * with the bill marked as posted; `added`: only these receipts, just put on a
 * bill that was posted before.
 */
export function revalueReceiptsFromBill(sqlite: Sqlite, invoiceId: string, added?: readonly string[]): ReceiptRevaluation[] {
  const receipts = sqlite.prepare(`SELECT gr.id, gr.receipt_number AS number, gr.date, COALESCE(gr.purchase_order_id, pi.purchase_order_id) AS orderId
    FROM goods_receipts gr INNER JOIN purchase_invoices pi ON pi.id = gr.purchase_invoice_id
    WHERE pi.id = ? AND gr.document_status = 'posted' ${added ? "AND gr.id IN (SELECT value FROM json_each(?))" : ""}
    ORDER BY gr.date, gr.created_at, gr.rowid`).all(invoiceId, ...(added ? [JSON.stringify(added)] : [])) as { id: string; number: string; date: string; orderId: string | null }[];
  if (!receipts.length) return [];
  if (!added) for (const receipt of receipts) linkDeliveryLines(sqlite, PURCHASE_FULFILMENT, receipt.id, invoiceId);
  const billed = new Set(sqlite.prepare("SELECT item_id FROM purchase_invoice_lines WHERE purchase_invoice_id = ?").pluck().all(invoiceId) as (string | null)[]);
  const bill = postedBillLines(sqlite, invoiceId);
  const updateLine = sqlite.prepare("UPDATE goods_receipt_lines SET unit_cost_minor = ? WHERE id = ?");
  const updateMovement = sqlite.prepare("UPDATE inventory_movements SET unit_cost_micros = ?, value_delta_minor = ? WHERE id = ?");
  const ids = receipts.map((receipt) => receipt.id);
  const lines = sqlite.prepare(`SELECT gr.id AS receiptId, grl.id, grl.item_id AS itemId, grl.quantity_micros AS quantityMicros, grl.unit_cost_minor AS unitCostMinor,
        grl.purchase_invoice_line_id AS purchaseInvoiceLineId, im.id AS movementId, im.value_delta_minor AS stockValueMinor
      FROM inventory_movements im INNER JOIN goods_receipt_lines grl ON grl.id = im.source_line_id INNER JOIN goods_receipts gr ON gr.id = im.source_id
      WHERE im.source_type = 'goods_receipt' AND im.source_id IN (SELECT value FROM json_each(?)) ORDER BY gr.date, gr.created_at, gr.rowid, grl.position`).all(JSON.stringify(ids)) as (CostedLine & { receiptId: string; id: string; itemId: string; movementId: string; stockValueMinor: number })[];
  // Together, so receipts that share a bill line add up to it to the fils.
  const valued = costReceivedGoods(sqlite, ids, lines, { id: invoiceId, lines: bill });
  const costed = Map.groupBy(valued, (line) => line.receiptId);
  return receipts.flatMap((receipt): ReceiptRevaluation[] => {
    const ahead = itemsBilledAhead(sqlite, flowOf(sqlite, invoiceId, receipt.orderId));
    const closed = isDateLocked(sqlite, receipt.date);
    const used = itemsUsedSinceReceipt(sqlite, receipt.id);
    const result: ReceiptRevaluation = { receiptId: receipt.id, number: receipt.number, changedMinor: 0, keptMinor: 0, kept: null, costs: [] };
    for (const [itemId, goods] of Map.groupBy(costed.get(receipt.id) ?? [], (line) => line.itemId)) {
      const asCost = billed.has(itemId) && !bill.some((line) => line.itemId === itemId);
      const difference = goods.reduce((sum, line) => sum + (asCost ? 0 : line.valueMinor!) - line.stockValueMinor, 0);
      const advance = difference < 0 && ahead.has(itemId);
      const reason = asCost ? GOODS_AS_COST
        : advance ? "part of its order was billed in advance"
        : closed ? "its date is in a closed period"
        : used.has(itemId) ? "its goods were used before the purchase invoice" : null;
      if (reason) {
        if (difference) {
          result.keptMinor += difference;
          result.kept = asCost ? reason : result.kept ?? reason;
          if (!advance && !asCost) result.costs.push({ itemId, amountMinor: difference, reason: closed ? "closed" : "used" });
        }
        continue;
      }
      for (const line of goods) {
        if (line.valueMinor === line.stockValueMinor) continue;
        updateLine.run(line.unitCostMinor, line.id);
        updateMovement.run(averageUnitCostMicros(line.valueMinor!, line.quantityMicros), line.valueMinor, line.movementId);
      }
      result.changedMinor += difference;
    }
    return result.changedMinor || result.kept ? [result] : [];
  });
}

/** Receipts just put on a bill that was posted before: they take its cost, and what their stock can't take is booked with the bill. */
export function costAddedReceipts(sqlite: Sqlite, billId: string, receiptIds: readonly string[]): ReceiptRevaluation[] {
  const booked = bookedStockDifferences(sqlite, billId);
  const revaluations = revalueReceiptsFromBill(sqlite, billId, receiptIds);
  const added = stockDifferenceEntries(sqlite, billId, revaluations.flatMap((entry) => entry.costs));
  if (added.length) repostPurchaseInvoice(sqlite, billId, mergedStockDifferences([...booked, ...added]));
  // More on the bill now than it has: which of the goods are billed goes by the day they came, not by the day they were added.
  settleBillStock(sqlite, billId);
  return revaluations;
}

/**
 * Keeps a posted bill's own entry in step with its receipts after one of them
 * was voided, saved again or moved to another bill: what the bill booked as a
 * cost of sales for goods the stock couldn't take is worked out anew, and so is
 * which of its goods are billed when more were received.
 */
function settleBillStock(sqlite: Sqlite, billId: string) {
  const entries = bookedStockDifferences(sqlite, billId);
  const booked = entries.filter((entry) => !isCoverDifference(entry));
  if (!booked.length && !hasOtherValue(sqlite, billId)) return;
  const differences = stockDifferenceEntries(sqlite, billId, revalueReceiptsFromBill(sqlite, billId).flatMap((entry) => entry.costs));
  if (JSON.stringify(differences) !== JSON.stringify(booked)) repostPurchaseInvoice(sqlite, billId, [...differences, ...entries.filter(isCoverDifference)]);
}

/** Whether stock on the bill can have another value than the bill says: more came than was billed, or it was so until now and what is left still has its own cost. */
function hasOtherValue(sqlite: Sqlite, billId: string): boolean {
  const stock = sqlite.prepare(`SELECT m.item_id AS itemId, SUM(m.quantity_delta_micros) AS micros, SUM(m.value_delta_minor) AS valueMinor, COUNT(*) AS movements FROM goods_receipts gr
      INNER JOIN inventory_movements m ON m.source_type = 'goods_receipt' AND m.source_id = gr.id
      WHERE gr.purchase_invoice_id = ? AND gr.document_status = 'posted' GROUP BY m.item_id`).all(billId) as { itemId: string; micros: number; valueMinor: number; movements: number }[];
  if (!stock.length) return false;
  const lines = postedBillLines(sqlite, billId);
  return lines.length > 0 && stock.some((row) => {
    const billed = lines.filter((line) => line.itemId === row.itemId);
    const micros = billed.reduce((sum, line) => sum + line.quantityMicros, 0);
    const valueMinor = billed.reduce((sum, line) => sum + line.worthMinor, 0);
    return row.micros > micros || Math.abs(row.valueMinor - proportionalValueMinor(valueMinor, row.micros, micros)) > row.movements;
  });
}

export function goodsReceiptToInput(
  record: NonNullable<ReturnType<typeof getGoodsReceipt>>,
): GoodsReceiptInput {
  const receipt = record.receipt;
  return {
    supplierId: String(receipt.supplier_id),
    purchaseQuoteId: String(receipt.purchase_quote_id ?? ""),
    purchaseOrderId: String(receipt.purchase_order_id ?? ""),
    purchaseInvoiceId: String(receipt.purchase_invoice_id ?? ""),
    date: String(receipt.date),
    locationId: String(receipt.location_id ?? ""),
    updatesStock: Boolean(receipt.updates_stock),
    reference: String(receipt.reference ?? ""),
    projectId: String(receipt.project_id ?? ""),
    notes: String(receipt.notes ?? ""),
    terms: String(receipt.terms ?? ""),
    ...documentSectionsInputOf({ contentSections: receipt.content_sections, termsSections: receipt.terms_sections, subject: receipt.subject as string | null }),
    lines: record.lines.map((line) => ({
      itemId: String(line.item_id ?? ""),
      description: String(line.description),
      ...formattedDescription({ description: String(line.description), descriptionRich: line.description_rich as string | null }),
      quantity: quantityMicrosToInput(Number(line.quantity_micros)),
      unitCost: minorToInput(Number(line.unit_cost_minor)),
      projectId: String(line.project_id ?? ""),
      purchaseOrderLineId: String(line.purchase_order_line_id ?? ""),
      purchaseInvoiceLineId: String(line.purchase_invoice_line_id ?? ""),
      customFields: line.customFields as Record<string, string>,
    })),
  };
}

export function getReceiptSourceLines(
  businessId: string,
  userId: string,
  source: { quoteId?: string; orderId?: string; invoiceId?: string },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  if (source.quoteId) {
    const received = quoteLinesFulfilment(sqlite, PURCHASE_FULFILMENT, source.quoteId);
    return (sqlite.prepare(`
      SELECT pql.id AS source_line_id, pql.item_id, pql.description, pql.description_rich, pql.quantity_micros,
        pql.unit_price_minor, pql.net_amount_minor, pql.tax_amount_minor, pql.project_id, pq.supplier_id,
        pq.project_id AS header_project_id, pq.currency_code, pq.exchange_rate_to_base,
        c.minor_unit AS currency_minor_unit, COALESCE(tc.is_recoverable, 1) AS is_recoverable
      FROM purchase_quote_lines pql
      INNER JOIN purchase_quotes pq ON pq.id = pql.quote_id
      LEFT JOIN currencies c ON c.code = pq.currency_code
      LEFT JOIN tax_codes tc ON tc.id = pql.tax_code_id
      WHERE pq.id = ?
      ORDER BY pql.position
    `).all(source.quoteId) as Record<string, unknown>[]).map((row): Record<string, unknown> => ({ ...row, completed_micros: received.get(String(row.source_line_id)) ?? 0 }));
  }
  if (source.orderId) {
    // Received on the order as its page shows it (receipts made from its bills count too).
    const received = getOrderFulfilment(sqlite, PURCHASE_FULFILMENT, source.orderId).doneByLine;
    return (sqlite.prepare(`
      SELECT pol.id AS source_line_id, pol.item_id, pol.description, pol.description_rich, pol.quantity_micros,
        pol.unit_price_minor, pol.net_amount_minor, pol.tax_amount_minor, pol.project_id, po.supplier_id,
        po.project_id AS header_project_id, po.currency_code, po.exchange_rate_to_base,
        c.minor_unit AS currency_minor_unit, COALESCE(tc.is_recoverable, 1) AS is_recoverable
      FROM purchase_order_lines pol
      INNER JOIN purchase_orders po ON po.id = pol.purchase_order_id
      LEFT JOIN currencies c ON c.code = po.currency_code
      LEFT JOIN tax_codes tc ON tc.id = pol.tax_code_id
      WHERE po.id = ? AND po.status IN ('issued', 'closed')
      ORDER BY pol.position
    `).all(source.orderId) as Record<string, unknown>[]).map((row): Record<string, unknown> => ({ ...row, completed_micros: received.get(String(row.source_line_id)) ?? 0 }));
  }
  if (source.invoiceId) {
    // What the bill's own receipts already took, whichever of its lines an item is on.
    const lines = sqlite.prepare(`
      SELECT pil.id AS source_line_id, pil.item_id, pil.description, pil.description_rich, ${goodsMicrosSql("pil")} AS quantity_micros,
        pil.unit_price_minor, pil.net_amount_minor, pil.tax_amount_minor, pil.project_id, pi.supplier_id,
        pi.project_id AS header_project_id, pi.currency_code, pi.exchange_rate_to_base,
        c.minor_unit AS currency_minor_unit, COALESCE(tc.is_recoverable, 1) AS is_recoverable, ${goodsWorthSql("pil", "pi")}
      FROM purchase_invoice_lines pil
      INNER JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
      LEFT JOIN currencies c ON c.code = pi.currency_code
      LEFT JOIN tax_codes tc ON tc.id = pil.tax_code_id
      WHERE pi.id = ? AND pi.document_status = 'posted'
      ORDER BY pil.position
    `).all(source.invoiceId) as Record<string, unknown>[];
    const received = suppliedOnInvoice(sqlite, PURCHASE_FULFILMENT, source.invoiceId, lines.map((line) => ({ id: String(line.source_line_id), item_id: line.item_id as string | null, quantity_micros: Number(line.quantity_micros) })));
    // A part of the agreement is about the whole goods: they cost what was agreed.
    return lines.map((line): Record<string, unknown> => {
      const { all_pieces, line_micros, line_price, part_micros, part_price, already_minor, line_base, ...row } = line as Record<string, unknown> & GoodsWorthRow;
      const whole = (minor: unknown) => goodsWorth(Number(minor), { all_pieces, line_micros, line_price, part_micros, part_price, already_minor, line_base });
      return { ...row, net_amount_minor: whole(row.net_amount_minor), tax_amount_minor: whole(row.tax_amount_minor), completed_micros: received.get(String(row.source_line_id)) ?? 0 };
    });
  }
  return [];
}

type ReceiptSourceRow = {
  quantity_micros: number;
  net_amount_minor: number;
  tax_amount_minor: number;
  currency_code: string | null;
  exchange_rate_to_base: string | null;
  currency_minor_unit: number | null;
  is_recoverable: number;
};

/**
 * A source line's cost per unit in the base currency, as stock is valued: its
 * net amount (after line and document discounts) plus any non-recoverable
 * VAT, converted at the order's or bill's own rate, per unit received. The
 * same value a bill posts to Inventory (see applyPurchaseInvoiceCosts).
 */
export function receiptSourceUnitCostMinor(row: ReceiptSourceRow, baseMinorUnit: number) {
  const quantityMicros = Number(row.quantity_micros);
  if (quantityMicros <= 0) return 0;
  const currencyMinorUnit = row.currency_minor_unit ?? baseMinorUnit;
  const rate = row.exchange_rate_to_base || "1";
  const baseNet = convertToBase(Number(row.net_amount_minor), currencyMinorUnit, baseMinorUnit, rate);
  const baseNonRecoverableTax = Number(row.is_recoverable) ? 0 : convertToBase(Number(row.tax_amount_minor), currencyMinorUnit, baseMinorUnit, rate);
  return unitCostMinorForValue(baseNet + baseNonRecoverableTax, quantityMicros);
}

/** Form lines of a new goods receipt for what is still to receive on a purchase order or bill (unit cost in the base currency). */
export function goodsReceiptLinesFromSource(businessId: string, userId: string, source: { quoteId?: string; orderId?: string; invoiceId?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const baseMinorUnit = getBaseCurrency(sqlite).minor_unit;
  const left = getReceiptSourceLines(businessId, userId, source).map((row) => ({ row, itemId: row.item_id ? String(row.item_id) : null, description: String(row.description), left: Number(row.quantity_micros) - Number(row.completed_micros) }));
  const fields = lineFieldsOf(sqlite, source.invoiceId ? "purchase_invoice_line" : source.orderId ? "purchase_order_line" : "purchase_quote_line", left.map(({ row }) => String(row.source_line_id)));
  return carryLineFields(businessId, userId, "goods_receipt_line", (source.invoiceId ? capToOrder(sqlite, PURCHASE_FULFILMENT, source.invoiceId, left) : left)
    .filter((line) => line.left > 0)
    .map(({ row, left: leftMicros }) => ({
      itemId: String(row.item_id ?? ""),
      description: String(row.description),
      ...formattedDescription({ description: String(row.description), descriptionRich: row.description_rich as string | null }),
      quantity: quantityMicrosToInput(leftMicros),
      unitCost: minorToInput(receiptSourceUnitCostMinor(row as unknown as ReceiptSourceRow, baseMinorUnit), baseMinorUnit),
      projectId: String(row.project_id ?? ""),
      purchaseOrderLineId: source.orderId ? String(row.source_line_id) : "",
      purchaseInvoiceLineId: source.invoiceId ? String(row.source_line_id) : "",
      customFields: fields.get(String(row.source_line_id)),
    })));
}
