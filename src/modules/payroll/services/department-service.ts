import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { runBatch } from "@/modules/shared/batch";
import { departmentNameSchema } from "../payroll-input";

export type Department = { id: string; name: string; isActive: boolean; employeeCount: number };

export function listDepartments(businessId: string, userId: string): Department[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return (getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT d.id, d.name, d.is_active AS isActive, (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id) AS employeeCount
    FROM departments d ORDER BY d.name COLLATE NOCASE
  `).all() as (Omit<Department, "isActive"> & { isActive: number })[]).map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
}

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

function assertNameFree(sqlite: Sqlite, name: string, exceptId?: string) {
  const taken = sqlite.prepare("SELECT name FROM departments WHERE lower(name) = lower(?) AND id <> ?").get(name, exceptId ?? "") as { name: string } | undefined;
  if (taken) throw new Error(`There is already a department called ${taken.name}.`);
}

const log = (businessId: string, userId: string, sqlite: Sqlite, action: "created" | "updated" | "deleted", id: string, name: string, summary: string) =>
  recordActivity(businessId, { userId, action, entityType: "department", entityId: id, entityNumber: name, summary, sqlite });

export function createDepartment(businessId: string, userId: string, input: string) {
  assertMutationPermission(businessId, userId, "payroll", "create");
  const name = departmentNameSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = randomUUID();
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    assertNameFree(sqlite, name);
    sqlite.prepare("INSERT INTO departments (id, name, is_active, created_at, updated_at) VALUES (?, ?, 1, ?, ?)").run(id, name, now, now);
    log(businessId, userId, sqlite, "created", id, name, `Created department "${name}"`);
  }).immediate();
  return id;
}

export function renameDepartment(businessId: string, userId: string, id: string, input: string) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const name = departmentNameSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const current = sqlite.prepare("SELECT name FROM departments WHERE id = ?").get(id) as { name: string } | undefined;
    if (!current) throw new Error("Department not found.");
    if (current.name === name) return;
    assertNameFree(sqlite, name, id);
    sqlite.prepare("UPDATE departments SET name = ?, updated_at = ? WHERE id = ?").run(name, new Date().toISOString(), id);
    log(businessId, userId, sqlite, "updated", id, name, `Renamed department "${current.name}" to "${name}"`);
  }).immediate();
}

/** An inactive department stays on its employees and is no longer offered for others. */
export function setDepartmentsActive(businessId: string, userId: string, ids: readonly string[], active: boolean) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const nameOf = (id: string) => (sqlite.prepare("SELECT name FROM departments WHERE id = ?").get(id) as { name: string } | undefined)?.name;
  return runBatch(ids, (id) => {
    const name = nameOf(id);
    if (!name) throw new Error("Department not found.");
    sqlite.prepare("UPDATE departments SET is_active = ?, updated_at = ? WHERE id = ?").run(active ? 1 : 0, new Date().toISOString(), id);
    log(businessId, userId, sqlite, "updated", id, name, `${active ? "Activated" : "Deactivated"} department "${name}"`);
  }, nameOf);
}

export function deleteDepartment(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const row = sqlite.prepare("SELECT d.name, (SELECT COUNT(*) FROM employees e WHERE e.department_id = d.id) AS used FROM departments d WHERE d.id = ?").get(id) as { name: string; used: number } | undefined;
    if (!row) throw new Error("Department not found.");
    if (row.used) throw new Error(`${row.name} has ${row.used} ${row.used === 1 ? "employee" : "employees"}. Move them to another department first, or make it inactive.`);
    sqlite.prepare("DELETE FROM departments WHERE id = ?").run(id);
    log(businessId, userId, sqlite, "deleted", id, row.name, `Deleted department "${row.name}"`);
  }).immediate();
}
