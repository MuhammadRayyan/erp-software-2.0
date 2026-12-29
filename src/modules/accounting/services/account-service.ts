import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { accounts } from "@/core/db/business-schema";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { addMinor } from "@/modules/accounting/calculations/money";
import { getBusinessTodayIso } from "@/core/format";
import { balanceDatedAhead, balanceUpToToday } from "../balance-today";
import { accountInputSchema, type AccountInput } from "../account-input";
import {
  accountSectionLabels,
  BANK_CASH_GROUP_ID,
  defaultSubtypeOfSection,
  functionalSubtypes,
  placementSubtypeOfGroup,
  sectionOfAccount,
  sortByChart,
  typeOfSection,
  type AccountSubtype,
  type AccountType,
  type ChartGroup,
} from "../chart-layout";
import { insertAccountRow, nextSortOrderInGroup, readAccountGroup, readAccountGroups } from "./account-group-service";


/** All accounts, in chart order (section, group, position, name). */
export const listAccounts = cache((businessId: string, userId: string) => {
  const { db, sqlite } = getBusinessDb(businessId, userId);
  return sortByChart(db.select().from(accounts).all(), readAccountGroups(sqlite));
});

/**
 * The type and subtype of an account placed in `group`. The group's section
 * gives the type. In its own section an account keeps a working subtype
 * (bank, cash, receivables, payables, tax) and a system account keeps its
 * subtype; otherwise a seeded heading group gives its subtype (Fixed assets,
 * Other income, Cost of sales, …) and the business's own groups keep the
 * account's subtype, or the section's default when it comes from elsewhere.
 */
export function placementOfAccount(
  current: { type: string; subtype: string; isSystem: boolean } | null,
  group: ChartGroup,
): { type: AccountType; subtype: AccountSubtype } {
  const type = typeOfSection(group.section);
  const placed = placementSubtypeOfGroup(group.id);
  if (current && sectionOfAccount(current) === group.section) {
    if (current.isSystem || (functionalSubtypes as readonly string[]).includes(current.subtype)) return { type, subtype: current.subtype as AccountSubtype };
    return { type, subtype: placed ?? (current.subtype as AccountSubtype) };
  }
  return { type, subtype: placed ?? defaultSubtypeOfSection(group.section) };
}

function logAccountActivity(
  businessId: string,
  userId: string,
  sqlite: Database.Database,
  entry: { action: string; accountId: string; name: string; summary: string; details?: Record<string, unknown> },
) {
  recordActivity(businessId, {
    userId,
    action: entry.action,
    entityType: "account",
    entityId: entry.accountId,
    entityNumber: entry.name,
    summary: entry.summary,
    details: entry.details ?? null,
    sqlite,
  });
}

/** A new account, last in its group; its type and subtype follow from the group. */
export function createAccount(businessId: string, userId: string, input: AccountInput) {
  assertMutationPermission(businessId, userId, "accounting", "create");
  const data = accountInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const id = randomUUID();
  const { group, type, subtype } = context.sqlite.transaction(() => {
    const group = readAccountGroup(context.sqlite, data.groupId);
    if (!group) throw new Error("Choose a group.");
    if (group.id === BANK_CASH_GROUP_ID) throw new Error("Bank and cash accounts are added in Banking › Accounts.");
    const { type, subtype } = placementOfAccount(null, group);
    insertAccountRow(context.sqlite, { id, name: data.name, type, subtype, isSystem: false, isActive: data.isActive, groupId: group.id });
    return { group, type, subtype };
  }).immediate();
  logAccountActivity(businessId, userId, context.sqlite, {
    action: "created", accountId: id, name: data.name,
    summary: `Created account "${data.name}" in group "${group.name}" (${accountSectionLabels[group.section]})`,
    details: { name: data.name, groupId: group.id, group: group.name, type, subtype },
  });
  return id;
}

const SETTINGS_ACCOUNT_COLUMNS = [
  "accounts_receivable_account_id", "default_sales_account_id", "default_bank_account_id", "vat_output_account_id",
  "accounts_payable_account_id", "input_vat_account_id", "default_purchase_expense_account_id",
  "default_inventory_asset_account_id", "default_cost_of_sales_account_id", "inventory_adjustment_account_id",
] as const;

function tableNames(sqlite: Database.Database) {
  return new Set((sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table'").all() as { name: string }[]).map((r) => r.name));
}

/**
 * Saves an account's name, group and active state. Moving it to another group
 * puts it last there and may change its subtype (placementOfAccount); a move
 * to another type is refused once it has transactions, for system accounts,
 * bank and cash ledgers, and accounts chosen in accounting settings.
 */
export function updateAccount(
  businessId: string,
  userId: string,
  accountId: string,
  input: AccountInput,
) {
  assertMutationPermission(businessId, userId, "accounting", "edit");
  const data = accountInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const { sqlite } = context;
  const { movedTo, saved } = sqlite.transaction(() => {
    const current = context.db.select().from(accounts).where(eq(accounts.id, accountId)).get();
    if (!current) throw new Error("Account not found.");
    const group = readAccountGroup(sqlite, data.groupId);
    if (!group) throw new Error("Choose a group.");
    const fromSection = sectionOfAccount(current);
    // Same group as stored: only the name or status changes. Type and subtype stay, even when
    // older or hand-edited data left the account in a group of another section (shown under "Other").
    const sameGroup = current.groupId === group.id;
    if (!sameGroup && group.id === BANK_CASH_GROUP_ID && current.subtype !== "bank" && current.subtype !== "cash") {
      throw new Error("Bank and cash accounts are added in Banking › Accounts.");
    }
    if (!sameGroup && current.isSystem && group.section !== fromSection) {
      throw new Error(`"${current.name}" is built into the app, so it stays in ${accountSectionLabels[fromSection]}.`);
    }
    const next = sameGroup ? { type: current.type, subtype: current.subtype } : placementOfAccount(current, group);
    if (next.type !== current.type) {
      const tables = tableNames(sqlite);
      const stays = `stays in ${accountSectionLabels[fromSection]}`;
      if (tables.has("bank_accounts") && sqlite.prepare("SELECT 1 FROM bank_accounts WHERE ledger_account_id = ? LIMIT 1").get(accountId)) {
        throw new Error(`"${current.name}" is a bank or cash ledger, so it ${stays}.`);
      }
      if (tables.has("business_accounting_settings") && sqlite.prepare(`
        SELECT 1 FROM business_accounting_settings WHERE ${SETTINGS_ACCOUNT_COLUMNS.map((column) => `${column} = ?`).join(" OR ")} LIMIT 1
      `).get(...SETTINGS_ACCOUNT_COLUMNS.map(() => accountId))) {
        throw new Error(`"${current.name}" is chosen in accounting settings, so it ${stays}.`);
      }
      if (tables.has("journal_lines") && sqlite.prepare("SELECT 1 FROM journal_lines WHERE account_id = ? LIMIT 1").get(accountId)) {
        throw new Error(`"${current.name}" has transactions, so it ${stays}.`);
      }
    }
    const moved = current.groupId !== group.id;
    sqlite.prepare(`
      UPDATE accounts SET name = ?, is_active = ?, type = ?, subtype = ?, group_id = ?, sort_order = ?, updated_at = ? WHERE id = ?
    `).run(data.name, current.isSystem || data.isActive ? 1 : 0, next.type, next.subtype, group.id,
      moved ? nextSortOrderInGroup(sqlite, group.id) : current.sortOrder, new Date().toISOString(), accountId);
    return { movedTo: moved ? group : null, saved: { type: next.type, subtype: next.subtype, groupId: group.id } };
  }).immediate();

  logAccountActivity(businessId, userId, sqlite, {
    action: "updated", accountId, name: data.name,
    summary: movedTo ? `Moved account "${data.name}" to group "${movedTo.name}"` : `Updated account "${data.name}"`,
    details: { name: data.name, isActive: data.isActive, ...saved },
  });
}

/** What uses an account, in the words of the refusal to delete it. */
const ACCOUNT_USAGE: { table: string; query: string; reason: string }[] = [
  { table: "journal_lines", query: "SELECT 1 FROM journal_lines WHERE account_id = ? LIMIT 1", reason: "it has transactions" },
  { table: "business_accounting_settings", query: `SELECT 1 FROM business_accounting_settings WHERE ${SETTINGS_ACCOUNT_COLUMNS.map((column) => `${column} = ?`).join(" OR ")} LIMIT 1`, reason: "it is chosen in accounting settings" },
  { table: "bank_accounts", query: "SELECT 1 FROM bank_accounts WHERE ledger_account_id = ? LIMIT 1", reason: "a bank or cash account uses it as its ledger" },
  { table: "sales_invoice_lines", query: "SELECT 1 FROM sales_invoice_lines WHERE sales_account_id = ? LIMIT 1", reason: "sales invoices use it" },
  { table: "sales_credit_note_lines", query: "SELECT 1 FROM sales_credit_note_lines WHERE sales_account_id = ? LIMIT 1", reason: "credit notes use it" },
  { table: "receipts", query: "SELECT 1 FROM receipts WHERE bank_account_id = ? LIMIT 1", reason: "receipts use it" },
  { table: "purchase_invoice_lines", query: "SELECT 1 FROM purchase_invoice_lines WHERE expense_account_id = ? LIMIT 1", reason: "purchase invoices use it" },
  { table: "debit_note_lines", query: "SELECT 1 FROM debit_note_lines WHERE expense_account_id = ? LIMIT 1", reason: "debit notes use it" },
  { table: "supplier_payments", query: "SELECT 1 FROM supplier_payments WHERE bank_account_id = ? LIMIT 1", reason: "payments use it" },
  { table: "bank_transaction_lines", query: "SELECT 1 FROM bank_transaction_lines WHERE account_id = ? LIMIT 1", reason: "bank transactions use it" },
  { table: "manual_journal_lines", query: "SELECT 1 FROM manual_journal_lines WHERE account_id = ? LIMIT 1", reason: "journal entries use it" },
  { table: "tax_codes", query: "SELECT 1 FROM tax_codes WHERE sales_tax_account_id = ? OR purchase_tax_account_id = ? LIMIT 1", reason: "a tax code uses it" },
  { table: "bank_rules", query: "SELECT 1 FROM bank_rules WHERE target_account_id = ? LIMIT 1", reason: "a bank rule uses it" },
  {
    table: "inventory_items",
    query: "SELECT 1 FROM inventory_items WHERE sales_account_id = ? OR inventory_asset_account_id = ? OR cost_of_sales_account_id = ? LIMIT 1",
    reason: "inventory items use it",
  },
  { table: "stock_adjustments", query: "SELECT 1 FROM stock_adjustments WHERE account_id = ? LIMIT 1", reason: "stock adjustments use it" },
  { table: "payslip_items", query: "SELECT 1 FROM payslip_items WHERE account_id = ? LIMIT 1", reason: "payslip items use it" },
  { table: "payslip_lines", query: "SELECT 1 FROM payslip_lines WHERE account_id = ? LIMIT 1", reason: "payslips use it" },
  { table: "employee_advances", query: "SELECT 1 FROM employee_advances WHERE account_id = ? LIMIT 1", reason: "employee advances use it" },
];

export function deleteAccount(businessId: string, userId: string, accountId: string) {
  assertMutationPermission(businessId, userId, "accounting", "delete");
  const context = getBusinessDb(businessId, userId);
  let deletedAccountName = "";
  const run = context.sqlite.transaction(() => {
    const account = context.db.select().from(accounts).where(eq(accounts.id, accountId)).get();
    if (!account) throw new Error("Account not found.");
    if (account.isSystem) throw new Error(`"${account.name}" is built into the app, so it cannot be deleted.`);
    deletedAccountName = account.name;

    const existingTables = tableNames(context.sqlite);
    const usage = ACCOUNT_USAGE.find(({ table, query }) => {
      if (!existingTables.has(table)) return false;
      const values = Array.from({ length: query.match(/\?/g)?.length ?? 0 }, () => accountId);
      return Boolean(context.sqlite.prepare(query).get(...values));
    });
    if (usage) throw new Error(`Cannot delete this account because ${usage.reason}.`);
    context.db.delete(accounts).where(eq(accounts.id, accountId)).run();
  });
  run.immediate();

  logAccountActivity(businessId, userId, context.sqlite, {
    action: "deleted", accountId, name: deletedAccountName,
    summary: `Deleted account "${deletedAccountName}"`,
  });
}

/** The business's default line accounts (Accounting settings), or null when unset. */
function defaultLineAccountIds(businessId: string, userId: string) {
  const row = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT default_sales_account_id AS sales, default_purchase_expense_account_id AS purchase
    FROM business_accounting_settings WHERE id = 'default'
  `).get() as { sales: string | null; purchase: string | null } | undefined;
  return { sales: row?.sales ?? null, purchase: row?.purchase ?? null };
}

/** Puts the default account first: forms use the first option as a new line's account. */
function defaultFirst<T extends { id: string }>(accounts: T[], defaultId: string | null) {
  const index = defaultId ? accounts.findIndex((account) => account.id === defaultId) : -1;
  return index > 0 ? [accounts[index], ...accounts.slice(0, index), ...accounts.slice(index + 1)] : accounts;
}

/** Active accounts of a type, the default first. `usedIds`: those on the document that is opened, which come last when they are inactive. */
function lineAccountOptions(businessId: string, userId: string, type: "income" | "expense", defaultId: string | null, usedIds: readonly string[]) {
  const accounts = listAccounts(businessId, userId).filter((account) => account.type === type);
  return [...defaultFirst(accounts.filter((account) => account.isActive), defaultId), ...accounts.filter((account) => !account.isActive && usedIds.includes(account.id))];
}

export const getSalesAccountOptions = (businessId: string, userId: string, usedIds: readonly string[] = []) =>
  lineAccountOptions(businessId, userId, "income", defaultLineAccountIds(businessId, userId).sales, usedIds);

/**
 * Active Bank/Cash ledgers. `currencyCode` is the currency of the bank account
 * mapped to the ledger (null when none is mapped, i.e. base currency); a
 * foreign-currency account only settles documents in its own currency.
 */
export function getBankAccountOptions(businessId: string, userId: string) {
  const rows = getBusinessDb(businessId, userId).sqlite
    .prepare("SELECT ledger_account_id, currency_code, name, is_active FROM bank_accounts ORDER BY name")
    .all() as { ledger_account_id: string; currency_code: string; name: string; is_active: number }[];
  const currencyByLedger = new Map(rows.map((row) => [row.ledger_account_id, row.currency_code]));
  // Show the names people gave their bank/cash accounts (e.g. "QA Bank"), not the ledger account's.
  const namesByLedger = new Map<string, string[]>();
  for (const row of rows) if (row.is_active) namesByLedger.set(row.ledger_account_id, [...(namesByLedger.get(row.ledger_account_id) ?? []), row.name]);
  return listAccounts(businessId, userId)
    .filter((account) => account.isActive && ["bank", "cash"].includes(account.subtype))
    .map((account) => ({ ...account, name: namesByLedger.get(account.id)?.join(" / ") ?? account.name, currencyCode: currencyByLedger.get(account.id) ?? null }));
}

export const getExpenseAccountOptions = (businessId: string, userId: string, usedIds: readonly string[] = []) =>
  lineAccountOptions(businessId, userId, "expense", defaultLineAccountIds(businessId, userId).purchase, usedIds);

export function getAssetAccountOptions(businessId: string, userId: string) {
  return listAccounts(businessId, userId).filter(
    (account) => account.isActive && account.type === "asset",
  );
}

/** Every account with its ledger balance up to today, and what the entries dated ahead add to it (`laterMinor`), in chart order. */
export function listAccountsWithBalances(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite
    .prepare(`
      SELECT a.id, a.name, a.type, a.subtype, a.is_system as isSystem, a.is_active as isActive,
             a.group_id as groupId, a.sort_order as sortOrder,
             ${balanceUpToToday("jl.debit_minor - jl.credit_minor")} as balance, ${balanceDatedAhead("jl.debit_minor - jl.credit_minor")} as later
      FROM accounts a
      LEFT JOIN journal_lines jl ON jl.account_id = a.id
      LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
      GROUP BY a.id
    `)
    .all({ today: getBusinessTodayIso() }) as {
      id: string;
      name: string;
      type: AccountType;
      subtype: AccountSubtype;
      isSystem: number;
      isActive: number;
      groupId: string | null;
      sortOrder: number;
      balance: number;
      later: number;
    }[];

  return sortByChart(rows, readAccountGroups(sqlite)).map((r) => {
    const sign = r.type === "asset" || r.type === "expense" ? 1 : -1;
    return {
      id: r.id,
      name: r.name,
      type: r.type,
      subtype: r.subtype,
      isSystem: Boolean(r.isSystem),
      isActive: Boolean(r.isActive),
      groupId: r.groupId,
      sortOrder: r.sortOrder,
      balanceMinor: addMinor([sign * r.balance]),
      laterMinor: addMinor([sign * r.later]),
    };
  });
}
