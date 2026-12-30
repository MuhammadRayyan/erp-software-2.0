import { maySeeCosts } from "./item-costs";
import { assertUnchanged } from "@/modules/shared/record-version";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { runBatch } from "@/modules/shared/batch";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { inventoryLocationInputSchema, type InventoryLocationInput } from "./inventory-location-input";

/**
 * Every business has one location from the start. While it is the only one,
 * stock is simply "on hand": no form, list, report or PDF names it. A second
 * location makes Location show everywhere.
 */
export const USES_LOCATIONS_SQL = "(SELECT COUNT(*) FROM inventory_locations) > 1";

export function hasSeveralLocations(sqlite: Database.Database) {
  return Boolean((sqlite.prepare(`SELECT ${USES_LOCATIONS_SQL} AS several`).get() as { several: number }).several);
}

export function usesInventoryLocations(businessId: string, userId: string) {
  return hasSeveralLocations(getBusinessDb(businessId, userId).sqlite);
}

/** What a blank location stands for: the one the saved document already has, else the default. Empty when there is none. */
export function blankLocationId(sqlite: Database.Database, current?: { table: "delivery_notes" | "goods_receipts" | "stock_adjustments"; id: string }) {
  const kept = current && (sqlite.prepare(`SELECT location_id FROM ${current.table} WHERE id = ?`).get(current.id) as { location_id: string | null } | undefined)?.location_id;
  if (kept) return kept;
  const row = sqlite.prepare("SELECT id FROM inventory_locations WHERE is_active = 1 ORDER BY is_default DESC, code LIMIT 1").get() as { id: string } | undefined;
  return row?.id ?? "";
}

/** SQL: whether location `l` has stock history or is on any document, drafts included. */
const LOCATION_IN_USE_SQL = ["inventory_movements", "stock_adjustments", "delivery_notes", "goods_receipts"]
  .map((table) => `EXISTS (SELECT 1 FROM ${table} WHERE location_id = l.id)`)
  .join(" OR ");

export const listInventoryLocations = cache((businessId: string, userId: string, activeOnly = false) => {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.prepare(`SELECT l.*,
    COALESCE((SELECT SUM(quantity_delta_micros) FROM inventory_movements m WHERE m.location_id = l.id), 0) AS quantity_micros,
    ${maySeeCosts(businessId, userId) ? "COALESCE((SELECT SUM(value_delta_minor) FROM inventory_movements m WHERE m.location_id = l.id), 0)" : "0"} AS value_minor,
    (${LOCATION_IN_USE_SQL}) AS in_use
    FROM inventory_locations l ${activeOnly ? "WHERE l.is_active = 1" : ""}
    ORDER BY l.is_default DESC, l.code`).all() as Array<Record<string, unknown> & { id: string; code: string; name: string }>;
});

export function getDefaultInventoryLocation(businessId: string, userId: string) {
  const locations = listInventoryLocations(businessId, userId, true);
  return locations.find((row) => Boolean(row.is_default)) ?? locations[0] ?? null;
}

export function getInventoryLocation(businessId: string, userId: string, locationId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const location = sqlite.prepare("SELECT * FROM inventory_locations WHERE id = ?").get(locationId) as Record<string, unknown> | undefined;
  if (!location) return null;
  const stock = sqlite.prepare(`SELECT i.id, i.sku, i.name, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name,
    SUM(m.quantity_delta_micros) AS quantity_micros, ${maySeeCosts(businessId, userId) ? "SUM(m.value_delta_minor)" : "0"} AS value_minor
    FROM inventory_movements m INNER JOIN inventory_items i ON i.id = m.item_id
    WHERE m.location_id = ? GROUP BY i.id HAVING quantity_micros <> 0 OR value_minor <> 0 ORDER BY i.name`)
    .all(locationId) as Record<string, unknown>[];
  return { location, stock };
}

export function saveInventoryLocation(businessId: string, userId: string, input: InventoryLocationInput, locationId?: string) {
  assertSavePermission(businessId, userId, "inventory", locationId, "draft");
  const data = inventoryLocationInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const duplicate = sqlite.prepare("SELECT code, name FROM inventory_locations WHERE code = ? COLLATE NOCASE AND id <> ?")
    .get(data.code, locationId ?? "") as { code: string; name: string } | undefined;
  if (duplicate) throw new Error(`Location code ${duplicate.code} is already used by ${duplicate.name}.`);
  const now = new Date().toISOString();
  const id = locationId ?? randomUUID();
  sqlite.transaction(() => {
    if (locationId) assertUnchanged(sqlite, "inventory_locations", locationId, data.version, "location");
    if (data.isDefault) sqlite.prepare("UPDATE inventory_locations SET is_default = 0, updated_at = ?").run(now);
    if (locationId) {
      const current = sqlite.prepare("SELECT name, is_default FROM inventory_locations WHERE id = ?").get(locationId) as { name: string; is_default: number } | undefined;
      if (!current) throw new Error("Inventory location not found.");
      if (current.is_default && (!data.isDefault || !data.isActive)) throw new Error(`${current.name} is the default location. Make another location the default first.`);
      sqlite.prepare("UPDATE inventory_locations SET code = ?, name = ?, address = ?, is_default = ?, is_active = ?, updated_at = ? WHERE id = ?")
        .run(data.code, data.name, data.address || null, data.isDefault ? 1 : 0, data.isActive ? 1 : 0, now, locationId);
    } else {
      sqlite.prepare("INSERT INTO inventory_locations (id, code, name, address, is_default, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, data.code, data.name, data.address || null, data.isDefault ? 1 : 0, data.isActive ? 1 : 0, now, now);
    }
    recordActivity(businessId, {
      userId,
      action: locationId ? "updated" : "created",
      entityType: "inventory_location",
      entityId: id,
      entityNumber: data.code,
      summary: `${locationId ? "Updated" : "Created"} inventory location ${data.code} "${data.name}"`,
      details: { ...data },
      sqlite,
    });
  }).immediate();
  return id;
}

/** Switches locations off (no new documents there) or on again. The default one stays on. */
export function setInventoryLocationsActive(businessId: string, userId: string, ids: readonly string[], active: boolean) {
  assertMutationPermission(businessId, userId, "inventory", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const read = sqlite.prepare("SELECT code, name, is_default, is_active FROM inventory_locations WHERE id = ?");
  const update = sqlite.prepare("UPDATE inventory_locations SET is_active = ?, updated_at = ? WHERE id = ?");
  const now = new Date().toISOString();
  const change = sqlite.transaction((id: string) => {
    const location = read.get(id) as { code: string; name: string; is_default: number; is_active: number } | undefined;
    if (!location) throw new Error("Inventory location not found.");
    if (!active && location.is_default) throw new Error(`${location.name} is the default location. Make another location the default first.`);
    if (Boolean(location.is_active) === active) return;
    update.run(active ? 1 : 0, now, id);
    recordActivity(businessId, {
      userId, action: "updated", entityType: "inventory_location", entityId: id, entityNumber: location.code,
      summary: `${active ? "Activated" : "Deactivated"} inventory location ${location.code} "${location.name}"`, sqlite,
    });
  });
  return runBatch(ids, (id) => change.immediate(id), (id) => (read.get(id) as { name: string } | undefined)?.name);
}

/** Deletes a location nothing was ever kept at. The default one stays. */
export function deleteInventoryLocation(businessId: string, userId: string, locationId: string) {
  assertMutationPermission(businessId, userId, "inventory", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const location = sqlite.prepare(`SELECT l.code, l.name, l.is_default, (${LOCATION_IN_USE_SQL}) AS in_use FROM inventory_locations l WHERE l.id = ?`)
      .get(locationId) as { code: string; name: string; is_default: number; in_use: number } | undefined;
    if (!location) throw new Error("Inventory location not found.");
    if (location.is_default) throw new Error(`${location.name} is the default location. Make another location the default first.`);
    if (location.in_use) throw new Error(`${location.name} has stock movements or documents. Make it inactive instead.`);
    sqlite.prepare("DELETE FROM inventory_locations WHERE id = ?").run(locationId);
    recordActivity(businessId, {
      userId,
      action: "deleted",
      entityType: "inventory_location",
      entityId: locationId,
      entityNumber: location.code,
      summary: `Deleted inventory location ${location.code} "${location.name}"`,
      sqlite,
    });
  }).immediate();
}
