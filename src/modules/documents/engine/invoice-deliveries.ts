import "server-only";

import type Database from "better-sqlite3";
import { addMinor } from "@/modules/accounting/calculations/money";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { postedDeliveries, shareSourceLines } from "@/modules/documents/engine/delivery-shares";
import { PURCHASE_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { countedInvoiceWhere } from "@/modules/documents/engine/order-invoicing";
import { goodsInvoiced, lineMatchKey, shareMinor, type EarlierGoods } from "@/modules/documents/engine/order-invoicing-math";

/**
 * An invoice's delivery notes (a bill's goods receipts) when the invoice is
 * made, edited, deleted or voided. One rule for both sides; `FulfilmentSide`
 * names each side's tables.
 *
 * Either can be made from the other, and the older of the two (`MADE_FIRST`)
 * is the one the other was made from. A delivery that was there before its
 * invoice can name it while that is still a draft, keeps its own order, and
 * stays delivered when the invoice is deleted or voided.
 *
 * A delivery that moved stock and was made from the invoice locks it until it
 * is void. The others (drafts, void ones, free text only, or without "Update
 * stock") don't, so their links follow the edit: the invoice's lines get new
 * ids when it is saved. An older delivery locks a bill too, because posting the
 * bill gave its stock the cost. A sales invoice puts nothing in stock, so an
 * older delivery note leaves it open.
 */

type Sqlite = Database.Database;
type InvoiceLine = { id: string; item_id: string | null; description: string };
export type Delivery = { id: string; number: string; /** The invoice it went back to (`returnDeliveries`), by its number. */ returnedTo?: string };

const WORDS = {
  delivery_notes: { source: "delivery_note", label: "delivery note", title: "Delivery note", invoice: "sales invoice", again: "invoice it again", party: "customer", partyColumn: "customer_id", olderLocks: false },
  goods_receipts: { source: "goods_receipt", label: "goods receipt", title: "Goods receipt", invoice: "purchase invoice", again: "bill it again", party: "supplier", partyColumn: "supplier_id", olderLocks: true },
} as const;

/** The delivery was there before its invoice, so the invoice was made from it (SQL on the deliveries `d` and invoices `si`). */
const MADE_FIRST = "d.created_at < si.created_at";

/** Why the invoice can't be edited because of its deliveries, or null. A draft is not in the books yet, so nothing locks it. */
export function deliveryEditLock(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string): string | null {
  const words = WORDS[side.documents];
  const row = sqlite.prepare(`SELECT d.${side.documentNumber} AS number, ${MADE_FIRST} AS made_first FROM ${side.documents} d
      INNER JOIN ${side.order.invoices} si ON si.id = d.${side.documentInvoice} AND si.document_status = 'posted'
      WHERE d.${side.documentInvoice} = ? AND d.document_status <> 'void' ${words.olderLocks ? "" : `AND NOT (${MADE_FIRST})`}
        AND EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = '${words.source}' AND m.source_id = d.id)
      ORDER BY made_first, d.date, d.created_at, d.rowid LIMIT 1`).get(invoiceId) as { number: string; made_first: number } | undefined;
  if (!row) return null;
  return `This ${words.invoice} can't be edited: ${words.label} ${row.number} moved its stock. ${row.made_first ? `Void this ${words.invoice} and make it again.` : `Void the ${words.label} first.`}`;
}

/**
 * An invoice can be made from the delivery: it is posted and on no invoice, or
 * only on a void one (SQL condition; `delivery` is the table's alias). One
 * credited in full still counts. A debit note doesn't take the goods off the
 * inventory account, so a second bill would count them twice; for a sales
 * invoice there is Re-issue, which takes the delivery notes along.
 */
export function canBeInvoiced(side: FulfilmentSide, delivery: string) {
  return `(${delivery}.document_status = 'posted' AND NOT EXISTS (SELECT 1 FROM ${side.order.invoices} ci WHERE ci.id = ${delivery}.${side.documentInvoice} AND ci.document_status <> 'void'))`;
}

/** The posted delivery a new invoice is made from, or why it can't be. */
export function assertCanBeInvoiced(sqlite: Sqlite, side: FulfilmentSide, deliveryId: string): { number: string; partyId: string } {
  const words = WORDS[side.documents];
  const { invoices, invoiceNumber, replaces } = side.order;
  const row = sqlite.prepare(`SELECT d.${side.documentNumber} AS number, d.document_status AS status, d.${words.partyColumn} AS partyId, ${canBeInvoiced(side, "d")} AS free,
      si.${invoiceNumber} AS invoiceNumber, si.document_status AS invoiceStatus,
      ${replaces ? `(SELECT r.${invoiceNumber} FROM ${invoices} r WHERE r.${replaces} = si.id AND r.document_status <> 'void' LIMIT 1)` : "NULL"} AS reissuedAs
    FROM ${side.documents} d LEFT JOIN ${invoices} si ON si.id = d.${side.documentInvoice} WHERE d.id = ?`).get(deliveryId) as
    | { number: string; status: string; partyId: string; free: number; invoiceNumber: string | null; invoiceStatus: string | null; reissuedAs: string | null }
    | undefined;
  if (!row) throw new Error(`${words.title} not found.`);
  if (row.status === "draft") throw new Error(`Post ${words.label} ${row.number} first.`);
  if (row.status === "void") throw new Error(`${words.title} ${row.number} is void.`);
  if (!row.free) {
    const freed = row.reissuedAs ? "" : row.invoiceStatus === "posted" ? ` Void that invoice to ${words.again}.` : row.invoiceStatus === "draft" ? ` Delete that draft to ${words.again}.` : "";
    throw new Error(`${words.title} ${row.number} is already on ${words.invoice} ${row.invoiceNumber}${row.reissuedAs ? `, re-issued as ${row.reissuedAs}` : ""}.${freed}`);
  }
  return { number: row.number, partyId: row.partyId };
}

/** Links the delivery's lines to the invoice lines they became; a line that is linked stays as it is. */
export function linkDeliveryLines(sqlite: Sqlite, side: FulfilmentSide, deliveryId: string, invoiceId: string) {
  const lines = sqlite.prepare(`SELECT id, item_id, description FROM ${side.documentLines} WHERE ${side.documentLineParent} = ? ORDER BY position`).all(deliveryId) as InvoiceLine[];
  const link = sqlite.prepare(`UPDATE ${side.documentLines} SET ${side.documentInvoiceLine} = COALESCE(${side.documentInvoiceLine}, ?) WHERE id = ?`);
  for (const [lineId, invoiceLineId] of matchEditedLines(lines, invoiceLines(sqlite, side, invoiceId))) link.run(invoiceLineId, lineId);
}

/**
 * Puts a posted delivery on the invoice just made from it. Call inside the
 * transaction that saves the invoice, after its lines: it is checked again
 * here, so two people can't put one delivery on two invoices.
 */
export function putOnInvoice(sqlite: Sqlite, side: FulfilmentSide, deliveryId: string, invoice: { id: string; partyId: string }): Delivery {
  const { number, partyId } = assertCanBeInvoiced(sqlite, side, deliveryId);
  if (partyId !== invoice.partyId) throw new Error(`${WORDS[side.documents].title} ${number} is from another ${WORDS[side.documents].party}.`);
  sqlite.prepare(`UPDATE ${side.documentLines} SET ${side.documentInvoiceLine} = NULL WHERE ${side.documentLineParent} = ?`).run(deliveryId);
  sqlite.prepare(`UPDATE ${side.documents} SET ${side.documentInvoice} = ? WHERE id = ?`).run(invoice.id, deliveryId);
  assertDeliveriesOfOrder(sqlite, side, invoice.id);
  linkDeliveryLines(sqlite, side, deliveryId, invoice.id);
  return { id: deliveryId, number };
}

type OrderInvoice = { id: string; order_includes_tax: number };
type InvoicedLine = { id: string; item_id: string | null; description: string; quantity_micros: number; amount_minor: number };

/** The order's lines with their amounts before the discount on the total, with VAT when its prices include it. */
function orderGoods(sqlite: Sqlite, { order: o }: FulfilmentSide, orderId: string) {
  const lines = sqlite.prepare(`SELECT ol.id, ol.item_id AS itemId, ol.description, ol.quantity_micros AS quantityMicros,
      CASE WHEN o.amounts_include_tax THEN ol.gross_amount_minor + ol.document_discount_gross_minor ELSE ol.net_amount_minor + ol.document_discount_net_minor END AS baseMinor
    FROM ${o.orderLines} ol INNER JOIN ${o.orders} o ON o.id = ol.${o.orderLineOrder} WHERE o.id = ? ORDER BY ol.position`).all(orderId) as { id: string; itemId: string | null; description: string; quantityMicros: number; baseMinor: number }[];
  return lines.map((line) => ({ ...line, key: lineMatchKey(line.itemId, line.description) }));
}

/**
 * What the order's invoices have of its goods, and how much of that their own
 * posted deliveries brought (see `goodsInvoiced`). Those are worth what the
 * order lines they were taken from say: an item can be on it at two prices.
 */
export function earlierGoodsOnOrder(sqlite: Sqlite, side: FulfilmentSide, orderId: string, exceptInvoiceId = ""): (EarlierGoods & { invoiceId: string })[] {
  const o = side.order;
  const invoices = sqlite.prepare(`SELECT si.id, o.amounts_include_tax AS order_includes_tax FROM ${o.invoices} si INNER JOIN ${o.orders} o ON o.id = si.${o.invoiceOrder}
      WHERE ${countedInvoiceWhere(o)} AND si.id <> ? AND si.currency_code = o.currency_code`).all(orderId, exceptInvoiceId) as OrderInvoice[];
  if (!invoices.length) return [];
  const ordered = orderGoods(sqlite, side, orderId);
  const deliveries = postedDeliveries(sqlite, side, { orderId });
  const shares = shareSourceLines(ordered, deliveries.map(({ lines }) => lines));
  const brought = Map.groupBy(deliveries.flatMap(({ invoiceId }, index) => shares[index].flat().map((part) => ({ ...part, invoiceId }))), (part) => `${part.invoiceId} ${part.source.key}`);
  const worthOf = (parts: readonly { source: (typeof ordered)[number]; quantityMicros: number }[]) => addMinor(parts.map((part) => shareMinor(part.source.baseMinor, part.quantityMicros, part.source.quantityMicros)));
  const linesOf = sqlite.prepare(`SELECT id, item_id, description, quantity_micros,
      CASE WHEN @includesTax THEN gross_amount_minor + document_discount_gross_minor ELSE net_amount_minor + document_discount_net_minor END AS amount_minor
    FROM ${o.invoiceLines} WHERE ${o.invoiceLineInvoice} = @invoice ORDER BY position`);
  return invoices.flatMap((invoice) => {
    const rows = linesOf.all({ invoice: invoice.id, includesTax: invoice.order_includes_tax }) as InvoicedLine[];
    const supplied = suppliedOnInvoice(sqlite, side, invoice.id, rows);
    return [...Map.groupBy(rows, (row) => lineMatchKey(row.item_id, row.description))].map(([key, same]) => {
      const lines = same.map((row) => ({ quantityMicros: row.quantity_micros, amountMinor: row.amount_minor, receivedMicros: supplied.get(row.id) ?? 0 }));
      // All of them, also what an advance left off the invoice. A free text line reworded on its delivery is still known by its link.
      const parts = brought.get(`${invoice.id} ${key}`) ?? ordered.filter((line) => line.key === key).slice(0, 1).map((source) => ({ source, quantityMicros: lines.reduce((sum, line) => sum + line.receivedMicros, 0) }));
      return { invoiceId: invoice.id, key, lines, worthMinor: worthOf(parts) };
    });
  });
}

/**
 * What the invoice's own posted deliveries brought of each of its lines: a
 * delivered line counts on the line it is linked to, and what is more than
 * that line has goes to the invoice's other lines of the same item.
 */
export function suppliedOnInvoice(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, lines: readonly { id: string; item_id: string | null; quantity_micros: number }[]): Map<string, number> {
  const supplied = sqlite.prepare(`SELECT dl.${side.documentInvoiceLine} AS line_id, dl.item_id, SUM(dl.quantity_micros) AS micros
      FROM ${side.documents} d INNER JOIN ${side.documentLines} dl ON dl.${side.documentLineParent} = d.id
      WHERE d.${side.documentInvoice} = ? AND d.document_status = 'posted' GROUP BY 1, 2`).all(invoiceId) as { line_id: string | null; item_id: string | null; micros: number }[];
  const byId = new Map(lines.map((line) => [line.id, line]));
  const done = new Map<string, number>();
  const pool = new Map<string, number>();
  for (const row of supplied) {
    const line = byId.get(row.line_id ?? "");
    const itemId = line?.item_id ?? row.item_id;
    // Free text has no other line to go to: more than the line has stays on it.
    const taken = !line ? 0 : itemId ? Math.min(row.micros, line.quantity_micros - (done.get(line.id) ?? 0)) : row.micros;
    if (line) done.set(line.id, (done.get(line.id) ?? 0) + taken);
    if (itemId) pool.set(itemId, (pool.get(itemId) ?? 0) + row.micros - taken);
  }
  for (const line of lines) {
    if (!line.item_id) continue;
    const taken = Math.min(pool.get(line.item_id) ?? 0, line.quantity_micros - (done.get(line.id) ?? 0));
    done.set(line.id, (done.get(line.id) ?? 0) + taken);
    pool.set(line.item_id, (pool.get(line.item_id) ?? 0) - taken);
  }
  return done;
}

/** The items of a bill's order that its other bills invoiced in advance: this bill's price is then not the whole price of those goods. */
export function itemsBilledAhead(sqlite: Sqlite, orderId: string | null, billId: string): Set<string> {
  if (!orderId) return new Set();
  const lines = orderGoods(sqlite, PURCHASE_FULFILMENT, orderId);
  const invoiced = goodsInvoiced(lines, earlierGoodsOnOrder(sqlite, PURCHASE_FULFILMENT, orderId, billId));
  return new Set(lines.flatMap((line) => (line.itemId && (invoiced.get(line.key)?.aheadMinor ?? 0) > 0 ? [line.itemId] : [])));
}

/** The bill a receipt is on, when it was made from the receipt and not the other way round. */
export function billMadeFromReceipt(sqlite: Sqlite, receiptId: string) {
  return sqlite.prepare(`SELECT si.id, COALESCE(d.purchase_order_id, si.purchase_order_id) AS orderId FROM goods_receipts d
      INNER JOIN purchase_invoices si ON si.id = d.purchase_invoice_id WHERE d.id = ? AND ${MADE_FIRST}`).get(receiptId) as { id: string; orderId: string | null } | undefined;
}

/** Deliveries made from the invoice that are not void: they keep it from being voided. */
export function hasDeliveriesMadeFrom(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string) {
  return Boolean(sqlite.prepare(`SELECT 1 FROM ${side.documents} d INNER JOIN ${side.order.invoices} si ON si.id = d.${side.documentInvoice}
      WHERE si.id = ? AND d.document_status <> 'void' AND NOT (${MADE_FIRST}) LIMIT 1`).get(invoiceId));
}

/**
 * The order of a delivery that leaves the invoice `@invoice`: its own, else the
 * invoice's while that is in force. It counted there, and keeps counting there.
 */
const orderKept = ({ documentOrder, order: o }: FulfilmentSide) => `COALESCE(${documentOrder},
      (SELECT o.id FROM ${o.invoices} si INNER JOIN ${o.orders} o ON o.id = si.${o.invoiceOrder} WHERE si.id = @invoice AND o.${o.orderStatus} IN ('${o.open}', '${o.done}')))`;

/**
 * A re-issue stands in for the invoice it replaced. When that is not void
 * (credited in full), its older deliveries go back to it, line for line: when
 * the re-issue is deleted or voided, or goes to another customer or order
 * (`next`), whose goods these are not. Left on no invoice, the goods could be
 * invoiced twice once the credit note is voided. Call before the lines change.
 */
export function returnDeliveries(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, next?: { partyId: string; orderId: string | null }): Delivery[] {
  const { invoices, invoiceNumber, invoiceOrder, replaces } = side.order;
  if (!replaces) return [];
  const { partyColumn } = WORDS[side.documents];
  const original = sqlite.prepare(`WITH RECURSIVE replaced(id, step) AS (
        SELECT ${replaces}, 1 FROM ${invoices} WHERE id = ?
        UNION SELECT r.${replaces}, step + 1 FROM replaced INNER JOIN ${invoices} r ON r.id = replaced.id WHERE r.document_status = 'void')
      SELECT o.id, o.${invoiceNumber} AS number, o.${partyColumn} AS partyId, o.${invoiceOrder} AS orderId
      FROM replaced INNER JOIN ${invoices} o ON o.id = replaced.id WHERE o.document_status <> 'void' ORDER BY step LIMIT 1`).get(invoiceId) as { id: string; number: string; partyId: string; orderId: string | null } | undefined;
  if (!original) return [];
  const onOther = (party: string, order: string) => `(d.${partyColumn} <> ${party} OR COALESCE(d.${side.documentOrder} <> ${order}, 0))`;
  const deliveries = sqlite.prepare(`SELECT d.id, d.${side.documentNumber} AS number FROM ${side.documents} d INNER JOIN ${invoices} si ON si.id = d.${side.documentInvoice}
      WHERE si.id = @invoice AND d.document_status <> 'void' AND ${MADE_FIRST} AND NOT ${onOther("@party", "@order")} ${next ? `AND ${onOther("@nextParty", "@nextOrder")}` : ""}`)
    .all({ invoice: invoiceId, party: original.partyId, order: original.orderId, ...(next ? { nextParty: next.partyId, nextOrder: next.orderId } : {}) }) as Delivery[];
  moveLines(sqlite, side, deliveries, invoiceId, original.id);
  const move = sqlite.prepare(`UPDATE ${side.documents} SET ${side.documentInvoice} = ? WHERE id = ?`);
  for (const delivery of deliveries) move.run(original.id, delivery.id);
  return deliveries.map((delivery) => ({ ...delivery, returnedTo: original.number }));
}

/**
 * Lets go of an invoice's deliveries when it is deleted or voided (void ones
 * keep naming a void invoice). A re-issue gives them back; else what was
 * delivered stays, and can be invoiced again.
 */
export function releaseDeliveries(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, kind: "deleted" | "voided"): Delivery[] {
  const returned = returnDeliveries(sqlite, side, invoiceId);
  const deliveries = sqlite.prepare(`SELECT id, ${side.documentNumber} AS number, document_status AS status FROM ${side.documents}
      WHERE ${side.documentInvoice} = ? ${kind === "voided" ? "AND document_status <> 'void'" : ""}`).all(invoiceId) as (Delivery & { status: string })[];
  const releaseLines = sqlite.prepare(`UPDATE ${side.documentLines} SET ${side.documentInvoiceLine} = NULL WHERE ${side.documentLineParent} = ?`);
  const release = sqlite.prepare(`UPDATE ${side.documents} SET ${side.documentInvoice} = NULL, ${side.documentOrder} = ${orderKept(side)} WHERE id = @id`);
  for (const delivery of deliveries) {
    releaseLines.run(delivery.id);
    release.run({ invoice: invoiceId, id: delivery.id });
  }
  return [...returned, ...deliveries.filter((delivery) => delivery.status !== "void")];
}

/**
 * An invoice is re-issued: its deliveries that are not void, drafts included,
 * go to the copy, line for line.
 */
export function moveDeliveriesToInvoice(sqlite: Sqlite, side: FulfilmentSide, fromId: string, toId: string): Delivery[] {
  const live = `${side.documentInvoice} = @invoice AND document_status <> 'void'`;
  const deliveries = sqlite.prepare(`SELECT id, ${side.documentNumber} AS number FROM ${side.documents} WHERE ${live}`).all({ invoice: fromId }) as Delivery[];
  moveLines(sqlite, side, deliveries, fromId, toId);
  sqlite.prepare(`UPDATE ${side.documents} SET ${side.documentInvoice} = @to, ${side.documentOrder} = ${orderKept(side)} WHERE ${live}`).run({ invoice: fromId, to: toId });
  return deliveries;
}

/** Links the deliveries' lines to the lines of another invoice that stand for the ones they were on. */
function moveLines(sqlite: Sqlite, side: FulfilmentSide, deliveries: readonly Delivery[], fromId: string, toId: string) {
  if (!deliveries.length) return;
  const matched = matchEditedLines(invoiceLines(sqlite, side, fromId), invoiceLines(sqlite, side, toId));
  const linked = sqlite.prepare(`SELECT id, ${side.documentInvoiceLine} AS line_id FROM ${side.documentLines}
      WHERE ${side.documentInvoiceLine} IS NOT NULL AND ${side.documentLineParent} IN (SELECT value FROM json_each(?))`).all(JSON.stringify(deliveries.map(({ id }) => id))) as { id: string; line_id: string }[];
  const link = sqlite.prepare(`UPDATE ${side.documentLines} SET ${side.documentInvoiceLine} = ? WHERE id = ?`);
  for (const line of linked) link.run(matched.get(line.line_id) ?? null, line.id);
}

/** Writes in each delivery's own activity what an invoice did with it; `summary` gets its name ("delivery note DEL-0001") and the invoice it went back to. */
export function logDeliveries(businessId: string, userId: string, side: FulfilmentSide, deliveries: readonly Delivery[], summary: (name: string, returnedTo?: string) => string, details?: Record<string, unknown>) {
  const { source, label } = WORDS[side.documents];
  for (const { id, number, returnedTo } of deliveries) {
    recordActivity(businessId, { userId, action: "updated", entityType: source, entityId: id, entityNumber: number, summary: summary(`${label} ${number}`, returnedTo), details });
  }
}

/** Refuses an invoice of one order beside a delivery of another: the goods would count on both. */
export function assertDeliveriesOfOrder(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string) {
  const o = side.order;
  const row = sqlite.prepare(`SELECT d.${side.documentNumber} AS number, o.order_number AS orderNumber FROM ${side.documents} d
      INNER JOIN ${o.orders} o ON o.id = d.${side.documentOrder}
      WHERE d.${side.documentInvoice} = ? AND d.document_status <> 'void'
        AND d.${side.documentOrder} <> (SELECT ${o.invoiceOrder} FROM ${o.invoices} WHERE id = ?) LIMIT 1`).get(invoiceId, invoiceId) as { number: string; orderNumber: string } | undefined;
  if (row) throw new Error(`${WORDS[side.documents].title} ${row.number} on this invoice belongs to order ${row.orderNumber}. Keep that order, or leave the order empty.`);
}

/** Refuses giving the invoice to another customer (supplier) while a delivery note (goods receipt) that is not void names the old one. */
export function assertDeliveriesKeepParty(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, partyId: string) {
  const words = WORDS[side.documents];
  const row = sqlite.prepare(`SELECT ${side.documentNumber} AS number FROM ${side.documents}
      WHERE ${side.documentInvoice} = ? AND document_status <> 'void' AND ${words.partyColumn} <> ? ORDER BY date, created_at, rowid LIMIT 1`).get(invoiceId, partyId) as { number: string } | undefined;
  if (row) throw new Error(`Cannot change the ${words.party}: ${words.label} ${row.number} belongs to this invoice. Void or delete it first.`);
}

function invoiceLines(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string) {
  return sqlite.prepare(`SELECT id, item_id, description FROM ${side.order.invoiceLines} WHERE ${side.order.invoiceLineInvoice} = ? ORDER BY position`).all(invoiceId) as InvoiceLine[];
}

/**
 * The new line each old one became: the same item and wording (same place
 * first), then the same item, then the same place for a reworded free-text
 * line. An item split over fewer lines shares the one that is left; a line
 * that is gone maps to nothing.
 */
export function matchEditedLines(before: readonly InvoiceLine[], after: readonly InvoiceLine[]): Map<string, string> {
  const matched = new Map<string, string>();
  const taken = new Set<string>();
  const same = (a: InvoiceLine, b: InvoiceLine) => a.item_id === b.item_id && a.description === b.description;
  const rules: ((old: InvoiceLine, position: number) => InvoiceLine | undefined)[] = [
    (old, position) => (after[position] && same(old, after[position]) ? after[position] : undefined),
    (old) => after.find((line) => !taken.has(line.id) && same(old, line)),
    (old) => (old.item_id ? after.find((line) => !taken.has(line.id) && line.item_id === old.item_id) : undefined),
    (old, position) => (!old.item_id && after[position] && !after[position].item_id && !taken.has(after[position].id) ? after[position] : undefined),
    (old) => (old.item_id ? after.find((line) => line.item_id === old.item_id) : undefined),
  ];
  for (const rule of rules) {
    before.forEach((old, position) => {
      if (matched.has(old.id)) return;
      const line = rule(old, position);
      if (!line) return;
      matched.set(old.id, line.id);
      taken.add(line.id);
    });
  }
  return matched;
}

/**
 * Lets go of the invoice's lines before an edit deletes them. The function it
 * returns, called once the new lines are in, links the delivery lines to them.
 */
export function holdDeliveryLines(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string): () => void {
  const column = side.documentInvoiceLine;
  const linked = sqlite.prepare(`SELECT dl.id, dl.${column} AS line_id FROM ${side.documentLines} dl
      INNER JOIN ${side.order.invoiceLines} il ON il.id = dl.${column} WHERE il.${side.order.invoiceLineInvoice} = ?`).all(invoiceId) as { id: string; line_id: string }[];
  if (!linked.length) return () => undefined;
  const before = invoiceLines(sqlite, side, invoiceId);
  const link = sqlite.prepare(`UPDATE ${side.documentLines} SET ${column} = ? WHERE id = ?`);
  for (const line of linked) link.run(null, line.id);
  return () => {
    const matched = matchEditedLines(before, invoiceLines(sqlite, side, invoiceId));
    for (const line of linked) link.run(matched.get(line.line_id) ?? null, line.id);
  };
}

/**
 * The invoice moved to another order, or to none: its delivery notes (goods
 * receipts) on the old one go with it, or the goods would count on an order the
 * invoice has left. Void ones stay as they were, and so does one the invoice
 * was made from: its goods went out (came) on its own order.
 */
export function moveDeliveriesToOrder(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, previousOrderId: string | null, orderId: string | null) {
  if (!previousOrderId || previousOrderId === orderId) return;
  const where = `${side.documentInvoice} = @invoice AND ${side.documentOrder} = @previous AND document_status <> 'void'
      AND id NOT IN (SELECT d.id FROM ${side.documents} d INNER JOIN ${side.order.invoices} si ON si.id = d.${side.documentInvoice} WHERE si.id = @invoice AND ${MADE_FIRST})`;
  const values = { invoice: invoiceId, previous: previousOrderId };
  if (side.documentOrderLine) {
    // Found again by item when the receipt is saved.
    sqlite.prepare(`UPDATE ${side.documentLines} SET ${side.documentOrderLine} = NULL WHERE ${side.documentLineParent} IN (SELECT id FROM ${side.documents} WHERE ${where})`).run(values);
  }
  sqlite.prepare(`UPDATE ${side.documents} SET ${side.documentOrder} = @order WHERE ${where}`).run({ ...values, order: orderId });
}
