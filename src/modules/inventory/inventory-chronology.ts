import type Database from "better-sqlite3";
import { formatDate } from "@/core/format";

export type InventoryMovementKey = {
  itemId: string;
  locationId: string;
};

/**
 * Movements of the same items and location after a document's own (its source
 * type and id are the parameters). On one date, later means written later
 * (rowid): that movement was valued on top of the other. The creation time
 * can't tell, since two can be saved in one millisecond.
 *
 * A void document and its void add up to nothing, so neither counts. A goods
 * receipt has a cost of its own, so another receipt doesn't depend on it.
 */
const isUndone = (movement: string) => `(${movement}.source_type LIKE '%\\_void' ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM inventory_movements undone WHERE undone.source_type = ${movement}.source_type || '_void' AND undone.source_id = ${movement}.source_id))`;

const LATER_MOVEMENTS = `
    FROM inventory_movements original
    INNER JOIN inventory_movements candidate
      ON candidate.item_id = original.item_id
      AND candidate.location_id = original.location_id
      AND NOT (candidate.source_type = original.source_type AND candidate.source_id = original.source_id)
      AND (
        candidate.date > original.date
        OR (candidate.date = original.date AND candidate.rowid > original.rowid)
      )
      AND NOT (original.source_type = 'goods_receipt' AND candidate.source_type = 'goods_receipt')
      AND NOT ${isUndone("candidate")}
    WHERE original.source_type = ? AND original.source_id = ?`;

function uniqueKeys(keys: readonly InventoryMovementKey[]) {
  return Array.from(
    new Map(keys.map((key) => [`${key.itemId}\u0000${key.locationId}`, key])).values(),
  );
}

type LaterMovement = { item: string; paper: string; date: string };

/** The paper a movement belongs to: movements carry its number (an adjustment's with its reason). */
const paperOf = (row: { source_type: string; description: string | null }) =>
  row.source_type === "stock_transfer" ? "a stock transfer" : row.description?.split(" · ")[0] || "another document";

const movedAgain = ({ item, paper, date }: LaterMovement) => `${item} moved again on ${paper} (${formatDate(date)}).`;

/** Refuses a date before stock moved that this posting would have changed the cost of. */
export function assertInventoryPostingOrder(
  sqlite: Database.Database,
  date: string,
  keys: readonly InventoryMovementKey[],
  source: { sourceType: string; sourceId?: string },
) {
  if (!sqlite.inTransaction) {
    throw new Error("Inventory chronology validation must run inside a database transaction.");
  }
  const statement = sqlite.prepare(`
    SELECT i.name AS item, m.source_type, m.description, m.date
    FROM inventory_movements m INNER JOIN inventory_items i ON i.id = m.item_id
    WHERE m.item_id = @itemId AND m.location_id = @locationId AND m.date > @date
      AND NOT (m.source_type = @sourceType AND (@sourceType = 'goods_receipt' OR m.source_id = @sourceId))
      AND NOT ${isUndone("m")}
    ORDER BY m.date DESC, m.rowid DESC
    LIMIT 1
  `);
  for (const key of uniqueKeys(keys)) {
    const row = statement.get({ itemId: key.itemId, locationId: key.locationId, date, sourceType: source.sourceType, sourceId: source.sourceId ?? "" }) as
      | { item: string; source_type: string; description: string | null; date: string } | undefined;
    if (!row) continue;
    const paperOnly = source.sourceType === "delivery_note" || source.sourceType === "goods_receipt" ? ", or untick \"Update stock\"" : "";
    throw new Error(`${row.item} already moved on ${paperOf(row)}. Choose ${formatDate(row.date)} or a later date${paperOnly}.`);
  }
}

/** The newest movement that came after a document's own and depends on it, or null. */
export function laterMovement(sqlite: Database.Database, sourceType: string, sourceId: string): LaterMovement | null {
  const row = sqlite.prepare(`SELECT (SELECT name FROM inventory_items WHERE id = candidate.item_id) AS item, candidate.source_type, candidate.description, candidate.date
      ${LATER_MOVEMENTS} ORDER BY candidate.date DESC, candidate.rowid DESC LIMIT 1`).get(sourceType, sourceId) as
    | { item: string; source_type: string; description: string | null; date: string } | undefined;
  return row ? { item: row.item, paper: paperOf(row), date: row.date } : null;
}

/** Why the date, items, quantities and location of a posted document stay, and what to do instead, or null. */
export function stockHeldText(sqlite: Database.Database, sourceType: string, sourceId: string): string | null {
  const later = laterMovement(sqlite, sourceType, sourceId);
  return later && `${movedAgain(later)} Date, items, quantities and location stay. To change the stock, make a stock adjustment, or cancel ${later.paper} first.`;
}

/** Refuses an edit, void or removal while stock that moved later depends on the document. */
export function assertInventorySourceIsLatest(sqlite: Database.Database, sourceType: string, sourceId: string, action: "edit" | "void") {
  if (!sqlite.inTransaction) {
    throw new Error("Inventory chronology validation must run inside a database transaction.");
  }
  if (action === "edit") {
    const held = stockHeldText(sqlite, sourceType, sourceId);
    if (held) throw new Error(held);
    return;
  }
  const later = laterMovement(sqlite, sourceType, sourceId);
  if (!later) return;
  throw new Error(`${movedAgain(later)} ${sourceType === "stock_transfer" ? "Transfer the stock back instead." : `Cancel ${later.paper} first, or put the stock right with a stock adjustment.`}`);
}

/**
 * Items of a goods receipt that were used after it: a later movement took its
 * cost from the stock the receipt is part of.
 */
export function itemsUsedSinceReceipt(sqlite: Database.Database, receiptId: string): Set<string> {
  return new Set(sqlite.prepare(`SELECT DISTINCT original.item_id ${LATER_MOVEMENTS}`).pluck().all("goods_receipt", receiptId) as string[]);
}
