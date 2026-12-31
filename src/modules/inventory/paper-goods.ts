import type Database from "better-sqlite3";
import { goodsMicrosSql, namesAllPiecesSql } from "@/modules/documents/line-part";
import { agreedLines, agreementsOf, invoicesOfAgreements } from "@/modules/documents/engine/invoice-agreement";
import { PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { shareMinor } from "@/modules/documents/engine/order-invoicing-math";
import { proportionalValueMinor, receivedValueMinor } from "./inventory-valuation";
import { postedBillLines } from "./bill-costs";
import { onInventorySql } from "./billed-goods";
import type { BookedStockDifference, StockDifference } from "@/modules/accounting/services/purchase-invoice-posting-service";

type Sqlite = Database.Database;
/** One piece at any price is how a part of an order is billed that is no whole number of pieces. */
const ONE = 10_000;
type PricedLine = { itemId: string; micros: number; minor: number };
/** `valueMinor`: null when it came on paper only. */
type Arrival = { billId: string | null; itemId: string; micros: number; unitCostMinor: number; valueMinor: number | null };

/** The bills whose goods are counted together: those of one order, or the parts that were billed of one quote or pro forma (`agreement`). */
export type Flow = { orderId: string | null; agreement: string | null; billIds: string[] };

const flowOfOrder = (sqlite: Sqlite, orderId: string): Flow =>
  ({ orderId, agreement: null, billIds: sqlite.prepare("SELECT id FROM purchase_invoices WHERE purchase_order_id = ?").pluck().all(orderId) as string[] });

/** The bills made from the same quote or pro forma as this one, itself too; none without. */
export function billsOfAgreement(sqlite: Sqlite, billId: string): { agreement: string | undefined; billIds: string[] } {
  const agreement = agreementsOf(sqlite, PURCHASE_FULFILMENT, [billId]).get(billId);
  return { agreement, billIds: agreement ? [...invoicesOfAgreements(sqlite, PURCHASE_FULFILMENT, [agreement]).keys()] : [] };
}

/** A bill's flow; `onOrder`: the order, when its receipt knows it and the bill doesn't. */
export function flowOf(sqlite: Sqlite, billId: string, onOrder: string | null = null): Flow {
  const orderId = onOrder ?? (sqlite.prepare("SELECT purchase_order_id FROM purchase_invoices WHERE id = ?").pluck().get(billId) as string | null | undefined);
  if (orderId) {
    const flow = flowOfOrder(sqlite, orderId);
    return flow.billIds.includes(billId) ? flow : { ...flow, billIds: [...flow.billIds, billId] };
  }
  const { agreement, billIds } = billsOfAgreement(sqlite, billId);
  const inParts = billIds.length && sqlite.prepare(`SELECT 1 FROM purchase_invoice_lines l INNER JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id WHERE pi.id IN (SELECT value FROM json_each(?)) AND pi.document_status = 'posted' AND ${IN_PART} LIMIT 1`).get(JSON.stringify(billIds));
  return inParts ? { orderId: null, agreement: agreement!, billIds } : { orderId: null, agreement: null, billIds: [billId] };
}

/** The items of a bill whose price is less than the goods cost, though it doesn't say so: an advance came off it, on bills from before parts were stored. */
export const itemsBilledAhead = (sqlite: Sqlite, flow: Flow) => new Set([...itemsBilledByAmount(sqlite, flow)].flatMap(([itemId, { said }]) => (said ? [] : [itemId])));

/** SQL: whether a bill's line `l` asks for a part of what its goods cost. */
const IN_PART = `(${namesAllPiecesSql("l")} OR l.already_invoiced_minor > 0)`;

/** What came for a bill's goods on the inventory account without taking its price: on paper only, and into stock on a receipt of its order that is not on the bill (`otherMicros`, worth `otherMinor`). */
type Cover = { /** Billed by amount: quantities don't add up to the fils. */ byAmount: boolean; paperMicros: number; otherMicros: number; otherMinor: number };
type Covers = Map<string, Map<string, Cover>>;

/**
 * What came for the goods that a bill, and the others of its order, have on the
 * inventory account. First come, first billed: a bill has what its own receipts
 * brought, and the order's older bills have what came on the order first. What
 * a bill booked as a cost is on paper before anything else. Where an order was
 * billed by amount (an advance, then the rest) quantities say nothing: each
 * bill then has the share of the order that came on paper.
 */
function coversOf(sqlite: Sqlite, flow: Flow): Covers {
  const { orderId, agreement } = flow;
  const together = Boolean(orderId ?? agreement);
  const rows = sqlite.prepare(`SELECT pi.id AS billId, l.item_id AS itemId, ${onInventorySql("l")} AS stock, SUM(${goodsMicrosSql("l")}) AS micros
      FROM purchase_invoices pi INNER JOIN purchase_invoice_lines l ON l.purchase_invoice_id = pi.id
      WHERE pi.id IN (SELECT value FROM json_each(?)) AND pi.document_status = 'posted' AND l.item_id IS NOT NULL
      GROUP BY pi.id, l.item_id, 3 ORDER BY COALESCE(pi.posted_at, pi.created_at), pi.rowid`).all(JSON.stringify(flow.billIds)) as { billId: string; itemId: string; stock: number; micros: number }[];
  const covers: Covers = new Map();
  if (!rows.some((row) => row.stock)) return covers;
  const live = "SELECT 1 FROM purchase_invoices live WHERE live.id = gr.purchase_invoice_id AND live.document_status <> 'void'";
  const arrivals = sqlite.prepare(`SELECT CASE WHEN EXISTS (${live}) THEN gr.purchase_invoice_id END AS billId, l.item_id AS itemId, l.quantity_micros AS micros, l.unit_cost_minor AS unitCostMinor, m.value_delta_minor AS valueMinor
      FROM goods_receipts gr INNER JOIN goods_receipt_lines l ON l.goods_receipt_id = gr.id
      LEFT JOIN inventory_movements m ON m.source_type = 'goods_receipt' AND m.source_id = gr.id AND m.source_line_id = l.id
      WHERE gr.document_status = 'posted' AND l.item_id IS NOT NULL AND l.quantity_micros > 0
        AND (gr.purchase_invoice_id IN (SELECT value FROM json_each(@bills)) OR ((gr.purchase_order_id = @order OR (gr.purchase_order_id IS NULL AND gr.purchase_quote_id IN (SELECT q.id FROM purchase_quotes q WHERE COALESCE(q.root_quote_id, q.id) = @agreement))) AND NOT EXISTS (${live})))
      ORDER BY gr.date, gr.created_at, gr.rowid, l.position`).all({ order: orderId, agreement, bills: JSON.stringify([...new Set(rows.map((row) => row.billId))]) }) as Arrival[];
  if (!arrivals.length) return covers;
  const byAmount = itemsBilledByAmount(sqlite, flow);
  for (const [itemId, billed] of Map.groupBy(rows, (row) => row.itemId)) {
    const left = arrivals.filter((arrival) => arrival.itemId === itemId).map((arrival) => ({ ...arrival }));
    const goods = billed.filter((row) => row.stock).map((row) => ({ billId: row.billId, micros: row.micros, cover: { byAmount: byAmount.has(itemId), paperMicros: 0, otherMicros: 0, otherMinor: 0 } }));
    const ordered = byAmount.get(itemId)?.agreedMicros;
    if (ordered) {
      const sum = (list: readonly Arrival[]) => list.reduce((total, arrival) => total + arrival.micros, 0);
      for (const row of goods) row.cover.paperMicros = shareMinor(row.micros, sum(left.filter((arrival) => arrival.valueMinor === null)), Math.max(ordered, sum(left)));
    } else {
      /** Takes from what came, in its order. */
      const take = (need: { micros: number }, from: (arrival: Arrival) => boolean, taken: (arrival: Arrival, micros: number) => void) => {
        for (const arrival of left) {
          const micros = from(arrival) ? Math.min(need.micros, arrival.micros) : 0;
          if (!micros) continue;
          taken(arrival, micros);
          arrival.micros -= micros;
          need.micros -= micros;
        }
      };
      const onPaper = (arrival: Arrival) => arrival.valueMinor === null;
      const costs = billed.filter((row) => !row.stock);
      for (const row of costs) take(row, (arrival) => arrival.billId === row.billId && onPaper(arrival), () => {});
      if (together) for (const row of costs) take(row, onPaper, () => {});
      for (const row of goods) {
        take(row, (arrival) => arrival.billId === row.billId, (arrival, micros) => {
          if (onPaper(arrival)) row.cover.paperMicros += micros;
          // What is more than its bill has keeps the receipt's own cost.
          else arrival.valueMinor = micros < arrival.micros ? receivedValueMinor(arrival.micros - micros, arrival.unitCostMinor) : 0;
        });
      }
      if (together) for (const row of goods) {
        take(row, () => true, (arrival, micros) => {
          if (arrival.valueMinor === null) { row.cover.paperMicros += micros; return; }
          const valueMinor = proportionalValueMinor(arrival.valueMinor, micros, arrival.micros);
          row.cover.otherMicros += micros;
          row.cover.otherMinor += valueMinor;
          arrival.valueMinor -= valueMinor;
        });
      }
    }
    for (const { billId: id, cover } of goods) if (cover.paperMicros || cover.otherMicros) covers.set(id, (covers.get(id) ?? new Map<string, Cover>()).set(itemId, cover));
  }
  return covers;
}

const coversOfBill = (sqlite: Sqlite, billId: string) =>
  coversOf(sqlite, flowOf(sqlite, billId)).get(billId) ?? new Map<string, Cover>();

/** How many of a bill's goods on the inventory account came on paper only (a goods receipt that doesn't update stock), by item. */
export function paperOnBill(sqlite: Sqlite, billId: string): (itemId: string) => number {
  const covers = coversOfBill(sqlite, billId);
  return (itemId) => covers.get(itemId)?.paperMicros ?? 0;
}

/** The same for all bills of an order but `exceptBillIds`: goods on paper that a bill has already. */
export function paperBilledOnOrder(sqlite: Sqlite, orderId: string, exceptBillIds: readonly string[] = []): (itemId: string) => number {
  const covers = [...coversOf(sqlite, flowOfOrder(sqlite, orderId))].filter(([billId]) => !exceptBillIds.includes(billId));
  return (itemId) => covers.reduce((sum, [, items]) => sum + (items.get(itemId)?.paperMicros ?? 0), 0);
}

/**
 * The items of a flow that are billed by amount, with the quantity agreed: a
 * bill says it is a part (`line-part.ts`), or, on bills from before that was
 * stored, has one piece at another price than the order, or more than was ordered.
 */
export function itemsBilledByAmount(sqlite: Sqlite, { orderId, agreement, billIds }: Flow): Map<string, { agreedMicros: number; /** The bills say it themselves, so what the goods cost in all is known (`goodsWorth`). */ said: boolean }> {
  if (!orderId && !agreement) return new Map();
  const price = "l.net_amount_minor + l.document_discount_net_minor";
  const ordered = orderId
    ? sqlite.prepare(`SELECT l.item_id AS itemId, l.quantity_micros AS micros, ${price} AS minor FROM purchase_order_lines l WHERE l.purchase_order_id = ? AND l.item_id IS NOT NULL AND l.quantity_micros > 0`).all(orderId) as PricedLine[]
    : agreedLines(sqlite, PURCHASE_FULFILMENT, [agreement!]).flatMap((line) => (line.itemId && line.quantityMicros > 0 ? [{ itemId: line.itemId, micros: line.quantityMicros, minor: line.netMinor }] : []));
  const billed = sqlite.prepare(`SELECT l.item_id AS itemId, l.quantity_micros AS micros, ${price} AS minor, ${IN_PART} AS inPart FROM purchase_invoice_lines l INNER JOIN purchase_invoices pi ON pi.id = l.purchase_invoice_id
      WHERE pi.id IN (SELECT value FROM json_each(?)) AND pi.document_status = 'posted' AND l.item_id IS NOT NULL AND l.quantity_micros > 0`).all(JSON.stringify(billIds)) as (PricedLine & { inPart: number })[];
  const quantity = (lines: readonly PricedLine[]) => lines.reduce((sum, line) => sum + line.micros, 0);
  return new Map([...Map.groupBy(ordered, (line) => line.itemId)].flatMap(([itemId, lines]): [string, { agreedMicros: number; said: boolean }][] => {
    const own = billed.filter((line) => line.itemId === itemId);
    if (own.some((line) => line.inPart)) return [[itemId, { agreedMicros: quantity(lines), said: true }]];
    const others = own.filter((line) => !lines.some((source) => {
      const [a, b] = [BigInt(line.minor) * BigInt(source.micros), BigInt(source.minor) * BigInt(line.micros)];
      return (a > b ? a - b : b - a) * 100n <= b;
    }));
    return orderId && (others.some((line) => line.micros === ONE && quantity(lines) > ONE) || (others.length && quantity(own) > quantity(lines))) ? [[itemId, { agreedMicros: quantity(lines), said: false }]] : [];
  }));
}

/**
 * What a bill's goods cost that the inventory account can't keep, because no
 * stock took it: those that came on paper only, and the difference for those
 * that came on a receipt of the order that isn't on the bill, at another price.
 * `booked`: the bill's differences for its own receipts, so that a bill that
 * came in full adds up to the fils.
 */
export function coverDifferences(sqlite: Sqlite, billId: string, booked: readonly BookedStockDifference[]): StockDifference[] {
  const covers = coversOfBill(sqlite, billId);
  if (!covers.size) return [];
  const lines = postedBillLines(sqlite, billId);
  const inStock = sqlite.prepare(`SELECT m.item_id AS itemId, SUM(m.quantity_delta_micros) AS micros, SUM(m.value_delta_minor) AS valueMinor FROM goods_receipts gr
      INNER JOIN inventory_movements m ON m.source_type = 'goods_receipt' AND m.source_id = gr.id
      WHERE gr.purchase_invoice_id = ? AND gr.document_status = 'posted' GROUP BY m.item_id`).all(billId) as { itemId: string; micros: number; valueMinor: number }[];
  return [...covers].flatMap(([itemId, { byAmount, paperMicros, otherMicros, otherMinor }]): StockDifference[] => {
    const own = lines.filter((line) => line.itemId === itemId);
    const quantityMicros = own.reduce((sum, line) => sum + line.quantityMicros, 0);
    const valueMinor = own.reduce((sum, line) => sum + line.valueMinor, 0);
    const stock = inStock.find((row) => row.itemId === itemId);
    const paperMinor = !paperMicros ? 0 : !byAmount && stock && stock.micros + paperMicros === quantityMicros
      ? valueMinor - stock.valueMinor - booked.reduce((sum, entry) => sum + (entry.itemId === itemId ? entry.amountMinor : 0), 0)
      : valueMinor - proportionalValueMinor(valueMinor, quantityMicros - paperMicros, quantityMicros);
    const priceMinor = otherMicros ? proportionalValueMinor(valueMinor, otherMicros, quantityMicros) - otherMinor : 0;
    // A receipt has its price to the fils for each piece: that is no other price.
    const rounding = 1 + otherMicros / 20_000;
    return [{ itemId, amountMinor: paperMinor, reason: "paper" }, { itemId, amountMinor: Math.abs(priceMinor) > rounding ? priceMinor : 0, reason: "price" }];
  });
}
