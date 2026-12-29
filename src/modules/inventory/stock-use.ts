import { cache } from "react";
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
