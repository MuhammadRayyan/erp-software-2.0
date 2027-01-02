import "server-only";
import { goodsMicrosSql } from "@/modules/documents/line-part";

import type Database from "better-sqlite3";
import { bookedStockDifferences, isPriceDifference } from "@/modules/accounting/services/purchase-invoice-posting-service";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { postedBillLines } from "@/modules/inventory/bill-costs";
import { paperOnBill } from "@/modules/inventory/paper-goods";
import { proportionalValueMinor } from "@/modules/inventory/inventory-valuation";

/**
 * What the posted debit notes of a bill say about its goods. A note's line of
 * an item stands on the account of stock adjustments, where the adjustment that
 * takes the goods out meets it. That only holds for goods that are in stock:
 *
 *  - goods of the bill that never came into stock (`neverMicros`) have no
 *    adjustment to wait for: they come off the item's inventory account, at
 *    what the bill put there (`neverMinor`). What notes debit is first taken
 *    from what never came; the rest came, and is to go back.
 *  - goods debited below the bill's price (`lowered`) are as a rule goods that
 *    stay and became cheaper: that comes off the cost of sales. Missing goods
 *    are still missing goods when the supplier credits at least half.
 *
 * Nothing of this is stored: it follows from the bill, its receipts and its
 * notes, and `settleDebitedGoods` posts a note again when they change.
 */
export type DebitedGoods = {
  noteId: string; lineId: string; itemId: string; quantityMicros: number;
  neverMicros: number; neverMinor: number; lowered: boolean;
  /** Came into stock on the bill's receipts, or those of its order. */ receivedMicros: number;
  inventoryAccountId: string; costAccountId: string;
};

type Amounts = { quantityMicros: number; netMinor: number; discountType: string | null; discountValue: string | null };
type NoteLine = Amounts & { billId: string; noteId: string; postedAt: string | null; lineId: string; itemId: string; inventoryAccountId: string; costAccountId: string };
type Received = { itemId: string; kind: "bill" | "order" | "loose"; quantityMicros: number; valueMinor: number; createdAt: string };

/** One piece, as the note's form starts with when only an amount is left of a line. */
const ONE = 10_000;
const sum = (values: readonly number[]) => values.reduce((total, value) => total + value, 0);

/**
 * The bills of one order share the receipts that are on the order only, so
 * their notes are gone through together, in the order they were posted: a later
 * one doesn't change what an earlier one was for.
 */
export function debitedGoodsOfBill(sqlite: Database.Database, billId: string): DebitedGoods[] {
  const lines = sqlite.prepare(`SELECT n.purchase_invoice_id AS billId, n.id AS noteId, n.posted_at AS postedAt, l.id AS lineId, l.item_id AS itemId, l.quantity_micros AS quantityMicros, l.net_amount_minor + l.document_discount_net_minor AS netMinor,
      l.discount_type AS discountType, l.discount_value AS discountValue, i.inventory_asset_account_id AS inventoryAccountId, i.cost_of_sales_account_id AS costAccountId
    FROM purchase_invoices pi INNER JOIN debit_notes n ON n.purchase_invoice_id = pi.id INNER JOIN debit_note_lines l ON l.debit_note_id = n.id INNER JOIN inventory_items i ON i.id = l.item_id
    WHERE (pi.id = @bill OR pi.purchase_order_id = (SELECT purchase_order_id FROM purchase_invoices WHERE id = @bill)) AND pi.document_status = 'posted'
      AND n.document_status = 'posted' AND l.quantity_micros > 0 AND l.expense_account_id = (SELECT inventory_adjustment_account_id FROM business_accounting_settings WHERE id = 'default')
    ORDER BY COALESCE(n.posted_at, '9999'), n.created_at, n.rowid, l.position`).all({ bill: billId }) as NoteLine[];
  if (!lines.some((line) => line.billId === billId)) return [];
  const bills = new Map([...new Set(lines.map((line) => line.billId))].map((id) => [id, billGoods(sqlite, id)]));
  const ofOrder = goodsOfOrder(sqlite, billId);
  const never = new Map<string, number>();
  const debited = new Map<string, number>();
  const neverOf = (bill: string, itemId: string) => never.get(`${bill} ${itemId}`) ?? 0;
  const goods = lines.flatMap((line): (DebitedGoods & { billId: string })[] => {
    const { itemId } = line;
    const bill = bills.get(line.billId)!;
    const cost = bill.costs.filter((row) => row.itemId === itemId);
    if (!cost.length) return [];
    const billMicros = sum(cost.map((row) => row.quantityMicros));
    const billMinor = sum(cost.map((row) => row.valueMinor));
    const sources = bill.lines.filter((row) => row.itemId === itemId);
    const cheapest = sources.reduce((lowest, row) => (bill.isBelow(row, lowest, 100n) ? row : lowest));
    const received = bill.receipts.filter((row) => row.itemId === itemId);
    const own = received.filter((row) => row.kind === "bill");
    const ownMicros = sum(own.map((row) => row.quantityMicros));
    // The order's other bills have a share in its receipts, as far as the order has more than this bill.
    const waitingMicros = Math.min(
      sum(ofOrder.billed.filter((row) => row.itemId === itemId && row.billId !== line.billId).map((row) => Math.max(0, row.billedMicros - row.receivedMicros - neverOf(row.billId, itemId)))),
      Math.max(0, (ofOrder.ordered.get(itemId) ?? 0) - billMicros),
    );
    const onOrder = received.filter((row) => row.kind === "order");
    // A receipt that nobody put on a bill or an order may be this one's, if it has no other and it was there when the note was posted.
    const loose = own.length || onOrder.length ? [] : received.filter((row) => row.kind === "loose" && (!line.postedAt || row.createdAt <= line.postedAt));
    const elsewhereMicros = Math.max(0, sum(onOrder.map((row) => row.quantityMicros)) - waitingMicros) + sum(loose.map((row) => row.quantityMicros));
    const otherMicros = Math.min(elsewhereMicros, Math.max(0, billMicros - ownMicros));
    const missingMicros = Math.max(0, billMicros - ownMicros - otherMicros);
    const ownMinor = sum(own.map((row) => row.valueMinor)) + sum(bill.booked.filter((entry) => entry.itemId === itemId).map((entry) => entry.amountMinor));
    // Of those, what came on paper only is a cost on the bill already.
    const toComeMicros = Math.max(0, missingMicros - (bill.paper(itemId)));
    const missingMinor = Math.max(0, billMinor - ownMinor - proportionalValueMinor(billMinor, otherMicros, billMicros));

    // One piece at far more than the bill's price is the amount an earlier note left of the line (`asAmount` in note-rest.ts): it is for all goods that are left.
    const key = `${line.billId} ${itemId}`;
    const isAmount = line.quantityMicros === ONE && sources.every((row) => bill.isBelow(row, line, 67n));
    const quantityMicros = isAmount ? Math.max(ONE, billMicros - (debited.get(key) ?? 0)) : line.quantityMicros;
    const takenMicros = neverOf(line.billId, itemId);
    const openMicros = Math.max(0, missingMicros - takenMicros);
    const below = bill.isBelow(line, cheapest, 99n);
    const neverMicros = !below ? Math.min(quantityMicros, openMicros) : quantityMicros <= openMicros && !bill.isBelow(line, cheapest, 50n) ? quantityMicros : 0;
    const upTo = (micros: number) => (micros && toComeMicros ? proportionalValueMinor(missingMinor, Math.min(micros, toComeMicros), toComeMicros) : 0);
    const neverMinor = neverMicros ? upTo(takenMicros + neverMicros) - upTo(takenMicros) : 0;
    never.set(key, takenMicros + neverMicros);
    if (!below || neverMicros) debited.set(key, (debited.get(key) ?? 0) + quantityMicros);
    return [{ billId: line.billId, noteId: line.noteId, lineId: line.lineId, itemId, quantityMicros, neverMicros, neverMinor, lowered: below && !neverMicros, receivedMicros: ownMicros + otherMicros, inventoryAccountId: line.inventoryAccountId, costAccountId: line.costAccountId }];
  });
  return goods.filter((line) => line.billId === billId);
}

/** A bill's lines of items, what they put on the inventory account and what came into stock for them. */
function billGoods(sqlite: Database.Database, billId: string) {
  const minorUnit = sqlite.prepare("SELECT c.minor_unit FROM purchase_invoices pi INNER JOIN currencies c ON c.code = pi.currency_code WHERE pi.id = ?").pluck().get(billId) as number;
  const lines = sqlite.prepare(`SELECT l.item_id AS itemId, ${goodsMicrosSql("l")} AS quantityMicros, l.net_amount_minor + l.document_discount_net_minor AS netMinor, l.discount_type AS discountType, l.discount_value AS discountValue
    FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = ? AND l.item_id IS NOT NULL AND l.quantity_micros > 0`).all(billId) as (Amounts & { itemId: string })[];
  const fixed = (line: Amounts) => (line.discountType === "fixed" ? parseCurrencyAmountToMinor(line.discountValue || "0", minorUnit) : 0);
  const lower = (line: Amounts, source: Amounts, percent: bigint, worth: (line: Amounts) => number) =>
    BigInt(worth(line)) * BigInt(source.quantityMicros) * 100n < BigInt(worth(source)) * BigInt(line.quantityMicros) * percent;
  return {
    lines,
    costs: postedBillLines(sqlite, billId),
    booked: bookedStockDifferences(sqlite, billId).filter((entry) => !isPriceDifference(entry)),
    receipts: goodsReceivedOf(sqlite, billId),
    paper: paperOnBill(sqlite, billId),
    /** A price below `percent` of the other, before and after a discount of a fixed amount: that stays as it is on a note for some of the goods, or is typed off the price. */
    isBelow: (line: Amounts, source: Amounts, percent: bigint) => lower(line, source, percent, (row) => row.netMinor) && lower(line, source, percent, (row) => row.netMinor + fixed(row)),
  };
}

/** Goods that came into stock: on the bill's own receipts, on those of its order that are on no bill, and on the supplier's that are on neither. */
function goodsReceivedOf(sqlite: Database.Database, billId: string): Received[] {
  return sqlite.prepare(`SELECT m.item_id AS itemId, CASE WHEN gr.purchase_invoice_id = pi.id THEN 'bill' WHEN gr.purchase_order_id IS NOT NULL THEN 'order' ELSE 'loose' END AS kind,
      SUM(m.quantity_delta_micros) AS quantityMicros, SUM(m.value_delta_minor) AS valueMinor, gr.created_at AS createdAt
    FROM purchase_invoices pi INNER JOIN goods_receipts gr ON gr.supplier_id = pi.supplier_id AND gr.document_status = 'posted'
      AND (gr.purchase_invoice_id = pi.id OR ((gr.purchase_order_id IS NULL OR gr.purchase_order_id = pi.purchase_order_id)
        AND NOT EXISTS (SELECT 1 FROM purchase_invoices live WHERE live.id = gr.purchase_invoice_id AND live.document_status <> 'void')))
    INNER JOIN inventory_movements m ON m.source_type = 'goods_receipt' AND m.source_id = gr.id
    WHERE pi.id = @bill AND m.item_id IN (SELECT item_id FROM purchase_invoice_lines WHERE purchase_invoice_id = @bill)
    GROUP BY gr.id, m.item_id`).all({ bill: billId }) as Received[];
}

/** What the bill's order has of each item, and what its posted bills have, with what came on their own receipts. */
function goodsOfOrder(sqlite: Database.Database, billId: string) {
  const orderId = sqlite.prepare("SELECT purchase_order_id FROM purchase_invoices WHERE id = ?").pluck().get(billId) as string | null;
  if (!orderId) return { ordered: new Map<string, number>(), billed: [] };
  const ordered = sqlite.prepare("SELECT item_id AS itemId, SUM(quantity_micros) AS micros FROM purchase_order_lines WHERE purchase_order_id = ? AND item_id IS NOT NULL GROUP BY item_id").all(orderId) as { itemId: string; micros: number }[];
  const billed = sqlite.prepare(`SELECT pi.id AS billId, l.item_id AS itemId, SUM(${goodsMicrosSql("l")}) AS billedMicros,
      (SELECT COALESCE(SUM(gl.quantity_micros), 0) FROM goods_receipts gr INNER JOIN goods_receipt_lines gl ON gl.goods_receipt_id = gr.id WHERE gr.purchase_invoice_id = pi.id AND gr.document_status = 'posted' AND gl.item_id = l.item_id) AS receivedMicros
    FROM purchase_invoices pi INNER JOIN purchase_invoice_lines l ON l.purchase_invoice_id = pi.id
    WHERE pi.purchase_order_id = ? AND pi.document_status = 'posted' AND l.item_id IS NOT NULL GROUP BY pi.id, l.item_id`).all(orderId) as { billId: string; itemId: string; billedMicros: number; receivedMicros: number }[];
  return { ordered: new Map(ordered.map((row) => [row.itemId, row.micros])), billed };
}
