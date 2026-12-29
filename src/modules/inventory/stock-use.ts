import { cache } from "react";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { getHiddenNavPaths } from "@/modules/preferences/nav-customization-service";

/**
 * A business keeps stock when Inventory is in its menu and at least one item
 * ever moved (opening stock or an adjustment starts it). Otherwise no screen
 * speaks of stock, and delivery notes and goods receipts are proof only.
 */
const INVENTORY_PAGES = ["/inventory/items", "/inventory/locations", "/inventory/adjustments"];

/** Whether Inventory, or a page of it, is in the business's menu. */
export const inventoryInMenu = cache((businessId: string, userId: string) => {
  const hidden = getHiddenNavPaths(businessId, userId);
  return INVENTORY_PAGES.some((path) => !hidden.includes(path));
});

export const keepsStock = cache((businessId: string, userId: string) =>
  inventoryInMenu(businessId, userId) && Boolean(getBusinessDb(businessId, userId).sqlite.prepare("SELECT 1 FROM inventory_movements LIMIT 1").get()));

/** SQL: whether item `i` can be in stock. A service can't, unless it moved before services were told apart. */
export const stockItemSql = (item: string) => `(${item}.item_type <> 'S' OR EXISTS (SELECT 1 FROM inventory_movements sm WHERE sm.item_id = ${item}.id))`;

/**
 * The items of a document's lines that move stock: goods, and a service the
 * posted document moved already (from before services were told apart), so
 * saving that document again leaves its stock alone. For the same reason not
 * goods that a posted delivery note has from when they were a service.
 */
export function itemsThatMove(sqlite: Database.Database, itemIds: readonly (string | null)[], source: { type: string; id: string }): Set<string> {
  const ids = [...new Set(itemIds.filter(Boolean))];
  if (!ids.length) return new Set();
  return new Set(sqlite.prepare(`SELECT i.id FROM inventory_items i WHERE i.id IN (SELECT value FROM json_each(@ids)) AND (i.item_type <> 'S'
      OR EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = @type AND m.source_id = @id AND m.item_id = i.id))
      AND NOT (@type = 'delivery_note' AND EXISTS (SELECT 1 FROM delivery_notes d INNER JOIN delivery_note_lines l ON l.delivery_note_id = d.id
        WHERE d.id = @id AND d.document_status = 'posted' AND d.updates_stock = 1 AND l.item_id = i.id
          AND NOT EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = @type AND m.source_id = @id AND m.item_id = i.id)))`).pluck().all({ ids: JSON.stringify(ids), ...source }) as string[]);
}
