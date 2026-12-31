import { accountUses } from "@/modules/accounting/services/account-visibility";
import { isSummaryAccountVisible } from "@/modules/reports/overview-summary";
import { BANK_AND_CASH } from "@/modules/banking/words";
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
  stillOnAccount,
  typeOfSection,
  type AccountSubtype,
  type AccountType,
  type ChartGroup,
} from "../chart-layout";
import { getBaseCurrency, idleExchangeAccounts } from "@/modules/currency/currency";
import { nameKey } from "@/lib/same-name";
import { accountNamed, insertAccountRow, isNameGivenFor, nextSortOrderInGroup, readAccountGroup, readAccountGroups } from "./account-group-service";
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

/** Why an account can't be made inactive yet, or null. */
function leftOnAccount(sqlite: Database.Database, account: { id: string; name: string; type: string }) {
  const balance = balanceOnAccount(sqlite, account.id);
  return stillOnAccount(account, account.type === "asset" ? balance : -balance, getBaseCurrency(sqlite).code);
}

/** The account under Accounts a ledger account belongs to: its name follows this one, and it is switched on, off and deleted there. */
const moneyAccountOf = (sqlite: Database.Database, accountId: string) =>
  sqlite.prepare("SELECT name, is_active AS isActive FROM bank_accounts WHERE ledger_account_id = ? AND is_owner = 0 ORDER BY is_active DESC, name LIMIT 1").get(accountId) as { name: string; isActive: number } | undefined;

const keptUnderAccounts = (name: string, accountName: string, verb: string) =>
  `${isNameGivenFor(name, accountName) ? `${accountName} is kept` : `${name} belongs to ${accountName}`} under ${BANK_AND_CASH}. ${verb} it there.`;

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
    const money = moneyAccountOf(sqlite, accountId);
    if (money && data.isActive !== Boolean(money.isActive)) throw new Error(keptUnderAccounts(current.name, money.name, data.isActive ? "Activate" : "Deactivate"));
    if (!money && current.isActive && !data.isActive && !builtIn) {
      const left = leftOnAccount(sqlite, current);
      if (left) throw new Error(left);
    }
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
      if (tables.has("bank_accounts") && sqlite.prepare("SELECT 1 FROM bank_accounts WHERE ledger_account_id = ? AND is_owner = 0 LIMIT 1").get(accountId)) {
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
    `).run(data.name, builtIn || money || data.isActive ? 1 : 0, next.type, next.subtype, group.id,
      moved ? nextSortOrderInGroup(sqlite, group.id) : current.sortOrder, new Date().toISOString(), accountId);
    if (money && isNameGivenFor(current.name, money.name)) sqlite.prepare("UPDATE bank_accounts SET name = ?, updated_at = ? WHERE ledger_account_id = ? AND name = ?").run(data.name, new Date().toISOString(), accountId, money.name);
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
  const uses = ACCOUNT_USAGE.flatMap(({ table, columns }, place) => (existingTables.has(table) ? columns.map((column) => `SELECT ${column} AS id, ${place} AS place FROM ${table}`) : []));
  const rows = sqlite.prepare(`SELECT id, MIN(place) AS place FROM (${uses.join(" UNION ")}) WHERE id IS NOT NULL GROUP BY id`).all() as { id: string; place: number }[];
  return new Map(rows.map(({ id, place }) => [id, ACCOUNT_USAGE[place].reason]));
}

export function deleteAccount(businessId: string, userId: string, accountId: string) {
  assertMutationPermission(businessId, userId, "accounting", "delete");
  const context = getBusinessDb(businessId, userId);
  let deletedAccountName = "";
  const run = context.sqlite.transaction(() => {
    const account = context.db.select().from(accounts).where(eq(accounts.id, accountId)).get();
    if (!account) throw new Error("Account not found.");
    const money = moneyAccountOf(context.sqlite, accountId);
    if (money) throw new Error(keptUnderAccounts(account.name, money.name, "Delete"));
    if (isBuiltIn(account)) throw new Error(`"${account.name}" is built into the app, so it cannot be deleted.`);
    deletedAccountName = account.name;

    const usage = accountsInUse(context.sqlite).get(accountId);
    if (usage) throw new Error(`${account.name} can't be deleted: ${usage}.${account.isActive ? ` ${leftOnAccount(context.sqlite, account) ?? "Make it inactive instead."}` : ""}`);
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

/** The accounts a form can offer, in chart order: all but the exchange accounts nobody needs while other currencies are off. */
export function offeredAccounts(businessId: string, userId: string, usedIds: readonly string[] = []) {
  const idle = idleExchangeAccounts(getBusinessDb(businessId, userId).sqlite);
  return listAccounts(businessId, userId).filter((account) => !idle.has(account.id) || usedIds.includes(account.id));
}

export const getSalesAccountOptions = (businessId: string, userId: string, usedIds: readonly string[] = []) =>
  lineAccountOptions(offeredAccounts(businessId, userId, usedIds).filter((account) => account.type === "income"), defaultLineAccountIds(businessId, userId).sales, usedIds);

export const getExpenseAccountOptions = (businessId: string, userId: string, usedIds: readonly string[] = []) =>
  lineAccountOptions(offeredAccounts(businessId, userId, usedIds).filter((account) => account.type === "expense"), defaultLineAccountIds(businessId, userId).purchase, usedIds);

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
  const groups = new Map(readAccountGroups(sqlite).map((group) => [group.id, group.name]));
  const fitting = listAccounts(businessId, userId)
    .filter((account) => accountFits("purchase_invoice", forUse.get(account.id)!) || (account.type === "expense" && usedIds.includes(account.id)));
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

/** Every account with its ledger balance up to today, and what the entries dated ahead add to it (`laterMinor`), in chart order. `moneyAccount`: it belongs to one under Accounts, which says whether it is active. */
export function listAccountsWithBalances(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const inUse = accountsInUse(sqlite);
  const idle = idleExchangeAccounts(sqlite);
  const visibilityOf = accountUses(sqlite);
  const rows = sqlite
    .prepare(`
      SELECT a.id, a.name, a.type, a.subtype, a.is_system as isSystem,
             COALESCE((SELECT MAX(ba.is_active) FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_owner = 0), a.is_active) as isActive,
             EXISTS (SELECT 1 FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_owner = 0) as moneyAccount,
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
      moneyAccount: number;
      groupId: string | null;
      sortOrder: number;
      balance: number;
      later: number;
    }[];

  return sortByChart(rows.filter((row) => !idle.has(row.id)), readAccountGroups(sqlite)).map((r) => {
    const sign = r.type === "asset" || r.type === "expense" ? 1 : -1;
    return {
      id: r.id,
      name: r.name,
      type: r.type,
      subtype: r.subtype,
      isSystem: isBuiltIn(r),
      isActive: Boolean(r.isActive),
      moneyAccount: Boolean(r.moneyAccount),
      inUse: inUse.get(r.id) ?? null,
      /** Built in for something this business doesn't use, and nothing was ever booked on it. */
      unused: !isSummaryAccountVisible({ ...visibilityOf({ id: r.id, subtype: r.subtype, is_system: r.isSystem }), isActive: true, amountMinor: r.balance || r.later }),
      groupId: r.groupId,
      sortOrder: r.sortOrder,
      balanceMinor: addMinor([sign * r.balance]),
      laterMinor: addMinor([sign * r.later]),
    };
  });
}
