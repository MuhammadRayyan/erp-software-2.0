import type Database from "better-sqlite3";

export type InventoryMovementKey = {
  itemId: string;
  locationId: string;
};

const BACKDATED_INVENTORY_ERROR =
  "This inventory transaction cannot be backdated because later stock movements already exist for this item.";

export const EDIT_INVENTORY_CHRONOLOGY_ERROR =
  "This posted inventory transaction cannot be edited because later stock movements depend on its valuation.";

export const VOID_INVENTORY_CHRONOLOGY_ERROR =
  "This inventory transaction cannot be voided because later stock movements exist.";

/**
 * Movements of the same items and location after a document's own (its source
 * type and id are the parameters). On one date, later means written later
 * (rowid): that movement was valued on top of the other. The creation time
 * can't tell, since two can be saved in one millisecond.
 */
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
    WHERE original.source_type = ? AND original.source_id = ?`;

function uniqueKeys(keys: readonly InventoryMovementKey[]) {
  return Array.from(
    new Map(keys.map((key) => [`${key.itemId}\u0000${key.locationId}`, key])).values(),
  );
}

export function assertInventoryPostingOrder(
  sqlite: Database.Database,
  date: string,
  keys: readonly InventoryMovementKey[],
  excludedSource?: { sourceType: string; sourceId: string },
) {
  if (!sqlite.inTransaction) {
    throw new Error("Inventory chronology validation must run inside a database transaction.");
  }

  const sourceCondition = excludedSource
    ? "AND NOT (source_type = ? AND source_id = ?)"
    : "";
  const statement = sqlite.prepare(`
    SELECT 1
    FROM inventory_movements
    WHERE item_id = ?
      AND location_id = ?
      AND date > ?
      ${sourceCondition}
    LIMIT 1
  `);

  for (const key of uniqueKeys(keys)) {
    const values = excludedSource
      ? [key.itemId, key.locationId, date, excludedSource.sourceType, excludedSource.sourceId]
      : [key.itemId, key.locationId, date];
    if (statement.get(...values)) throw new Error(BACKDATED_INVENTORY_ERROR);
  }
}

export function assertInventorySourceIsLatest(
  sqlite: Database.Database,
  sourceType: string,
  sourceId: string,
  message: string,
) {
  if (!sqlite.inTransaction) {
    throw new Error("Inventory chronology validation must run inside a database transaction.");
  }

  if (hasLaterMovements(sqlite, sourceType, sourceId)) throw new Error(message);
}

/** Whether stock moved after a document's own movements, so they can't be posted again. */
export const hasLaterMovements = (sqlite: Database.Database, sourceType: string, sourceId: string) =>
  Boolean(sqlite.prepare(`SELECT 1 ${LATER_MOVEMENTS} LIMIT 1`).get(sourceType, sourceId));

/**
 * Items of a goods receipt that were used after it: a later movement took its
 * cost from the stock the receipt is part of. Another goods receipt (or its
 * void) has a value of its own, so it doesn't count.
 */
export function itemsUsedSinceReceipt(sqlite: Database.Database, receiptId: string): Set<string> {
  return new Set(sqlite.prepare(`SELECT DISTINCT original.item_id ${LATER_MOVEMENTS} AND candidate.source_type NOT IN ('goods_receipt', 'goods_receipt_void')`)
    .pluck().all("goods_receipt", receiptId) as string[]);
}
