import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { runBatch } from "@/modules/shared/batch";
import { canChangeMonthly, payslipItemInputSchema, type PayslipItemInput, type PayslipItemKind } from "../payroll-input";
import { leastOvertimeRate, rateText } from "../overtime";
import { pointGratuityItem } from "./gratuity-accrual-service";
import { assertPayslipAccounts } from "./payroll-accounts";

export interface PayslipItemRecord {
  id: string;
  name: string;
  type: "earnings" | "deduction";
  accountId: string;
  accountName: string;
  description: string | null;
  /** What the app itself uses it for; such an item can be renamed, not removed or turned into another type. */
  kind: PayslipItemKind | null;
  isVariable: boolean;
  isActive: boolean;
  position: number;
  /** Of overtime: 12500 for 1.25 times the hour of the basic salary. */
  rateBasisPoints: number | null;
}

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

export function readPayslipItems(sqlite: Sqlite, options: { activeOnly?: boolean } = {}): PayslipItemRecord[] {
  return (sqlite.prepare(`
    SELECT i.id, i.name, i.type, i.account_id AS accountId, a.name AS accountName, i.description, i.kind,
      i.is_variable AS isVariable, i.is_active AS isActive, i.position, i.rate_basis_points AS rateBasisPoints
    FROM payslip_items i INNER JOIN accounts a ON a.id = i.account_id
    ${options.activeOnly ? "WHERE i.is_active = 1" : ""}
    ORDER BY i.type DESC, i.position, i.name COLLATE NOCASE
  `).all() as (Omit<PayslipItemRecord, "isVariable" | "isActive"> & { isVariable: number; isActive: number })[])
    .map((row) => ({ ...row, isVariable: Boolean(row.isVariable), isActive: Boolean(row.isActive) }));
}

/** Earnings first, each side in its own order. */
export function listPayslipItems(businessId: string, userId: string, options: { activeOnly?: boolean } = {}) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return readPayslipItems(getBusinessDb(businessId, userId).sqlite, options);
}

export function savePayslipItem(businessId: string, userId: string, input: PayslipItemInput): string {
  assertSavePermission(businessId, userId, "payroll", input.id, "draft");
  const data = payslipItemInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = data.id || `item-${randomUUID().slice(0, 8)}`;
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const current = data.id ? sqlite.prepare("SELECT name, type, kind, is_variable AS isVariable, is_active AS isActive, account_id AS accountId, rate_basis_points AS rateBasisPoints FROM payslip_items WHERE id = ?").get(id) as
      { name: string; type: string; kind: PayslipItemKind | null; isVariable: number; isActive: number; accountId: string; rateBasisPoints: number | null } | undefined : undefined;
    if (data.id && !current) throw new Error("Payslip item not found.");
    if (current?.kind && data.type !== current.type) throw new Error("This item is used by payroll itself, so it stays an " + (current.type === "earnings" ? "earning." : "deduction."));
    if (current?.name !== data.name || current.type !== data.type) {
      const taken = readPayslipItems(sqlite).find((item) => item.id !== id && item.type === data.type && item.name.toLowerCase() === data.name.toLowerCase());
      if (taken) throw new Error(`There is already ${data.type === "earnings" ? "an earning" : "a deduction"} called ${taken.name}.${taken.isActive ? "" : " It is inactive: activate it instead."}`);
    }
    if (current?.accountId !== data.accountId) assertPayslipAccounts(sqlite, [data.accountId], { advanceItem: current?.kind === "advance" });
    if (current?.kind === "advance") {
      const account = sqlite.prepare("SELECT type FROM accounts WHERE id = ?").get(data.accountId) as { type: string };
      if (account.type !== "asset") throw new Error("Advances are money owed to the business: choose an asset account.");
    }
    const variable = data.isVariable ?? Boolean(current?.isVariable);
    if (current && variable !== Boolean(current.isVariable) && !canChangeMonthly(current.kind)) throw new Error(`${current.name} is used by payroll itself, so "Changes monthly" can't be changed.`);
    const rate = current?.kind === "overtime" ? data.rateBasisPoints ?? current.rateBasisPoints : null;
    if (rate !== null && rate !== current?.rateBasisPoints && rate < leastOvertimeRate(id)) throw new Error(`${current!.name} is at least ${rateText(leastOvertimeRate(id))} times the basic hour (Labour Law, Article 19).`);
    // Renamed with the account it came with, it still goes where gratuity goes.
    const accountId = current?.accountId === data.accountId ? pointGratuityItem(sqlite, id) ?? data.accountId : data.accountId;
    const active = data.isActive ?? (current ? Boolean(current.isActive) : true);
    if (current) {
      sqlite.prepare("UPDATE payslip_items SET name = ?, type = ?, account_id = ?, description = ?, is_variable = ?, is_active = ?, rate_basis_points = ?, updated_at = ? WHERE id = ?")
        .run(data.name, data.type, accountId, data.description, variable ? 1 : 0, active ? 1 : 0, rate, now, id);
    } else {
      const { next } = sqlite.prepare("SELECT COALESCE(MAX(position), 0) + 1 AS next FROM payslip_items").get() as { next: number };
      sqlite.prepare("INSERT INTO payslip_items (id, name, type, account_id, description, is_variable, is_active, position, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)")
        .run(id, data.name, data.type, accountId, data.description, variable ? 1 : 0, active ? 1 : 0, next, now, now);
    }
    recordActivity(businessId, {
      userId, action: current ? "updated" : "created", entityType: "payslip_item", entityId: id, entityNumber: data.name,
      summary: `${current ? "Updated" : "Created"} payslip item "${data.name}"`, details: { type: data.type, accountId, ...(rate === null ? {} : { rate: rateText(rate) }) }, sqlite,
    });
  }).immediate();
  return id;
}

export function setPayslipItemsActive(businessId: string, userId: string, ids: readonly string[], active: boolean) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const find = sqlite.prepare("SELECT name, kind FROM payslip_items WHERE id = ?");
  return runBatch(ids, (id) => {
    const item = find.get(id) as { name: string; kind: string | null } | undefined;
    if (!item) throw new Error("Payslip item not found.");
    if (!active && (item.kind === "basic" || item.kind === "advance")) throw new Error(`${item.name} is used by payroll itself, so it stays active.`);
    pointGratuityItem(sqlite, id);
    sqlite.prepare("UPDATE payslip_items SET is_active = ?, updated_at = ? WHERE id = ?").run(active ? 1 : 0, new Date().toISOString(), id);
    recordActivity(businessId, {
      userId, action: "updated", entityType: "payslip_item", entityId: id, entityNumber: item.name,
      summary: `${active ? "Activated" : "Deactivated"} payslip item "${item.name}"`, sqlite,
    });
  }, (id) => (find.get(id) as { name: string } | undefined)?.name);
}

/** Swaps an item with its neighbour on the same side (earnings or deductions). */
export function movePayslipItem(businessId: string, userId: string, id: string, direction: "up" | "down") {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const items = readPayslipItems(sqlite);
    const type = items.find((item) => item.id === id)?.type;
    if (!type) throw new Error("Payslip item not found.");
    const side = items.filter((item) => item.type === type);
    const from = side.findIndex((item) => item.id === id);
    const to = from + (direction === "up" ? -1 : 1);
    if (to < 0 || to >= side.length) return;
    [side[from], side[to]] = [side[to], side[from]];
    const update = sqlite.prepare("UPDATE payslip_items SET position = ? WHERE id = ?");
    side.forEach((item, index) => update.run(index + 1, item.id));
  }).immediate();
}

export function deletePayslipItem(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const item = sqlite.prepare("SELECT name, kind FROM payslip_items WHERE id = ?").get(id) as { name: string; kind: string | null } | undefined;
    if (!item) throw new Error("Payslip item not found.");
    if (item.kind) throw new Error(`${item.name} is used by payroll itself, so it can't be deleted.`);
    const used = sqlite.prepare("SELECT 1 FROM payslip_lines WHERE item_id = ? UNION ALL SELECT 1 FROM employee_salary_items WHERE item_id = ? UNION ALL SELECT 1 FROM payroll_entries WHERE item_id = ? LIMIT 1").get(id, id, id);
    if (used) throw new Error(`${item.name} is on payslips or an employee's salary, so it can't be deleted. Make it inactive instead.`);
    sqlite.prepare("DELETE FROM payslip_items WHERE id = ?").run(id);
    recordActivity(businessId, {
      userId, action: "deleted", entityType: "payslip_item", entityId: id, entityNumber: item.name, summary: `Deleted payslip item "${item.name}"`, sqlite,
    });
  }).immediate();
}
