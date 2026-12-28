import "server-only";

import type Database from "better-sqlite3";
import { quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { postedDocumentsOf, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { lineMatchKey } from "@/modules/documents/engine/order-invoicing-math";

/** Which lines of its order (quote) each delivery note or goods receipt took its goods from. */

type SourceLine = { id: string; itemId: string | null; description: string; quantityMicros: number };
export type DeliveredGoods = { itemId: string | null; description: string; quantityMicros: number; /** The order line it names (goods receipts). */ orderLineId?: string | null };
export type PostedDelivery = { invoiceId: string | null; lines: DeliveredGoods[] };

/**
 * The goods of the order's (quote's) posted deliveries, oldest first; only
 * those before `beforeId` when it is given. The order is that of the
 * deliveries, not of their invoices, so a price doesn't depend on which one is
 * invoiced first. Both given: the order's, and those on no order yet that were
 * made from its quote (any revision).
 */
export function postedDeliveries(sqlite: Database.Database, side: FulfilmentSide, source: { orderId?: string; quoteId?: string }, beforeId?: string): PostedDelivery[] {
  const rows = sqlite.prepare(`SELECT d.id AS delivery, x.invoice_id AS invoiceId, l.item_id AS itemId, l.description, l.quantity_micros AS quantityMicros, ${side.documentOrderLine ? `l.${side.documentOrderLine}` : "NULL"} AS orderLineId
    FROM (${postedDocumentsOf(side)}) x
    INNER JOIN ${side.documents} d ON d.id = x.id
    INNER JOIN ${side.documentLines} l ON l.${side.documentLineParent} = d.id
    WHERE (x.order_id = @order OR (x.order_id IS NULL AND d.${side.documentQuote} IN (${quoteFamilySql(side.quote.table, "@quote")})))
      ${beforeId ? `AND (d.date, d.created_at, d.rowid) < (SELECT date, created_at, rowid FROM ${side.documents} WHERE id = @before)` : ""}
    ORDER BY d.date, d.created_at, d.rowid, l.position`).all({ order: source.orderId ?? null, quote: source.quoteId ?? null, ...(beforeId ? { before: beforeId } : {}) }) as (DeliveredGoods & { delivery: string; invoiceId: string | null })[];
  return [...Map.groupBy(rows, (row) => row.delivery).values()].map((lines) => ({ invoiceId: lines[0].invoiceId, lines }));
}

/**
 * How much of each source line every delivery takes, per delivered line. A
 * line is on the order line it names as far as that goes. The rest is shared
 * over what the deliveries before it left: first of the line with the same
 * wording, then of the item's lines in turn, so goods that reach into another
 * price are in two parts. More than was ordered stays on the last line they
 * reached.
 */
export function shareSourceLines<Line extends SourceLine>(source: readonly Line[], deliveries: readonly (readonly DeliveredGoods[])[]): { source: Line; quantityMicros: number }[][][] {
  const left = new Map(source.map((line) => [line.id, line.quantityMicros]));
  const wording = (line: { description: string }) => lineMatchKey(null, line.description);
  return deliveries.map((delivery) => {
    const goods = delivery.map((line) => {
      const key = lineMatchKey(line.itemId, line.description);
      const same = source.filter((candidate) => lineMatchKey(candidate.itemId, candidate.description) === key);
      return { openMicros: line.quantityMicros, named: source.filter((candidate) => candidate.id === line.orderLineId), same, worded: same.filter((candidate) => wording(candidate) === wording(line)), taken: new Map<Line, number>() };
    });
    const take = (line: (typeof goods)[number], from: Line | undefined, micros: number) => {
      if (!from || micros <= 0) return;
      line.openMicros -= micros;
      left.set(from.id, left.get(from.id)! - micros);
      line.taken.set(from, (line.taken.get(from) ?? 0) + micros);
    };
    const takeInTurn = (line: (typeof goods)[number], from: readonly Line[]) => {
      for (const candidate of from) take(line, candidate, Math.min(line.openMicros, left.get(candidate.id)!));
    };
    for (const line of goods) takeInTurn(line, line.named);
    for (const line of goods) takeInTurn(line, line.worded);
    for (const line of goods) takeInTurn(line, line.same);
    for (const line of goods) take(line, [...line.taken.keys()].at(-1) ?? line.named[0] ?? line.worded.at(-1) ?? line.same.at(-1), line.openMicros);
    return goods.map(({ taken }) => [...taken].map(([from, quantityMicros]) => ({ source: from, quantityMicros })));
  });
}
