import { BANK_AND_CASH } from "@/modules/banking/words";
import type Database from "better-sqlite3";
import { getBaseCurrency } from "@/modules/currency/currency";

/**
 * The accounts money is paid from and into: those under Accounts. Receipts,
 * supplier payments and refunds name one by its ledger account (`ledgerId`),
 * everything else by its own id. `currencyCode`: null in the business's own currency.
 */
export type MoneyAccount = { id: string; ledgerId: string; name: string; isCash: boolean; currencyCode: string | null };

/**
 * "Owner's own money": paid or kept by the owner, so it goes on the owner's
 * equity instead of a bank or cash account. The last choice of receipts,
 * supplier payments, expenses and other income; nothing else offers it.
 */
export function ownerMoney(sqlite: Database.Database): MoneyAccount[] {
  return (sqlite.prepare("SELECT id, ledger_account_id AS ledgerId, name FROM bank_accounts WHERE is_owner = 1").all() as { id: string; ledgerId: string; name: string }[])
    .map((row) => ({ ...row, isCash: false, currencyCode: null }));
}

/**
 * The one list behind every "Paid from" and "Paid into": active accounts, banks
 * before cash, those in another currency last. `kept`: the accounts
 * (either id) of the record being edited, which stay on it although inactive now.
 */
export function moneyAccounts(sqlite: Database.Database, ...kept: (string | null | undefined)[]): MoneyAccount[] {
  const base = getBaseCurrency(sqlite).code;
  return (sqlite.prepare(`
    SELECT id, ledger_account_id AS ledgerId, name, is_cash_account AS isCash, currency_code AS currencyCode FROM bank_accounts
    WHERE is_owner = 0 AND (is_active = 1 OR id IN (SELECT value FROM json_each(@kept)) OR ledger_account_id IN (SELECT value FROM json_each(@kept)))
    ORDER BY currency_code <> @base, is_cash_account, name COLLATE NOCASE, id
  `).all({ base, kept: JSON.stringify(kept.filter(Boolean)) }) as { id: string; ledgerId: string; name: string; isCash: number; currencyCode: string }[])
    .map((row) => ({ ...row, isCash: Boolean(row.isCash), currencyCode: row.currencyCode === base ? null : row.currencyCode }));
}

/** The same list for receipts, supplier payments and refunds, by ledger account. `owner`: with the owner's own money, which refunds don't take. */
export function settlementAccounts(sqlite: Database.Database, kept?: string | null, owner = false) {
  // Two accounts on one ledger account (imported books) are one choice there.
  return [...Map.groupBy([...moneyAccounts(sqlite, kept), ...(owner ? ownerMoney(sqlite) : [])], (account) => account.ledgerId)]
    .map(([id, accounts]) => ({ id, name: accounts.map((account) => account.name).join(" / "), currencyCode: accounts[0].currencyCode }));
}

/** An account in the business's own currency takes money of any currency, a foreign one only its own. */
export const takesCurrency = (account: Pick<MoneyAccount, "currencyCode">, currencyCode: string) => !account.currencyCode || account.currencyCode === currencyCode;

/** Kinds of money, each with where its accounts were used before, newest last. */
const USED = {
  receipt: "SELECT bank_account_id AS used, rowid AS place FROM receipts WHERE document_status <> 'void'",
  supplier_payment: "SELECT bank_account_id AS used, rowid AS place FROM supplier_payments WHERE document_status <> 'void'",
  customer_refund: "SELECT bank_account_id AS used, rowid AS place FROM customer_refunds WHERE document_status <> 'void'",
  supplier_refund: "SELECT bank_account_id AS used, rowid AS place FROM supplier_refunds WHERE document_status <> 'void'",
  money_in: "SELECT bank_account_id AS used, rowid AS place FROM bank_transactions WHERE document_status <> 'void' AND type = 'money_in'",
  money_out: "SELECT bank_account_id AS used, rowid AS place FROM bank_transactions WHERE document_status <> 'void' AND type = 'money_out'",
  cheque_received: "SELECT bank_account_id AS used, rowid AS place FROM post_dated_cheques WHERE status <> 'cancelled' AND direction = 'receivable'",
  cheque_issued: "SELECT bank_account_id AS used, rowid AS place FROM post_dated_cheques WHERE status <> 'cancelled' AND direction = 'payable'",
  transfer: "SELECT from_bank_account_id AS used, rowid AS place FROM bank_transfers WHERE document_status <> 'void'",
  advance_repayment: "SELECT bank_account_id AS used, rowid AS place FROM employee_advance_repayments WHERE document_status <> 'void'",
} as const;
export type MoneyKind = keyof typeof USED;
const OWNER_KINDS = new Set<MoneyKind>(["receipt", "supplier_payment", "money_in", "money_out"]);

/**
 * The account a form starts with: the one the page came from (`from`, either
 * id), else the one used last for this kind of money, else the business's main
 * bank account. Never one in another currency than `currencyCode` (its own
 * currency when the form doesn't say); none, when only such are left.
 */
export function startingAccount(sqlite: Database.Database, kind: MoneyKind, options: { from?: string | null; currencyCode?: string; accounts?: readonly MoneyAccount[] } = {}): MoneyAccount | undefined {
  const accounts = options.accounts ?? moneyAccounts(sqlite);
  const isId = (id: string | null | undefined) => (account: MoneyAccount) => Boolean(id) && (account.id === id || account.ledgerId === id);
  const asked = accounts.find(isId(options.from)) ?? (OWNER_KINDS.has(kind) && options.from ? ownerMoney(sqlite).find(isId(options.from)) : undefined);
  if (asked && (!options.currencyCode || takesCurrency(asked, options.currencyCode))) return asked;
  // Euros go into the euro account where there is one.
  const own = accounts.filter((account) => account.currencyCode && account.currencyCode === options.currencyCode);
  const fitting = own.length ? own : accounts.filter((account) => !account.currencyCode);
  if (fitting.length < 2) return fitting[0];
  const last = sqlite.prepare(`
    SELECT used FROM (${USED[kind]}) WHERE used IN (SELECT value FROM json_each(?)) ORDER BY place DESC LIMIT 1
  `).pluck().get(JSON.stringify(fitting.flatMap((account) => [account.id, account.ledgerId]))) as string | undefined;
  const main = sqlite.prepare("SELECT default_bank_account_id FROM business_accounting_settings WHERE id = 'default'").pluck().get() as string | null | undefined;
  return fitting.find(isId(last)) ?? fitting.find(isId(main)) ?? fitting[0];
}

/**
 * Refuses new money on a ledger account that is no active account under
 * Accounts. `kept`: the ledger account a posted document has now, which it
 * keeps when something else on it is changed.
 */
export function assertTakesMoney(sqlite: Database.Database, ledgerId: string, kept?: string | null) {
  if (ledgerId === kept) return;
  const accounts = sqlite.prepare("SELECT name, is_active AS isActive FROM bank_accounts WHERE ledger_account_id = ?").all(ledgerId) as { name: string; isActive: number }[];
  if (accounts.some((account) => account.isActive)) return;
  throw new Error(accounts.length ? `${accounts[0].name} is inactive. Choose another account, or activate it under ${BANK_AND_CASH}.` : `Choose an account from ${BANK_AND_CASH}.`);
}
