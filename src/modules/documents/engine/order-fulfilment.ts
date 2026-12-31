import "server-only";
import { deliveryNameSql } from "@/modules/documents/record-names";
import { goodsMicrosSql, goodsTogether, namesAllPiecesSql } from "@/modules/documents/line-part";

import type Database from "better-sqlite3";
import { quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { lineMatchKey } from "@/modules/documents/engine/order-invoicing-math";
import { agreedLines, agreementsOf, invoicesOfAgreements } from "@/modules/documents/engine/invoice-agreement";
import { notFullyCredited, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE, type OrderSide } from "@/modules/documents/engine/order-invoicing";

/**
 * What has been delivered on a sales order, or received on a purchase order,
 * and what is still to deliver or receive per item. One rule for both sides:
 *
 *  - A delivery note (goods receipt) belongs to the order it was made from,
 *    or else to the order of the invoice (bill) it was made from, if that
 *    invoice is not void. One with neither belongs to its invoice alone.
 *  - Only posted ones count. Their lines are pooled by item and given to the
 *    order's lines, each up to its quantity: first to the line a goods
 *    receipt's line names, then in turn (by position); what is left over is
 *    the surplus (over-delivered / over-received), shown on the item's last line.
 *  - Lines typed as text count the same way by their description (as invoices
 *    do) on the order's own page and on its next delivery note. A typed line
 *    whose text is on no order line is extra work or was renamed: it counts
 *    nowhere. Stock figures and the Items to deliver / receive reports are
 *    about items only.
 *  - There are no quantity limits: more can be delivered or received than
 *    was ordered or invoiced (as in Manager).
 *
 * "To deliver" / "to receive" for an item: open orders' undelivered quantity
 * plus posted invoices (bills) without an order less their own deliveries
 * (receipts), each document taken at zero at least. A service never waits:
 * on a delivery note it counts like typed text, and it is in no "to deliver".
 * Nor does what a bill booked as a cost (`billed-goods`).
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
  documentInvoiceLine: "sales_invoice_line_id" | "purchase_invoice_line_id";
  /** Only a goods receipt's line names the order line it is for. */
  documentOrderLine: "purchase_order_line_id" | null;
  documentQuote: "sales_quote_id" | "purchase_quote_id";
  quote: { table: string; lineTable: string; lineParent: string; selfAssessable: boolean };
};

export const SALES_FULFILMENT: FulfilmentSide = {
  order: SALES_ORDER_SIDE,
  documents: "delivery_notes",
  documentLines: "delivery_note_lines",
  documentLineParent: "delivery_note_id",
  documentNumber: "delivery_number",
  documentOrder: "sales_order_id",
  documentInvoice: "sales_invoice_id",
  documentInvoiceLine: "sales_invoice_line_id",
  documentOrderLine: null,
  documentQuote: "sales_quote_id",
  quote: { table: "sales_quotes", lineTable: "sales_quote_lines", lineParent: "quote_id", selfAssessable: false },
};

export const PURCHASE_FULFILMENT: FulfilmentSide = {
  order: PURCHASE_ORDER_SIDE,
  documents: "goods_receipts",
  documentLines: "goods_receipt_lines",
  documentLineParent: "goods_receipt_id",
  documentNumber: "receipt_number",
  documentOrder: "purchase_order_id",
  documentInvoice: "purchase_invoice_id",
  documentInvoiceLine: "purchase_invoice_line_id",
  documentOrderLine: "purchase_order_line_id",
  documentQuote: "purchase_quote_id",
  quote: { table: "purchase_quotes", lineTable: "purchase_quote_lines", lineParent: "quote_id", selfAssessable: true },
};

/** `key`: what its goods are pooled by, the item or the typed text (`goodsKey`). */
export type FulfilmentLine = { id: string; key: string; quantityMicros: number; /** On a bill, booked as a cost: it is in no stock, so nothing is still to receive. */ asCost?: boolean };

const goodsKey = (itemId: string | null, description: string | null | undefined) => itemId ?? lineMatchKey(null, description);

/**
 * Gives pooled quantities per item (or typed text) to lines in the order given:
 * each line takes up to its quantity, first of what names it (`named`: line id →
 * quantity, part of the pool). Returns what each line took, what is left over
 * in total (the surplus), and that surplus on the last line of its goods.
 */
export function allocateFulfilment(lines: readonly FulfilmentLine[], pool: ReadonlyMap<string, number>, named: ReadonlyMap<string, number> = new Map()) {
  const left = new Map(pool);
  const doneByLine = new Map(lines.map((line) => [line.id, 0]));
  const give = (line: FulfilmentLine, most: number) => {
    const done = doneByLine.get(line.id)!;
    const available = Math.max(0, left.get(line.key) ?? 0);
    const given = Math.min(Math.max(0, line.quantityMicros - done), available, most);
    doneByLine.set(line.id, done + given);
    left.set(line.key, available - given);
  };
  for (const line of lines) give(line, named.get(line.id) ?? 0);
  for (const line of lines) give(line, Infinity);
  let surplusMicros = 0;
  const overByLine = new Map<string, number>();
  const lastOf = new Map(lines.map((line) => [line.key, line.id]));
  for (const [key, quantity] of left) {
    if (quantity <= 0) continue;
    surplusMicros += quantity;
    if (lastOf.has(key)) overByLine.set(lastOf.get(key)!, quantity);
  }
  return { doneByLine, overByLine, surplusMicros };
}

/** Each posted delivery note (goods receipt) with the order it counts on, or null (`x.id`, `x.order_id`, `x.invoice_id`). */
export function postedDocumentsOf(side: FulfilmentSide) {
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

type GroupedLine = FulfilmentLine & { parentId: string; itemId: string | null };
type PoolRow = { parent_id: string; item_id: string | null; description?: string | null; micros: number; /** The line these goods name. */ line_id?: string | null };

/** Pools (parent → goods → quantity) and lines grouped by parent, allocated per parent. */
function allocateByParent(lines: readonly GroupedLine[], pools: readonly PoolRow[]) {
  const linesByParent = Map.groupBy(lines, (line) => line.parentId);
  const lineById = new Map(lines.map((line) => [line.id, line]));
  const poolByParent = new Map<string, Map<string, number>>();
  const named = new Map<string, number>();
  for (const row of pools) {
    const line = row.line_id ? lineById.get(row.line_id) : undefined;
    const key = line?.key ?? goodsKey(row.item_id, row.description);
    // Typed text that no line has: extra work, or a line renamed since.
    if (!row.item_id && !line && !linesByParent.get(row.parent_id)?.some((candidate) => candidate.key === key)) continue;
    if (line) named.set(line.id, (named.get(line.id) ?? 0) + row.micros);
    const pool = poolByParent.get(row.parent_id) ?? new Map<string, number>();
    pool.set(key, (pool.get(key) ?? 0) + row.micros);
    poolByParent.set(row.parent_id, pool);
  }
  const doneByLine = new Map<string, number>();
  const overByLine = new Map<string, number>();
  const surplusByParent = new Map<string, number>();
  for (const parentId of new Set([...linesByParent.keys(), ...poolByParent.keys()])) {
    const result = allocateFulfilment(linesByParent.get(parentId) ?? [], poolByParent.get(parentId) ?? new Map(), named);
    for (const [lineId, done] of result.doneByLine) doneByLine.set(lineId, done);
    for (const [lineId, over] of result.overByLine) overByLine.set(lineId, over);
    surplusByParent.set(parentId, result.surplusMicros);
  }
  return { doneByLine, overByLine, surplusByParent };
}

/**
 * Delivered (received) quantity of each line of the orders matching
 * `orderWhere` (on `o`), and each order's surplus. `itemId` narrows to one
 * item (allocation is per item, so the figures are the same); `typed` takes the
 * lines typed as text along.
 */
function fulfilOrders(sqlite: Sqlite, side: FulfilmentSide, orderWhere: string, params: readonly unknown[], { itemId, typed = false }: { itemId?: string; typed?: boolean } = {}) {
  const o = side.order;
  const itemFilter = itemId ? "AND l.item_id = ?" : typed ? "" : "AND l.item_id IS NOT NULL";
  const lines = (sqlite.prepare(`SELECT l.id, l.${o.orderLineOrder} AS parent_id, l.item_id, l.description, l.quantity_micros
      FROM ${o.orderLines} l INNER JOIN ${o.orders} o ON o.id = l.${o.orderLineOrder}
      WHERE ${orderWhere} ${itemFilter}
      ORDER BY l.${o.orderLineOrder}, l.position`).all(...params, ...(itemId ? [itemId] : [])) as { id: string; parent_id: string; item_id: string | null; description: string; quantity_micros: number }[])
    .map((row) => ({ id: row.id, parentId: row.parent_id, itemId: row.item_id, key: goodsKey(row.item_id, row.description), quantityMicros: row.quantity_micros }));
  // A goods receipt's line counts on the order line it names, as far as that goes.
  const pools = sqlite.prepare(`SELECT x.order_id AS parent_id, dl.item_id, ${side.documentOrderLine ? "nl.id" : "NULL"} AS line_id, ${typed ? "CASE WHEN dl.item_id IS NULL THEN dl.description END" : "NULL"} AS description, SUM(dl.quantity_micros) AS micros
      FROM (${postedDocumentsOf(side)}) x
      INNER JOIN ${side.documentLines} dl ON dl.${side.documentLineParent} = x.id ${typed ? "" : "AND dl.item_id IS NOT NULL"}
      ${side.documentOrderLine ? `LEFT JOIN ${o.orderLines} nl ON nl.id = dl.${side.documentOrderLine} AND nl.item_id IS dl.item_id AND nl.${o.orderLineOrder} = x.order_id` : ""}
      WHERE x.order_id IN (SELECT o.id FROM ${o.orders} o WHERE ${orderWhere}) ${itemId ? "AND dl.item_id = ?" : ""}
      GROUP BY 1, 2, 3, 4`).all(...params, ...(itemId ? [itemId] : [])) as PoolRow[];
  return { lines, ...allocateByParent(lines, pools) };
}

/**
 * One order's fulfilment, typed lines included: what each line has had (up to
 * its quantity), what came on top (`overByLine`, on the goods' last line), and the
 * delivery notes (goods receipts) that count on it, drafts included (void
 * ones left out), oldest first.
 */
export function getOrderFulfilment(sqlite: Sqlite, side: FulfilmentSide, orderId: string) {
  const { doneByLine, overByLine, surplusByParent } = fulfilOrders(sqlite, side, "o.id = ?", [orderId], { typed: true });
  const documents = sqlite.prepare(`SELECT d.id, ${deliveryNameSql(side, "d")} AS number, d.date, d.document_status AS status
      FROM ${side.documents} d
      LEFT JOIN ${side.order.invoices} inv ON inv.id = d.${side.documentInvoice} AND inv.document_status <> 'void'
      WHERE d.document_status <> 'void' AND COALESCE(d.${side.documentOrder}, inv.${side.order.invoiceOrder}) = ?
      ORDER BY d.date, d.created_at`).all(orderId) as { id: string; number: string; date: string; status: string }[];
  return { doneByLine, overByLine, surplusMicros: surplusByParent.get(orderId) ?? 0, documents };
}

/** An order's line on its page: what it really had (6 of 5, `overMicros` 1), and what is still to come. */
export function lineFulfilment(fulfilment: Pick<ReturnType<typeof getOrderFulfilment>, "doneByLine" | "overByLine">, line: { id: string; quantityMicros: number }) {
  const done = fulfilment.doneByLine.get(line.id) ?? 0;
  const overMicros = fulfilment.overByLine.get(line.id) ?? 0;
  return { receivedMicros: done + overMicros, overMicros, remainingMicros: Math.max(0, line.quantityMicros - done) };
}

/**
 * What each line of a quote has had from delivery notes (goods receipts) made
 * straight from it, any revision, that count on no order.
 */
export function quoteLinesFulfilment(sqlite: Sqlite, side: FulfilmentSide, quoteId: string): Map<string, number> {
  const { table, lineTable, lineParent } = side.quote;
  const lines = (sqlite.prepare(`SELECT id, item_id, description, quantity_micros FROM ${lineTable} WHERE ${lineParent} = ? ORDER BY position`).all(quoteId) as { id: string; item_id: string | null; description: string; quantity_micros: number }[])
    .map((row) => ({ id: row.id, parentId: quoteId, itemId: row.item_id, key: goodsKey(row.item_id, row.description), quantityMicros: row.quantity_micros }));
  const pools = sqlite.prepare(`SELECT @quote AS parent_id, dl.item_id, dl.description, SUM(dl.quantity_micros) AS micros
      FROM (${postedDocumentsOf(side)}) x
      INNER JOIN ${side.documents} d ON d.id = x.id
      INNER JOIN ${side.documentLines} dl ON dl.${side.documentLineParent} = d.id
      WHERE x.order_id IS NULL AND d.${side.documentQuote} IN (${quoteFamilySql(table, "@quote")})
      GROUP BY dl.item_id, dl.description`).all({ quote: quoteId }) as PoolRow[];
  return allocateByParent(lines, pools).doneByLine;
}

/**
 * What a delivery note (goods receipt) made from an invoice (bill) offers of
 * its lines (`left`: their quantity less their own deliveries): never more of
 * an item than the invoice's order still has to come, because goods delivered
 * against the order itself are not on the invoice (typed lines by their text).
 * Goods the order does not have keep their quantity. Without an order the
 * parts of one quote or pro forma share their pieces (`openOnAgreements`).
 */
export function capToOrder<Line extends { itemId: string | null; description?: string | null; left: number }>(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, lines: readonly Line[]): Line[] {
  const o = side.order;
  const orderId = (sqlite.prepare(`SELECT ${o.invoiceOrder} AS id FROM ${o.invoices} WHERE id = ?`).get(invoiceId) as { id: string | null } | undefined)?.id;
  let open: Map<string, number>;
  if (orderId) {
    const order = fulfilOrders(sqlite, side, "o.id = ?", [orderId], { typed: true });
    open = new Map();
    for (const line of order.lines) open.set(line.key, (open.get(line.key) ?? 0) + Math.max(0, line.quantityMicros - (order.doneByLine.get(line.id) ?? 0)));
  } else {
    open = openOnAgreements(sqlite, side, [invoiceId]).get(invoiceId) ?? new Map();
  }
  return lines.map((line) => {
    const key = goodsKey(line.itemId, line.description);
    const available = open.get(key);
    if (available === undefined) return line;
    const left = Math.min(line.left, available);
    open.set(key, available - left);
    return { ...line, left };
  });
}

/**
 * Delivered (received) quantity of every line of an item's orders (not
 * replaced by a revision), for the item page. Keyed by order line id.
 */
export function itemOrderLinesFulfilment(sqlite: Sqlite, side: FulfilmentSide, itemId: string) {
  return fulfilOrders(sqlite, side, `o.${side.order.orderStatus} <> 'superseded'`, [], { itemId }).doneByLine;
}

/**
 * What is still to come of the goods that part invoices without an order name,
 * by invoice and goods: each part of 5 pieces names all 5 (`goodsMicrosSql`),
 * and they come once. The invoices of one quote or pro forma share one figure,
 * less what came on any of them or straight on the quote. Goods that no part
 * names are left out: there each invoice expects its own. Answers for all
 * invoices of the quotes and pro formas that these were made from.
 */
function openOnAgreements(sqlite: Sqlite, side: FulfilmentSide, invoiceIds: readonly string[]): Map<string, Map<string, number>> {
  const o = side.order;
  const named = new Set(agreementsOf(sqlite, side, invoiceIds).values());
  if (!named.size) return new Map();
  const agreements = invoicesOfAgreements(sqlite, side, named);
  type Row = { invoiceId: string; itemId: string | null; description: string; micros: number };
  const rows = sqlite.prepare(`SELECT il.${o.invoiceLineInvoice} AS invoiceId, il.item_id AS itemId, il.description, ${goodsMicrosSql("il")} AS micros, ${namesAllPiecesSql("il")} AS allPieces
      FROM ${o.invoices} si INNER JOIN ${o.invoiceLines} il ON il.${o.invoiceLineInvoice} = si.id
      WHERE si.id IN (SELECT value FROM json_each(?)) AND si.document_status <> 'void' AND ${notFullyCredited(o)}`).all(JSON.stringify([...agreements.keys()])) as (Row & { allPieces: number })[];
  const goodsOf = (agreement: string, row: { itemId: string | null; description: string }) => `${agreement} ${goodsKey(row.itemId, row.description)}`;
  const byGoods = Map.groupBy(rows, (row) => goodsOf(agreements.get(row.invoiceId)!, row));
  const inParts = [...byGoods].filter(([, own]) => own.some((row) => row.allPieces));
  const result = new Map<string, Map<string, number>>();
  if (!inParts.length) return result;

  const sum = <T,>(all: readonly T[], key: (row: T) => string, micros: (row: T) => number) => {
    const totals = new Map<string, number>();
    for (const row of all) totals.set(key(row), (totals.get(key(row)) ?? 0) + micros(row));
    return totals;
  };
  const agreed = sum(agreedLines(sqlite, side, named), (line) => goodsOf(line.agreement, line), (line) => line.quantityMicros);
  const came = sqlite.prepare(`SELECT x.invoice_id AS invoiceId, COALESCE(q.root_quote_id, q.id) AS quoteId, dl.item_id AS itemId, dl.description, dl.quantity_micros AS micros
      FROM (${postedDocumentsOf(side)}) x INNER JOIN ${side.documents} d ON d.id = x.id INNER JOIN ${side.documentLines} dl ON dl.${side.documentLineParent} = x.id
      LEFT JOIN ${side.quote.table} q ON q.id = d.${side.documentQuote}
      WHERE x.order_id IS NULL AND (x.invoice_id IN (SELECT value FROM json_each(@invoices)) OR (x.invoice_id IS NULL AND COALESCE(q.root_quote_id, q.id) IN (SELECT value FROM json_each(@quotes))))`)
    .all({ invoices: JSON.stringify([...agreements.keys()]), quotes: JSON.stringify([...named]) }) as (Row & { invoiceId: string | null; quoteId: string | null })[];
  const done = sum(came, (row) => goodsOf((row.invoiceId && agreements.get(row.invoiceId)) || row.quoteId || "", row), (row) => row.micros);

  const left = new Map<string, Map<string, number>>();
  for (const [goods, own] of inParts) {
    const agreement = agreements.get(own[0].invoiceId)!;
    const open = left.get(agreement) ?? new Map<string, number>();
    open.set(goodsKey(own[0].itemId, own[0].description), Math.max(0, goodsTogether(own, agreed.get(goods) ?? 0) - (done.get(goods) ?? 0)));
    left.set(agreement, open);
  }
  for (const { invoiceId } of rows) {
    const open = left.get(agreements.get(invoiceId)!);
    if (open) result.set(invoiceId, open);
  }
  return result;
}

/**
 * What their own deliveries (receipts) brought of the item lines of the
 * invoices matching `invoiceWhere` (on `si`). One linked to an order too
 * counts on both. Of the pieces that part invoices of one quote or pro forma
 * share, those that no longer come count as done (`openOnAgreements`).
 */
function supplyInvoices(sqlite: Sqlite, side: FulfilmentSide, invoiceWhere: string, itemId?: string) {
  const o = side.order;
  const itemParams = itemId ? [itemId] : [];
  const lines = (sqlite.prepare(`SELECT il.id, il.${o.invoiceLineInvoice} AS parent_id, il.item_id, ${goodsMicrosSql("il")} AS quantity_micros, ${namesAllPiecesSql("il")} AS all_pieces, si.${o.invoiceOrder} IS NULL AS no_order,
        ${side.documents === "goods_receipts" ? "(SELECT a.type = 'expense' FROM accounts a WHERE a.id = il.expense_account_id)" : "0"} AS as_cost
      FROM ${o.invoiceLines} il INNER JOIN ${o.invoices} si ON si.id = il.${o.invoiceLineInvoice}
      WHERE ${invoiceWhere} AND il.item_id IS NOT NULL ${itemId ? "AND il.item_id = ?" : ""}
      ORDER BY si.created_at, si.rowid, il.position`).all(...itemParams) as { id: string; parent_id: string; item_id: string; quantity_micros: number; all_pieces: number; no_order: number; as_cost: number }[])
    .map((row) => ({ id: row.id, parentId: row.parent_id, itemId: row.item_id, key: row.item_id, quantityMicros: row.quantity_micros, allPieces: Boolean(row.all_pieces), noOrder: Boolean(row.no_order), asCost: Boolean(row.as_cost) }));
  const pools = sqlite.prepare(`SELECT x.invoice_id AS parent_id, dl.item_id, SUM(dl.quantity_micros) AS micros
      FROM (${postedDocumentsOf(side)}) x
      INNER JOIN ${side.documentLines} dl ON dl.${side.documentLineParent} = x.id AND dl.item_id IS NOT NULL
      WHERE x.invoice_id IN (SELECT si.id FROM ${o.invoices} si WHERE ${invoiceWhere}) ${itemId ? "AND dl.item_id = ?" : ""}
      GROUP BY x.invoice_id, dl.item_id`).all(...itemParams) as { parent_id: string; item_id: string; micros: number }[];
  const { doneByLine } = allocateByParent(lines, pools);
  const inParts = lines.filter((line) => line.noOrder && line.allPieces);
  if (inParts.length) {
    const openOf = openOnAgreements(sqlite, side, [...new Set(inParts.map((line) => line.parentId))]);
    for (const line of lines) {
      const open = openOf.get(line.parentId);
      const available = open?.get(line.key);
      if (available === undefined) continue;
      const left = Math.min(line.quantityMicros - (doneByLine.get(line.id) ?? 0), available);
      open!.set(line.key, available - left);
      doneByLine.set(line.id, line.quantityMicros - left);
    }
  }
  return { lines, doneByLine };
}

/**
 * Delivered quantity of every line of an item's invoices, for the item page,
 * keyed by invoice line id: the invoice's own deliveries, and what came on its
 * order. As on the invoice's next delivery note (`capToOrder`), a line has no
 * more to come than its order still has.
 */
export function itemInvoiceLinesSupply(sqlite: Sqlite, side: FulfilmentSide, itemId: string) {
  const o = side.order;
  const { lines, doneByLine } = supplyInvoices(sqlite, side, "si.document_status <> 'void'", itemId);
  const orderOf = new Map(sqlite.prepare(`SELECT si.id, si.${o.invoiceOrder} FROM ${o.invoices} si WHERE si.${o.invoiceOrder} IS NOT NULL AND si.document_status <> 'void'
      AND EXISTS (SELECT 1 FROM ${o.invoiceLines} il WHERE il.${o.invoiceLineInvoice} = si.id AND il.item_id = ?)`).raw().all(itemId) as [string, string][]);
  if (!orderOf.size) return doneByLine;
  const orders = fulfilOrders(sqlite, side, "o.id IN (SELECT value FROM json_each(?))", [JSON.stringify([...new Set(orderOf.values())])], { itemId });
  const open = new Map<string, number>();
  for (const line of orders.lines) open.set(line.parentId, (open.get(line.parentId) ?? 0) + Math.max(0, line.quantityMicros - (orders.doneByLine.get(line.id) ?? 0)));
  for (const line of lines) {
    const orderId = orderOf.get(line.parentId);
    const available = orderId ? open.get(orderId) : undefined;
    if (available === undefined) continue;
    const left = Math.min(line.quantityMicros - (doneByLine.get(line.id) ?? 0), available);
    open.set(orderId!, available - left);
    doneByLine.set(line.id, line.quantityMicros - left);
  }
  return doneByLine;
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
  const untracked = new Set(sqlite.prepare("SELECT id FROM inventory_items WHERE track_stock = 0").pluck().all() as string[]);
  const add = (source: OutstandingLine["source"], lines: readonly GroupedLine[], doneByLine: ReadonlyMap<string, number>) => {
    for (const line of lines) {
      if (!line.itemId || line.asCost || untracked.has(line.itemId)) continue;
      const doneMicros = doneByLine.get(line.id) ?? 0;
      const leftMicros = Math.max(0, line.quantityMicros - doneMicros);
      if (leftMicros > 0) result.push({ lineId: line.id, documentId: line.parentId, source, itemId: line.itemId, quantityMicros: line.quantityMicros, doneMicros, leftMicros });
    }
  };
  const orders = fulfilOrders(sqlite, side, openOrderWhere(side), [], { itemId });
  add("order", orders.lines, orders.doneByLine);

  // Not credited (debited) in full: a cancelled invoice expects no delivery.
  const invoices = supplyInvoices(sqlite, side, `si.document_status = 'posted' AND si.${side.order.invoiceOrder} IS NULL AND ${notFullyCredited(side.order)}`, itemId);
  add("invoice", invoices.lines, invoices.doneByLine);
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
