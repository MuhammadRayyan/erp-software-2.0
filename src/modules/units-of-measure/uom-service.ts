import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { unitCodes } from "@/modules/einvoicing/domain/codelists";
import { LINE_TABLES } from "./line-units";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

export type UnitOfMeasure = {
  id: string;
  code: string;
  name: string;
  /** UN/ECE Recommendation 20 code (e-invoice IBT-130); null means "needs code". */
  uneceCode: string | null;
  isDefault: boolean;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
};

type UnitRow = { id: string; code: string; name: string; uneceCode: string | null; isDefault: number; isActive: number; createdAt: string; updatedAt: string };

const UNIT_COLUMNS = "id, code, name, unece_code AS uneceCode, is_default AS isDefault, is_active AS isActive, created_at AS createdAt, updated_at AS updatedAt";

const toUnit = (row: UnitRow): UnitOfMeasure => ({ ...row, isDefault: Boolean(row.isDefault), isActive: Boolean(row.isActive) });

export function listUnitsOfMeasure(businessId: string, userId: string): UnitOfMeasure[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  return (sqlite.prepare(`SELECT ${UNIT_COLUMNS} FROM units_of_measure ORDER BY name ASC`).all() as UnitRow[]).map(toUnit);
}

/** Active units for pickers. */
export function listActiveUnitOptions(businessId: string, userId: string) {
  return listUnitsOfMeasure(businessId, userId)
    .filter((unit) => unit.isActive)
    .map((unit) => ({ id: unit.id, code: unit.code, name: unit.name, isDefault: unit.isDefault }));
}

/**
 * Resolves a unit given as its id, code or name (case-insensitive).
 * Returns null when no unit matches.
 */
export function resolveUnitId(sqlite: Database.Database, value: string | null | undefined): string | null {
  const key = (value ?? "").trim();
  if (!key) return null;
  const row = sqlite.prepare(`
    SELECT id FROM units_of_measure
    WHERE id = ? OR lower(code) = lower(?) OR lower(name) = lower(?)
    ORDER BY (id = ?) DESC, (lower(code) = lower(?)) DESC, is_active DESC
    LIMIT 1
  `).get(key, key, key, key, key) as { id: string } | undefined;
  return row?.id ?? null;
}

function assertUneceCode(uneceCode: string) {
  if (!unitCodes.has(uneceCode)) throw new Error(`"${uneceCode}" is not a UN/ECE Recommendation 20 unit code.`);
}

/** Logs a change to a unit, read before it is deleted and after any other change. */
function logUnit(businessId: string, userId: string, sqlite: Database.Database, id: string, action: "created" | "updated" | "deleted", summary: (name: string) => string) {
  const unit = sqlite.prepare("SELECT name, code FROM units_of_measure WHERE id = ?").get(id) as { name: string; code: string } | undefined;
  if (!unit) return;
  recordActivity(businessId, { userId, action, entityType: "unit_of_measure", entityId: id, entityNumber: unit.code, summary: summary(`"${unit.name}"`), sqlite });
}

export function createUnitOfMeasure(businessId: string, userId: string, code: string, name: string, uneceCode: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  const trimmedCode = code.trim().toLowerCase();
  const trimmedName = name.trim();
  const trimmedUnece = uneceCode.trim().toUpperCase();
  if (!trimmedCode) throw new Error("Unit code is required.");
  if (!trimmedName) throw new Error("Unit name is required.");
  if (!trimmedUnece) throw new Error("Choose the UN/ECE unit code used on e-invoices.");
  assertUneceCode(trimmedUnece);
  if (sqlite.prepare("SELECT 1 FROM units_of_measure WHERE lower(code) = ?").get(trimmedCode)) {
    throw new Error(`A unit with code "${trimmedCode}" already exists.`);
  }
  const id = randomUUID();
  sqlite
    .prepare("INSERT INTO units_of_measure (id, code, name, unece_code, is_active, created_at, updated_at) VALUES (?, ?, ?, ?, 1, ?, ?)")
    .run(id, trimmedCode, trimmedName, trimmedUnece, now, now);
  logUnit(businessId, userId, sqlite, id, "created", (unit) => `Created unit ${unit}`);
}

export function setUnitUneceCode(businessId: string, userId: string, id: string, uneceCode: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const trimmed = uneceCode.trim().toUpperCase();
  assertUneceCode(trimmed);
  const before = sqlite.prepare("SELECT unece_code FROM units_of_measure WHERE id = ?").pluck().get(id) as string | null | undefined;
  sqlite.prepare("UPDATE units_of_measure SET unece_code = ?, updated_at = ? WHERE id = ?").run(trimmed, new Date().toISOString(), id);
  logUnit(businessId, userId, sqlite, id, "updated", (unit) => `Changed the UN/ECE code of unit ${unit}: ${before || "empty"} → ${trimmed}`);
  checkEInvoicesAgain(businessId, userId);
}

export function setDefaultUnit(businessId: string, userId: string, id: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const unit = sqlite.prepare("SELECT is_active FROM units_of_measure WHERE id = ?").get(id) as { is_active: number } | undefined;
  if (!unit) throw new Error("Unit not found.");
  if (!unit.is_active) throw new Error("Activate the unit before making it the default.");
  sqlite.transaction(() => {
    sqlite.prepare("UPDATE units_of_measure SET is_default = 0 WHERE is_default = 1").run();
    sqlite.prepare("UPDATE units_of_measure SET is_default = 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), id);
    logUnit(businessId, userId, sqlite, id, "updated", (unit) => `Made ${unit} the default unit`);
  }).immediate();
}

// Items and every document line table that stores a unit.
const UNIT_REFERENCES = ["inventory_items", ...Object.keys(LINE_TABLES)].map(
  (table) => `SELECT 1 FROM ${table} WHERE unit_id = ?`,
);

export function deleteUnitOfMeasure(businessId: string, userId: string, id: string): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const unit = sqlite.prepare("SELECT is_default FROM units_of_measure WHERE id = ?").get(id) as { is_default: number } | undefined;
  if (!unit) return;
  if (unit.is_default) throw new Error("The default unit cannot be deleted. Choose another default first.");
  if (UNIT_REFERENCES.some((query) => sqlite.prepare(`${query} LIMIT 1`).get(id))) {
    throw new Error("This unit is used by items or documents. Deactivate it instead.");
  }
  sqlite.transaction(() => {
    logUnit(businessId, userId, sqlite, id, "deleted", (name) => `Deleted unit ${name}`);
    sqlite.prepare("DELETE FROM units_of_measure WHERE id = ?").run(id);
  }).immediate();
}

export function toggleUnitOfMeasure(businessId: string, userId: string, id: string, isActive: boolean): void {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const unit = sqlite.prepare("SELECT unece_code, is_default FROM units_of_measure WHERE id = ?").get(id) as { unece_code: string | null; is_default: number } | undefined;
  if (!unit) throw new Error("Unit not found.");
  if (isActive && !unit.unece_code) throw new Error("Set the UN/ECE code before activating this unit.");
  if (!isActive && unit.is_default) throw new Error("The default unit cannot be deactivated.");
  const now = new Date().toISOString();
  sqlite.prepare("UPDATE units_of_measure SET is_active = ?, updated_at = ? WHERE id = ?").run(isActive ? 1 : 0, now, id);
  logUnit(businessId, userId, sqlite, id, "updated", (name) => `${isActive ? "Activated" : "Deactivated"} unit ${name}`);
}
