import type Database from "better-sqlite3";
import { REFUND_OR_CANCEL } from "@/lib/undo-words";
import { goodsMicrosSql, goodsTogether, namesAllPiecesSql, type LinePartInput } from "@/modules/documents/line-part";
import { FieldInputError } from "@/lib/action-result";
import { parseQuantityToMicros } from "@/modules/accounting/calculations/money";
import { ITEM_PURCHASE_ACCOUNT_SQL } from "@/modules/accounting/services/document-line-calculator";
import { PURCHASE_FULFILMENT, postedDocumentsOf } from "@/modules/documents/engine/order-fulfilment";
import { notFullyCredited, PURCHASE_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { formatQuantityMicros } from "./inventory-format";
import { paperBilledOnOrder } from "./paper-goods";

/**
 * What a purchase invoice puts on the inventory account is what its goods
 * receipts bring into stock: the ledger and the stock value stay the same
 * amount although "Track stock" is turned on or off in between. So
 *
 *  - an item that a receipt brought into stock is booked there, also when it
 *    isn't tracked any more by the time the bill comes;
 *  - what a bill booked as a cost is in no stock: a receipt of it is proof
 *    only, also when the item is tracked by then;
 *  - what came on paper only is a cost on its bill, before it or after.
 */

type Sqlite = Database.Database;

/** SQL: whether the bill line `line` is on the inventory account. */
export const onInventorySql = (line: string) => `EXISTS (SELECT 1 FROM accounts ba WHERE ba.id = ${line}.expense_account_id AND ba.type = 'asset')`;

const MOVED = "EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = 'goods_receipt' AND m.source_id = grl.goods_receipt_id AND m.source_line_id = grl.id)";

/** Quantities per item on a purchase order: on its posted bills (not debited in full) as goods and as a cost, and on its posted receipts into stock and on paper. */
function orderQuantities(sqlite: Sqlite, orderId: string, except: { billIds?: readonly string[]; receiptId?: string }) {
  const billed = sqlite.prepare(`SELECT pil.item_id AS itemId, ${onInventorySql("pil")} AS counts, si.id AS invoiceId, ${goodsMicrosSql("pil")} AS micros, ${namesAllPiecesSql("pil")} AS allPieces, si.internal_number AS number
      FROM purchase_invoice_lines pil INNER JOIN purchase_invoices si ON si.id = pil.purchase_invoice_id
      WHERE si.purchase_order_id = ? AND si.document_status = 'posted' AND ${notFullyCredited(PURCHASE_ORDER_SIDE)} AND pil.item_id IS NOT NULL AND si.id NOT IN (SELECT value FROM json_each(?))
      ORDER BY si.internal_number`).all(orderId, JSON.stringify(except.billIds ?? [])) as { itemId: string; counts: number; invoiceId: string; micros: number; allPieces: number; number: string }[];
  const ordered = sqlite.prepare("SELECT COALESCE(SUM(quantity_micros), 0) FROM purchase_order_lines WHERE purchase_order_id = ? AND item_id = ?").pluck();
  const onBills = (itemId: string, counts: number) => {
    const own = billed.filter((row) => row.itemId === itemId && row.counts === counts);
    return own.length ? goodsTogether(own, ordered.get(orderId, itemId) as number) : 0;
  };
  const received = sqlite.prepare(`SELECT grl.item_id AS itemId, ${MOVED} AS counts, SUM(grl.quantity_micros) AS micros
      FROM (${postedDocumentsOf(PURCHASE_FULFILMENT)}) x INNER JOIN goods_receipt_lines grl ON grl.goods_receipt_id = x.id
      WHERE x.order_id = ? AND grl.item_id IS NOT NULL AND x.id <> ?
      GROUP BY 1, 2`).all(orderId, except.receiptId ?? "") as { itemId: string; counts: number; micros: number }[];
  // Goods on paper that a bill took off the inventory account again: no other bill has them.
  const taken = paperBilledOnOrder(sqlite, orderId, except.billIds);
  const of = (rows: readonly { itemId: string; counts: number; micros: number }[], itemId: string, counts: number) => rows.find((row) => row.itemId === itemId && row.counts === counts)?.micros ?? 0;
  return {
    asGoods: (itemId: string) => onBills(itemId, 1),
    asCost: (itemId: string) => onBills(itemId, 0),
    costBill: (itemId: string) => billed.find((row) => row.itemId === itemId && !row.counts)?.number,
    intoStock: (itemId: string) => of(received, itemId, 1),
    onPaper: (itemId: string) => Math.max(0, of(received, itemId, 0) - taken(itemId)),
  };
}

const accountTypes = (sqlite: Sqlite) => {
  const type = sqlite.prepare("SELECT type FROM accounts WHERE id = ?").pluck();
  return (accountId: string) => type.get(accountId) as string | undefined;
};

/** `goodsMicrosSql` for a line that is not stored yet; its price is compared as typed. */
const goodsOf = (line: { quantity: string; unitPrice: string } & LinePartInput) => {
  const part = line.partQuantity && line.partUnitPrice && Number(line.partUnitPrice) !== Number(line.unitPrice) ? parseQuantityToMicros(line.partQuantity) : 0;
  return part && part % 10_000 === 0 ? part : parseQuantityToMicros(line.quantity);
};

type PostedItemLine = { itemId: string | null; accountId: string };

/**
 * The account each item of a bill belongs on: its own (`ITEM_PURCHASE_ACCOUNT_SQL`),
 * unless the bill's receipts, or those of its order that no other bill has, say
 * otherwise. What a posted bill has as a cost stays one when it is edited
 * (`posted`); its corrected copy goes where the item belongs now. `billIds`: the bill, and the one it is a corrected copy of, whose
 * receipts it takes over; `postedLines`: as that was posted.
 */
export function billItemAccounts(sqlite: Sqlite, lines: readonly ({ itemId?: string | null; quantity: string; unitPrice: string } & LinePartInput)[], bill: { billIds: readonly string[]; receiptId?: string; orderId: string | null; postedLines: readonly PostedItemLine[]; posted?: boolean }): Map<string, string> {
  const items = sqlite.prepare(`SELECT id, track_stock AS trackStock, inventory_asset_account_id AS stock, cost_of_sales_account_id AS cost, ${ITEM_PURCHASE_ACCOUNT_SQL} AS own
      FROM inventory_items WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...new Set(lines.map((line) => line.itemId).filter(Boolean))])) as { id: string; trackStock: number; stock: string; cost: string; own: string }[];
  if (!items.length) return new Map();
  const received = sqlite.prepare(`SELECT grl.item_id AS itemId, MAX(${MOVED}) AS moved, SUM(grl.quantity_micros) AS micros FROM goods_receipts gr INNER JOIN goods_receipt_lines grl ON grl.goods_receipt_id = gr.id
      WHERE gr.document_status = 'posted' AND grl.item_id IS NOT NULL AND (gr.purchase_invoice_id IN (SELECT value FROM json_each(@bills)) OR gr.id = @receipt) GROUP BY 1`)
    .all({ bills: JSON.stringify(bill.billIds), receipt: bill.receiptId ?? "" }) as { itemId: string; moved: number; micros: number }[];
  const own = new Map(received.map((row) => [row.itemId, row]));
  const order = bill.orderId ? orderQuantities(sqlite, bill.orderId, { billIds: bill.billIds }) : null;
  const typeOf = accountTypes(sqlite);
  const wasCost = new Set(bill.postedLines.filter((line) => typeOf(line.accountId) === "expense").map((line) => line.itemId));
  return new Map(items.map((item) => {
    if (own.get(item.id)?.moved || (order && order.intoStock(item.id) > order.asGoods(item.id))) return [item.id, item.stock];
    // What came on paper only is a cost. While some of the bill is still to come, its lines stay on the inventory account and that part is taken off (`coverDifferences`).
    const onPaper = (own.get(item.id)?.micros ?? 0) + (order ? Math.max(0, order.onPaper(item.id) - order.asCost(item.id)) : 0);
    const billed = lines.reduce((sum, line) => sum + (line.itemId === item.id ? goodsOf(line) : 0), 0);
    if (item.trackStock && ((onPaper > 0 && onPaper >= billed) || (wasCost.has(item.id) && (bill.posted || onPaper > 0)))) return [item.id, item.cost];
    return [item.id, item.own];
  }));
}

/** The lines of a replaced bill for its corrected copy: an item on the wrong side by now goes where it belongs, any other keeps its account. */
export function onDueSide<Line extends PostedItemLine>(sqlite: Sqlite, lines: readonly Line[], due: ReadonlyMap<string, string>): Line[] {
  const typeOf = accountTypes(sqlite);
  return lines.map((line) => {
    const account = line.itemId ? due.get(line.itemId) : undefined;
    return !account || typeOf(line.accountId) === typeOf(account) ? line : { ...line, accountId: account };
  });
}

type ReceiptLine = { id: string; itemId: string | null; quantityMicros: number; lineIndex: number; purchaseInvoiceLineId: string | null };

/** The lines of a goods receipt that its bill, or a bill of its order, booked as a cost: they move no stock. What the posted receipt moved already stays. */
export function linesBilledAsCost(sqlite: Sqlite, lines: readonly ReceiptLine[], receipt: { id?: string; billId?: string; orderId?: string }): Set<string> {
  const asCost = new Set<string>();
  const moved = new Set(receipt.id ? sqlite.prepare("SELECT item_id FROM inventory_movements WHERE source_type = 'goods_receipt' AND source_id = ?").pluck().all(receipt.id) as string[] : []);
  const open = lines.filter((line) => line.itemId && !moved.has(line.itemId));
  if (!open.length) return asCost;
  const bill = receipt.billId ? sqlite.prepare(`SELECT pil.id, pil.item_id AS itemId, ${onInventorySql("pil")} AS stock FROM purchase_invoice_lines pil
      INNER JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id WHERE pi.id = ? AND pi.document_status = 'posted'`).all(receipt.billId) as { id: string; itemId: string | null; stock: number }[] : [];
  if (bill.length) {
    for (const line of open) {
      const same = bill.filter((row) => row.itemId === line.itemId);
      const named = same.filter((row) => row.id === line.purchaseInvoiceLineId);
      const on = named.length ? named : same;
      if (on.length && on.every((row) => !row.stock)) asCost.add(line.id);
    }
    return asCost;
  }
  if (!receipt.orderId) return asCost;
  const order = orderQuantities(sqlite, receipt.orderId, { receiptId: receipt.id });
  const left = new Map<string, number>();
  for (const line of open) {
    const itemId = line.itemId!;
    const cost = left.get(itemId) ?? Math.max(0, order.asCost(itemId) - order.onPaper(itemId));
    if (!cost) continue;
    if (line.quantityMicros > cost) {
      const item = sqlite.prepare("SELECT name, (SELECT u.code FROM units_of_measure u WHERE u.id = unit_id) AS unit FROM inventory_items WHERE id = ?").get(itemId) as { name: string; unit: string | null };
      throw new FieldInputError(`lines.${line.lineIndex}.quantity`, `Line ${line.lineIndex + 1}: ${formatQuantityMicros(cost)} ${item.unit ?? ""} of ${item.name} are a cost on purchase invoice ${order.costBill(itemId)}, so they don't go into stock. Put them on a line of their own.`);
    }
    asCost.add(line.id);
    left.set(itemId, cost - line.quantityMicros);
  }
  return asCost;
}

/** Why goods of a posted receipt that updates stock are in none, and what to do about it; for its page. */
export function notStockedNotice(sqlite: Sqlite, receiptId: string): string | null {
  const rows = sqlite.prepare(`SELECT DISTINCT i.name, pi.internal_number AS bill FROM goods_receipts gr
      INNER JOIN goods_receipt_lines grl ON grl.goods_receipt_id = gr.id AND NOT ${MOVED}
      INNER JOIN inventory_items i ON i.id = grl.item_id AND i.track_stock = 1
      INNER JOIN purchase_invoices pi ON pi.document_status = 'posted' AND CASE WHEN gr.purchase_invoice_id IS NULL THEN pi.purchase_order_id = gr.purchase_order_id ELSE pi.id = gr.purchase_invoice_id END
      INNER JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id AND pil.item_id = i.id AND NOT ${onInventorySql("pil")}
      WHERE gr.id = ? AND gr.document_status = 'posted' AND gr.updates_stock = 1 ORDER BY grl.position`).all(receiptId) as { name: string; bill: string }[];
  if (!rows.length) return null;
  const names = [...new Set(rows.map((row) => row.name))].join(", ");
  return `${names} didn't go into stock, because purchase invoice ${rows[0].bill} has it as a cost. To stock it, cancel this goods receipt, use ${REFUND_OR_CANCEL} on that invoice and receive the copy.`;
}

/** The items that a posted bill has on the inventory account: a receipt on it brings them into stock, tracked or not. */
export function goodsBilledForStock(sqlite: Sqlite, billId: string | null | undefined): string[] {
  return billId ? sqlite.prepare(`SELECT DISTINCT l.item_id FROM purchase_invoice_lines l INNER JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id
      WHERE pi.id = ? AND pi.document_status = 'posted' AND l.item_id IS NOT NULL AND ${onInventorySql("l")}`).pluck().all(billId) as string[] : [];
}
