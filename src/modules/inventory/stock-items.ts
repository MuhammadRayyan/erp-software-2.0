import type Database from "better-sqlite3";

/** SQL: whether item `i` is in stock: it is tracked, or something of it is left from before that was turned off. */
export const stockItemSql = (item: string) => `(${item}.track_stock = 1 OR COALESCE((SELECT SUM(sm.quantity_delta_micros) FROM inventory_movements sm WHERE sm.item_id = ${item}.id), 0) <> 0)`;

/**
 * The items of a document's lines that move stock: those that are tracked, and
 * what the posted document moved already, so saving that document again leaves
 * its stock alone. For the same reason not what a posted document that updates
 * stock left out, because the item wasn't tracked then. `due`: not tracked,
 * but expected in stock (`goodsBilledForStock`).
 */
export function itemsThatMove(sqlite: Database.Database, itemIds: readonly (string | null)[], source: { type: "delivery_note" | "goods_receipt"; id: string }, due: readonly string[] = []): Set<string> {
  const ids = [...new Set(itemIds.filter(Boolean))];
  if (!ids.length) return new Set();
  const moved = "EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = @type AND m.source_id = @id AND m.item_id = i.id)";
  return new Set(sqlite.prepare(`SELECT i.id FROM inventory_items i WHERE i.id IN (SELECT value FROM json_each(@ids)) AND (${moved} OR ((i.track_stock = 1 OR i.id IN (SELECT value FROM json_each(@due)))
      AND NOT EXISTS (SELECT 1 FROM ${source.type}s d INNER JOIN ${source.type}_lines l ON l.${source.type}_id = d.id
        WHERE d.id = @id AND d.document_status = 'posted' AND d.updates_stock = 1 AND l.item_id = i.id)))`).pluck().all({ ids: JSON.stringify(ids), due: JSON.stringify(due), ...source }) as string[]);
}
