import { cache } from "react";
import { getBusinessDb } from "@/core/db/business";
import { stockItemSql } from "./stock-items";
import { getHiddenNavPaths } from "@/modules/preferences/nav-customization-service";

/**
 * A business keeps stock when Inventory is in its menu and "Track stock" is
 * ticked on at least one item. Otherwise no screen speaks of stock, and
 * delivery notes and goods receipts are proof only.
 */
const INVENTORY_PAGES = ["/inventory/items", "/inventory/locations", "/inventory/adjustments"];

/** Whether Inventory, or a page of it, is in the business's menu. */
export const inventoryInMenu = cache((businessId: string, userId: string) => {
  const hidden = getHiddenNavPaths(businessId, userId);
  return INVENTORY_PAGES.some((path) => !hidden.includes(path));
});

export const keepsStock = cache((businessId: string, userId: string) =>
  inventoryInMenu(businessId, userId) && Boolean(getBusinessDb(businessId, userId).sqlite.prepare(`SELECT 1 FROM inventory_items i WHERE ${stockItemSql("i")} LIMIT 1`).get()));
