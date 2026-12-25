import "server-only";

import type Database from "better-sqlite3";
import { notFullyCredited, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE, type OrderSide } from "@/modules/documents/engine/order-invoicing";

/**
 * What has been delivered on a sales order, or received on a purchase order,
 * and what is still to deliver or receive per item. One rule for both sides:
 *
 *  - A delivery note (goods receipt) belongs to the order it was made from,
 *    or else to the order of the invoice (bill) it was made from, if that
 *    invoice is not void. One with neither belongs to its invoice alone.
 *  - Only posted ones count. Their lines are pooled by item and given to the
 *    order's lines in turn (by position), each up to its quantity; what is
 *    left over is the surplus (over-delivered / over-received).
 *  - There are no quantity limits: more can be delivered or received than
 *    was ordered or invoiced (as in Manager).
 *
 * "To deliver" / "to receive" for an item: open orders' undelivered quantity
 * plus posted invoices (bills) without an order less their own deliveries
 * (receipts), each document taken at zero at least.
 */

type Sqlite = Database.Database;

export type FulfilmentSide = {
  order: OrderSide;
  documents: "delivery_notes" | "goods_receipts";
  documentLines: "delivery_note_lines" | "goods_receipt_lines";
  documentLineParent: "delivery_note_id" | "goods_receipt_id";
  documentNumber: "delivery_number" | "receipt_number";
  documentOrder: "sales_order_id" | "purchase_order_id";
  documentInvoice: "sales_invoice_id" | "purchase_invoice_id";
};

export const SALES_FULFILMENT: FulfilmentSide = {
  order: SALES_ORDER_SIDE,
  documents: "delivery_notes",
  documentLines: "delivery_note_lines",
  documentLineParent: "delivery_note_id",
  documentNumber: "delivery_number",
  documentOrder: "sales_order_id",
  documentInvoice: "sales_invoice_id",
};

export const PURCHASE_FULFILMENT: FulfilmentSide = {
  order: PURCHASE_ORDER_SIDE,
  documents: "goods_receipts",
  documentLines: "goods_receipt_lines",
  documentLineParent: "goods_receipt_id",
  documentNumber: "receipt_number",
  documentOrder: "purchase_order_id",
  documentInvoice: "purchase_invoice_id",
};

export type FulfilmentLine = { id: string; itemId: string | null; quantityMicros: number };

/**
 * Gives pooled quantities per item to lines in the order given: each stock
 * line takes up to its quantity. Returns what each line took and what is left
 * over in total (the surplus). Lines without an item take nothing.
 */
export function allocateFulfilment(lines: readonly FulfilmentLine[], pool: ReadonlyMap<string, number>) {
  const left = new Map(pool);
  const doneByLine = new Map<string, number>();
  for (const line of lines) {
    const available = line.itemId ? Math.max(0, left.get(line.itemId) ?? 0) : 0;
    const done = Math.min(Math.max(0, line.quantityMicros), available);
    doneByLine.set(line.id, done);
    if (line.itemId) left.set(line.itemId, available - done);
  }
  let surplusMicros = 0;
  for (const quantity of left.values()) surplusMicros += Math.max(0, quantity);
  return { doneByLine, surplusMicros };
}

/** Each posted delivery note (goods receipt) with the order it counts on, or null (`x.id`, `x.order_id`, `x.invoice_id`). */
function postedDocumentsOf(side: FulfilmentSide) {
  return `SELECT d.id, d.${side.documentInvoice} AS invoice_id, COALESCE(d.${side.documentOrder}, inv.${side.order.invoiceOrder}) AS order_id
    FROM ${side.documents} d
    LEFT JOIN ${side.order.invoices} inv ON inv.id = d.${side.documentInvoice} AND inv.document_status <> 'void'
    WHERE d.document_status = 'posted'`;
}

/** Orders that still expect goods: open, or closed (completed) because their invoices cover them. Not closed by hand. */
function openOrderWhere(side: FulfilmentSide) {
  const o = side.order;
  return `(o.${o.orderStatus} = '${o.open}' OR (o.${o.orderStatus} = '${o.done}' AND o.${o.doneByInvoicing} = 1))`;
}

type GroupedLine = FulfilmentLine & { parentId: string };

/** Pools (parent → item → quantity) and lines grouped by parent, allocated per parent. */
function allocateByParent(lines: readonly GroupedLine[], pools: readonly { parent_id: string; item_id: string; micros: number }[]) {
  const poolByParent = new Map<string, Map<string, number>>();
  for (const row of pools) {
    const pool = poolByParent.get(row.parent_id) ?? new Map<string, number>();
    pool.set(row.item_id, (pool.get(row.item_id) ?? 0) + row.micros);
    poolByParent.set(row.parent_id, pool);
  }
  const linesByParent = new Map<string, GroupedLine[]>();
  for (const line of lines) linesByParent.set(line.parentId, [...(linesByParent.get(line.parentId) ?? []), line]);
  const doneByLine = new Map<string, number>();
  const surplusByParent = new Map<string, number>();
  for (const parentId of new Set([...linesByParent.keys(), ...poolByParent.keys()])) {
    const result = allocateFulfilment(linesByParent.get(parentId) ?? [], poolByParent.get(parentId) ?? new Map());
    for (const [lineId, done] of result.doneByLine) doneByLine.set(lineId, done);
    surplusByParent.set(parentId, result.surplusMicros);
  }
  return { doneByLine, surplusByParent };
}

/**
 * Delivered (received) quantity of each line of the orders matching
 * `orderWhere` (on `o`), and each order's surplus. `itemId` narrows to one
 * item (allocation is per item, so the figures are the same).
 */
function fulfilOrders(sqlite: Sqlite, side: FulfilmentSide, orderWhere: string, params: readonly unknown[], itemId?: string) {
  const o = side.order;
  const itemFilter = itemId ? "AND l.item_id = ?" : "";
  const lines = (sqlite.prepare(`SELECT l.id, l.${o.orderLineOrder} AS parent_id, l.item_id, l.quantity_micros
      FROM ${o.orderLines} l INNER JOIN ${o.orders} o ON o.id = l.${o.orderLineOrder}
      WHERE ${orderWhere} ${itemFilter}
      ORDER BY l.${o.orderLineOrder}, l.position`).all(...params, ...(itemId ? [itemId] : [])) as { id: string; parent_id: string; item_id: string | null; quantity_micros: number }[])
    .map((row) => ({ id: row.id, parentId: row.parent_id, itemId: row.item_id, quantityMicros: row.quantity_micros }));
  const pools = sqlite.prepare(`SELECT x.order_id AS parent_id, dl.item_id, SUM(dl.quantity_micros) AS micros
      FROM (${postedDocumentsOf(side)}) x
      INNER JOIN ${side.documentLines} dl ON dl.${side.documentLineParent} = x.id AND dl.item_id IS NOT NULL
      WHERE x.order_id IN (SELECT o.id FROM ${o.orders} o WHERE ${orderWhere}) ${itemId ? "AND dl.item_id = ?" : ""}
      GROUP BY x.order_id, dl.item_id`).all(...params, ...(itemId ? [itemId] : [])) as { parent_id: string; item_id: string; micros: number }[];
  return { lines, ...allocateByParent(lines, pools) };
}

/**
 * One order's fulfilment: what each line has had, the surplus, and the
 * delivery notes (goods receipts) that count on it, drafts included (void
 * ones left out), oldest first.
 */
export function getOrderFulfilment(sqlite: Sqlite, side: FulfilmentSide, orderId: string) {
  const { doneByLine, surplusByParent } = fulfilOrders(sqlite, side, "o.id = ?", [orderId]);
  const documents = sqlite.prepare(`SELECT d.id, d.${side.documentNumber} AS number, d.date, d.document_status AS status
      FROM ${side.documents} d
      LEFT JOIN ${side.order.invoices} inv ON inv.id = d.${side.documentInvoice} AND inv.document_status <> 'void'
      WHERE d.document_status <> 'void' AND COALESCE(d.${side.documentOrder}, inv.${side.order.invoiceOrder}) = ?
      ORDER BY d.date, d.created_at`).all(orderId) as { id: string; number: string; date: string; status: string }[];
  return { doneByLine, surplusMicros: surplusByParent.get(orderId) ?? 0, documents };
}

/**
 * What a delivery note (goods receipt) made from an invoice (bill) offers of
 * its lines (`left`: their quantity less their own deliveries): never more of
 * an item than the invoice's order still has to come, because goods delivered
 * against the order itself are not on the invoice. An invoice without an
 * order, and items the order does not have, keep their quantity.
 */
export function capToOrder<Line extends { itemId: string | null; left: number }>(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, lines: readonly Line[]): Line[] {
  const o = side.order;
  const orderId = (sqlite.prepare(`SELECT ${o.invoiceOrder} AS id FROM ${o.invoices} WHERE id = ?`).get(invoiceId) as { id: string | null } | undefined)?.id;
  if (!orderId) return [...lines];
  const order = fulfilOrders(sqlite, side, "o.id = ?", [orderId]);
  const open = new Map<string, number>();
  for (const line of order.lines) if (line.itemId) open.set(line.itemId, (open.get(line.itemId) ?? 0) + Math.max(0, line.quantityMicros - (order.doneByLine.get(line.id) ?? 0)));
  return lines.map((line) => {
    const available = line.itemId ? open.get(line.itemId) : undefined;
    if (!line.itemId || available === undefined) return line;
    const left = Math.min(line.left, available);
    open.set(line.itemId, available - left);
    return { ...line, left };
  });
}

/**
 * Delivered (received) quantity of every line of an item's orders (not
 * replaced by a revision), for the item page. Keyed by order line id.
 */
export function itemOrderLinesFulfilment(sqlite: Sqlite, side: FulfilmentSide, itemId: string) {
  return fulfilOrders(sqlite, side, `o.${side.order.orderStatus} <> 'superseded'`, [], itemId).doneByLine;
}

/** A line still expecting goods: an open order's line, or a line of a posted invoice (bill) without an order. */
export type OutstandingLine = {
  lineId: string;
  /** The order's or the invoice's (bill's) id. */
  documentId: string;
  source: "order" | "invoice";
  itemId: string;
  quantityMicros: number;
  doneMicros: number;
  leftMicros: number;
};

/**
 * Every line with something still to deliver (receive): open orders' lines
 * less what they have had, plus posted invoices (bills) without an order,
 * not credited (debited) in full, less their own deliveries (receipts).
 * Each line is taken at zero at least (a surplus on one does not reduce
 * another); lines with nothing left are not returned. Orders first, then
 * invoices, each in document and line order. `itemId` narrows to one item.
 */
export function outstandingLines(sqlite: Sqlite, side: FulfilmentSide, itemId?: string): OutstandingLine[] {
  const result: OutstandingLine[] = [];
  const add = (source: OutstandingLine["source"], lines: readonly GroupedLine[], doneByLine: ReadonlyMap<string, number>) => {
    for (const line of lines) {
      if (!line.itemId) continue;
      const doneMicros = doneByLine.get(line.id) ?? 0;
      const leftMicros = Math.max(0, line.quantityMicros - doneMicros);
      if (leftMicros > 0) result.push({ lineId: line.id, documentId: line.parentId, source, itemId: line.itemId, quantityMicros: line.quantityMicros, doneMicros, leftMicros });
    }
  };
  const orders = fulfilOrders(sqlite, side, openOrderWhere(side), [], itemId);
  add("order", orders.lines, orders.doneByLine);

  const o = side.order;
  // Not credited (debited) in full: a cancelled invoice expects no delivery.
  const invoiceWhere = `si.document_status = 'posted' AND si.${o.invoiceOrder} IS NULL AND ${notFullyCredited(o)}`;
  const itemParams = itemId ? [itemId] : [];
  const invoiceLines = (sqlite.prepare(`SELECT il.id, il.${o.invoiceLineInvoice} AS parent_id, il.item_id, il.quantity_micros
      FROM ${o.invoiceLines} il INNER JOIN ${o.invoices} si ON si.id = il.${o.invoiceLineInvoice}
      WHERE ${invoiceWhere} AND il.item_id IS NOT NULL ${itemId ? "AND il.item_id = ?" : ""}
      ORDER BY il.${o.invoiceLineInvoice}, il.position`).all(...itemParams) as { id: string; parent_id: string; item_id: string; quantity_micros: number }[])
    .map((row) => ({ id: row.id, parentId: row.parent_id, itemId: row.item_id, quantityMicros: row.quantity_micros }));
  // An invoice without an order: every delivery linked to it (one linked to an order too counts on both).
  const invoicePools = sqlite.prepare(`SELECT x.invoice_id AS parent_id, dl.item_id, SUM(dl.quantity_micros) AS micros
      FROM (${postedDocumentsOf(side)}) x
      INNER JOIN ${side.documentLines} dl ON dl.${side.documentLineParent} = x.id AND dl.item_id IS NOT NULL
      WHERE x.invoice_id IN (SELECT si.id FROM ${o.invoices} si WHERE ${invoiceWhere}) ${itemId ? "AND dl.item_id = ?" : ""}
      GROUP BY x.invoice_id, dl.item_id`).all(...itemParams) as { parent_id: string; item_id: string; micros: number }[];
  add("invoice", invoiceLines, allocateByParent(invoiceLines, invoicePools).doneByLine);
  return result;
}

/**
 * Quantity still to deliver (receive) per item: the sum of `outstandingLines`,
 * so the item figures and the Items to deliver / receive reports agree.
 */
export function outstandingByItem(sqlite: Sqlite, side: FulfilmentSide, itemId?: string) {
  const outstanding = new Map<string, number>();
  for (const line of outstandingLines(sqlite, side, itemId)) outstanding.set(line.itemId, (outstanding.get(line.itemId) ?? 0) + line.leftMicros);
  return outstanding;
}
