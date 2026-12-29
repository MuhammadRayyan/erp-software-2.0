import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { eq } from "drizzle-orm";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { accounts } from "@/core/db/business-schema";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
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
import { formatMoney } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import { accountNamed, insertAccountRow, nameKey, nextSortOrderInGroup, readAccountGroup, readAccountGroups } from "./account-group-service";
import { accountFits, accountsForUse } from "./account-use-service";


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

/** The account for the owner's money: receipts and opening balances need it, so it is built in like the ones marked so. */
const OWNER_EQUITY_ACCOUNT_ID = "acct-equity-3000";
const isBuiltIn = (account: { id: string; isSystem: boolean | number }) => Boolean(account.isSystem) || account.id === OWNER_EQUITY_ACCOUNT_ID;

/** Two accounts with one name can't be told apart in any list. Doubles from before stay as they are. */
function assertNameFree(sqlite: Database.Database, name: string, exceptId?: string) {
  const other = accountNamed(sqlite, name, exceptId);
  if (!other) return;
  const section = accountSectionLabels[sectionOfAccount(other)];
  throw new Error(other.isActive
    ? `${section} already has an account called "${other.name}".`
    : `${section} already has an account called "${other.name}", but it is inactive. Activate it instead.`);
}

/** What stands on an account, debits positive. */
const balanceOnAccount = (sqlite: Database.Database, accountId: string) => sqlite.prepare(`
  SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl
  INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' WHERE jl.account_id = ?
`).pluck().get(accountId) as number;

/**
 * An asset, a debt or the owner's money doesn't go away because its account is
 * switched off. Income and costs are what happened in a year, not something
 * that is still there, so those can be switched off at any time.
 */
function assertNothingLeft(sqlite: Database.Database, account: { id: string; name: string; type: string }) {
  if (account.type === "income" || account.type === "expense") return;
  const balance = balanceOnAccount(sqlite, account.id);
  if (balance === 0) return;
  const shown = account.type === "asset" ? balance : -balance;
  throw new Error(`${account.name} still has ${formatMoney(shown, getBaseCurrency(sqlite).code)}. Move that to another account first.`);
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
    assertNameFree(context.sqlite, data.name);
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
    const builtIn = isBuiltIn(current);
    if (nameKey(current.name) !== nameKey(data.name)) assertNameFree(sqlite, data.name, accountId);
    if (current.isActive && !data.isActive && !builtIn) assertNothingLeft(sqlite, current);
    const fromSection = sectionOfAccount(current);
    // Same group as stored: only the name or status changes. Type and subtype stay, even when
    // older or hand-edited data left the account in a group of another section (shown under "Other").
    const sameGroup = current.groupId === group.id;
    if (!sameGroup && group.id === BANK_CASH_GROUP_ID && current.subtype !== "bank" && current.subtype !== "cash") {
      throw new Error("Bank and cash accounts are added in Banking › Accounts.");
    }
    if (!sameGroup && builtIn && group.section !== fromSection) {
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
    `).run(data.name, builtIn || data.isActive ? 1 : 0, next.type, next.subtype, group.id,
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
const ACCOUNT_USAGE: { table: string; columns: readonly string[]; reason: string }[] = [
  { table: "journal_lines", columns: ["account_id"], reason: "it has transactions" },
  { table: "business_accounting_settings", columns: SETTINGS_ACCOUNT_COLUMNS, reason: "it is chosen in accounting settings" },
  { table: "bank_accounts", columns: ["ledger_account_id"], reason: "a bank or cash account uses it as its ledger" },
  { table: "sales_invoice_lines", columns: ["sales_account_id"], reason: "sales invoices use it" },
  { table: "sales_credit_note_lines", columns: ["sales_account_id"], reason: "credit notes use it" },
  { table: "receipts", columns: ["bank_account_id"], reason: "receipts use it" },
  { table: "purchase_invoice_lines", columns: ["expense_account_id"], reason: "purchase invoices use it" },
  { table: "debit_note_lines", columns: ["expense_account_id"], reason: "debit notes use it" },
  { table: "supplier_payments", columns: ["bank_account_id"], reason: "payments use it" },
  { table: "bank_transaction_lines", columns: ["account_id"], reason: "bank transactions use it" },
  { table: "manual_journal_lines", columns: ["account_id"], reason: "journal entries use it" },
  { table: "tax_codes", columns: ["sales_tax_account_id", "purchase_tax_account_id"], reason: "a tax code uses it" },
  { table: "bank_rules", columns: ["target_account_id"], reason: "a bank rule uses it" },
  { table: "inventory_items", columns: ["sales_account_id", "inventory_asset_account_id", "cost_of_sales_account_id"], reason: "inventory items use it" },
  { table: "stock_adjustments", columns: ["account_id"], reason: "stock adjustments use it" },
  { table: "payslip_items", columns: ["account_id"], reason: "payslip items use it" },
  { table: "payslip_lines", columns: ["account_id"], reason: "payslips use it" },
  { table: "employee_advances", columns: ["account_id"], reason: "employee advances use it" },
];

/** Every account in use, with the first thing that uses it. */
function accountsInUse(sqlite: Database.Database) {
  const existingTables = tableNames(sqlite);
  const inUse = new Map<string, string>();
  for (const { table, columns, reason } of ACCOUNT_USAGE) {
    if (!existingTables.has(table)) continue;
    const ids = sqlite.prepare(columns.map((column) => `SELECT ${column} FROM ${table}`).join(" UNION ")).pluck().all() as (string | null)[];
    for (const id of ids) if (id && !inUse.has(id)) inUse.set(id, reason);
  }
  return inUse;
}

export function deleteAccount(businessId: string, userId: string, accountId: string) {
  assertMutationPermission(businessId, userId, "accounting", "delete");
  const context = getBusinessDb(businessId, userId);
  let deletedAccountName = "";
  const run = context.sqlite.transaction(() => {
    const account = context.db.select().from(accounts).where(eq(accounts.id, accountId)).get();
    if (!account) throw new Error("Account not found.");
    if (isBuiltIn(account)) throw new Error(`"${account.name}" is built into the app, so it cannot be deleted.`);
    deletedAccountName = account.name;

    const usage = accountsInUse(context.sqlite).get(accountId);
    if (usage) throw new Error(`${account.name} can't be deleted: ${usage}.${account.isActive ? " Make it inactive instead." : ""}`);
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

/** Active accounts, the default first. `usedIds`: those on the document that is opened, which come last when they are inactive. */
function lineAccountOptions<T extends { id: string; isActive: boolean }>(accounts: readonly T[], defaultId: string | null, usedIds: readonly string[]) {
  return [...defaultFirst(accounts.filter((account) => account.isActive), defaultId), ...accounts.filter((account) => !account.isActive && usedIds.includes(account.id))];
}

export const getSalesAccountOptions = (businessId: string, userId: string, usedIds: readonly string[] = []) =>
  lineAccountOptions(listAccounts(businessId, userId).filter((account) => account.type === "income"), defaultLineAccountIds(businessId, userId).sales, usedIds);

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
  lineAccountOptions(listAccounts(businessId, userId).filter((account) => account.type === "expense"), defaultLineAccountIds(businessId, userId).purchase, usedIds);

/**
 * What a line of a purchase invoice or debit note can be booked on: the costs,
 * then under their group's name the assets, for what is bought to keep (a van,
 * a laptop). Stock adjustments and exchange losses are booked by the app
 * itself, so they are offered only where they are used already.
 */
export function getPurchaseAccountOptions(businessId: string, userId: string, usedIds: readonly string[] = []) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const forUse = accountsForUse(sqlite);
  const defaultId = defaultLineAccountIds(businessId, userId).purchase;
  const own = sqlite.prepare("SELECT inventory_adjustment_account_id, realized_fx_loss_account_id, unrealized_fx_account_id FROM business_accounting_settings WHERE id = 'default'").raw().get() as (string | null)[] | undefined;
  const bookedByApp = new Set(own);
  const groups = new Map(readAccountGroups(sqlite).map((group) => [group.id, group.name]));
  const fitting = listAccounts(businessId, userId).filter((account) => usedIds.includes(account.id) || account.id === defaultId || !bookedByApp.has(account.id))
    .filter((account) => accountFits("purchase_invoice", forUse.get(account.id)!));
  const costs = lineAccountOptions(fitting.filter((account) => account.type === "expense"), defaultId, usedIds);
  const assets = lineAccountOptions(fitting.filter((account) => account.type === "asset"), null, usedIds);
  return [
    ...costs.map(({ id, name }) => ({ id, name })),
    ...assets.map(({ id, name, groupId }) => ({ id, name, group: (groupId && groups.get(groupId)) || "Other" })),
  ] as { id: string; name: string; group?: string }[];
}

export function getAssetAccountOptions(businessId: string, userId: string) {
  return listAccounts(businessId, userId).filter(
    (account) => account.isActive && account.type === "asset",
  );
}

/** Every account with its ledger balance (posted entries), in chart order. `inUse`: why it can't be deleted. */
export function listAccountsWithBalances(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const inUse = accountsInUse(sqlite);
  const rows = sqlite
    .prepare(`
      SELECT a.id, a.name, a.type, a.subtype, a.is_system as isSystem, a.is_active as isActive,
             a.group_id as groupId, a.sort_order as sortOrder,
             COALESCE(SUM(CASE WHEN je.status = 'posted' THEN jl.debit_minor ELSE 0 END), 0) as debit_total,
             COALESCE(SUM(CASE WHEN je.status = 'posted' THEN jl.credit_minor ELSE 0 END), 0) as credit_total
      FROM accounts a
      LEFT JOIN journal_lines jl ON jl.account_id = a.id
      LEFT JOIN journal_entries je ON je.id = jl.journal_entry_id
      GROUP BY a.id
    `)
    .all() as {
      id: string;
      name: string;
      type: AccountType;
      subtype: AccountSubtype;
      isSystem: number;
      isActive: number;
      groupId: string | null;
      sortOrder: number;
      debit_total: number;
      credit_total: number;
    }[];

  return sortByChart(rows, readAccountGroups(sqlite)).map((r) => {
    const isDebitNormal = r.type === "asset" || r.type === "expense";
    const netBalanceMinor = isDebitNormal
      ? r.debit_total - r.credit_total
      : r.credit_total - r.debit_total;
    return {
      id: r.id,
      name: r.name,
      type: r.type,
      subtype: r.subtype,
      isSystem: isBuiltIn(r),
      isActive: Boolean(r.isActive),
      inUse: inUse.get(r.id) ?? null,
      groupId: r.groupId,
      sortOrder: r.sortOrder,
      balanceMinor: netBalanceMinor,
    };
  });
}
