import { getBusinessDb } from "@/core/db/business";
import { hasPermission, scopeModules, type ModuleKey, type PermissionScope } from "./module-access";
import { getBusinessAccess, hasActionPermission } from "./permissions";

/** The documents that can be a draft, by module. */
const DRAFTS: Partial<Record<ModuleKey, readonly string[]>> = {
  sales: ["sales_quotes", "sales_orders", "sales_proformas", "sales_invoices", "sales_credit_notes", "receipts", "delivery_notes"],
  purchases: ["purchase_quotes", "purchase_orders", "purchase_proformas", "purchase_invoices", "debit_notes", "supplier_payments", "goods_receipts"],
  inventory: ["stock_adjustments", "delivery_notes", "goods_receipts"],
  banking: ["bank_transactions"],
  accounting: ["manual_journals"],
  payroll: ["payslips", "employee_advances", "salary_payments"],
};
const draftSql = (table: string) => `SELECT id FROM ${table} WHERE created_by = @user AND ${table === "purchase_orders" ? "status" : "document_status"} = 'draft'`;

/**
 * The right to Create includes changing and deleting the drafts one made
 * oneself. Somebody else's, and everything posted or issued, takes Edit or Delete.
 */
export function mayChangeOwnDraft(businessId: string, userId: string, scope: PermissionScope, id: string | null | undefined): boolean {
  if (!id) return false;
  const tables = scopeModules(scope).filter((module) => hasActionPermission(businessId, userId, module, "create")).flatMap((module) => DRAFTS[module] ?? []);
  if (!tables.length) return false;
  const { sqlite } = getBusinessDb(businessId, userId);
  return tables.some((table) => sqlite.prepare(`${draftSql(table)} AND id = @id`).get({ user: userId, id }) !== undefined);
}

const SHOWN = 500;
/** The newest drafts of somebody who may create but not edit or delete, for the links and buttons on them. Nothing is read for anybody else. */
export function listOwnDrafts(businessId: string, userId: string): string[] {
  const access = getBusinessAccess(businessId, userId);
  if (!access || access.readOnly) return [];
  const may = (module: ModuleKey, action: string) => hasPermission(access.capabilities, module, action);
  const tables = new Set((Object.keys(DRAFTS) as ModuleKey[]).filter((module) => may(module, "create") && !(may(module, "edit") && may(module, "delete"))).flatMap((module) => DRAFTS[module]!));
  if (!tables.size) return [];
  return getBusinessDb(businessId, userId).sqlite.prepare(`SELECT id FROM (${[...tables].map((table) => draftSql(table).replace("SELECT id", "SELECT id, created_at")).join(" UNION ALL ")}) ORDER BY created_at DESC LIMIT ${SHOWN}`)
    .pluck().all({ user: userId }) as string[];
}
