import type Database from "better-sqlite3";
import { insertAccountRow } from "@/modules/accounting/services/account-group-service";
import { controlAccountKind } from "@/modules/accounting/services/opening-balances-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import type { PayMethod } from "../payroll-input";

/** The ledger accounts payroll itself keeps: what is owed to employees, and what they owe. */

export const PAYROLL_PAYABLE_ACCOUNT_ID = "acct-payroll-payable-2200";
const EMPLOYEE_ADVANCES_ACCOUNT_ID = "acct-employee-advances-1220";

/** Never an arbitrary account (it could be VAT or customers): the app's own one, made again when it is gone. */
function ownAccount(sqlite: Database.Database, id: string, name: string, type: "asset" | "liability") {
  const found = sqlite.prepare("SELECT id FROM accounts WHERE id = ?").get(id) as { id: string } | undefined;
  if (!found) insertAccountRow(sqlite, { id, name, type, subtype: type === "asset" ? "current_asset" : "current_liability", isSystem: true, orIgnore: true });
  return id;
}

export const payrollPayableAccountId = (sqlite: Database.Database) => ownAccount(sqlite, PAYROLL_PAYABLE_ACCOUNT_ID, "Payroll Payable", "liability");

/** Where new advances are owed: the account of the payslip item that takes them back. */
export function employeeAdvancesAccountId(sqlite: Database.Database) {
  const item = sqlite.prepare(`
    SELECT i.account_id AS id FROM payslip_items i INNER JOIN accounts a ON a.id = i.account_id AND a.is_active = 1 AND a.type = 'asset'
    WHERE i.kind = 'advance' LIMIT 1
  `).get() as { id: string } | undefined;
  return item?.id ?? ownAccount(sqlite, EMPLOYEE_ADVANCES_ACCOUNT_ID, "Employee Advances & Loans", "asset");
}

/** Every account advances are owed on: the current one, and those of advances given before it was changed. */
function advanceAccountIds(sqlite: Database.Database) {
  return new Set([EMPLOYEE_ADVANCES_ACCOUNT_ID, ...sqlite.prepare(`
    SELECT account_id FROM payslip_items WHERE kind = 'advance' UNION SELECT account_id FROM employee_advances WHERE document_status = 'posted'
  `).pluck().all() as string[]]);
}

/** Accounts a payslip line (one that takes back no advance) may not post to: each is kept by its own documents. */
export function assertPayslipAccounts(sqlite: Database.Database, accountIds: Iterable<string>, options: { advanceItem?: boolean } = {}) {
  const find = sqlite.prepare("SELECT name, subtype, is_active AS isActive FROM accounts WHERE id = ?");
  const advances = options.advanceItem ? new Set<string>() : advanceAccountIds(sqlite);
  for (const id of new Set(accountIds)) {
    const account = find.get(id) as { name: string; subtype: string; isActive: number } | undefined;
    if (!account) throw new Error("An account on a line is missing.");
    if (!account.isActive) throw new Error(`${account.name} is inactive. Choose another account.`);
    if (account.subtype === "bank" || account.subtype === "cash" || id === PAYROLL_PAYABLE_ACCOUNT_ID || controlAccountKind(sqlite, id)) {
      throw new Error(`${account.name} can't be used on a payslip. Choose an expense, income or liability account.`);
    }
    if (advances.has(id)) throw new Error(`${account.name} holds what employees owe. Record the advance under HR & payroll > Advances, then take it back on the payslip.`);
  }
}

export type PayrollBankAccount = { id: string; name: string; isCash: boolean };

/** Salaries are in the business's own currency, so only accounts kept in it can pay them. */
export function listPayrollBankAccounts(sqlite: Database.Database, include?: string | null): PayrollBankAccount[] {
  return (sqlite.prepare(`
    SELECT ba.id, ba.name, ba.is_cash_account AS isCash FROM bank_accounts ba
    INNER JOIN accounts a ON a.id = ba.ledger_account_id
    WHERE ba.currency_code = ? AND ((ba.is_active = 1 AND a.is_active = 1) OR ba.id = ?)
    ORDER BY ba.is_cash_account, ba.name COLLATE NOCASE
  `).all(getBaseCurrency(sqlite).code, include ?? "") as { id: string; name: string; isCash: number }[]).map((row) => ({ ...row, isCash: Boolean(row.isCash) }));
}

/**
 * The account a form starts with, "" when there is a choice to make: the one
 * used last, else the only one of the right kind. WPS and transfers leave from
 * a bank account, never from the cash box.
 */
export function startAccount(accounts: readonly PayrollBankAccount[], method: PayMethod, last?: string | null) {
  const used = accounts.find((account) => account.id === last && (method === "cash" || !account.isCash));
  if (used) return used.id;
  const ofKind = accounts.filter((account) => account.isCash === (method === "cash"));
  if (ofKind.length === 1) return ofKind[0].id;
  // Cash is taken out of the bank where there is no cash box.
  return method === "cash" && accounts.length === 1 ? accounts[0].id : "";
}

/** The ledger account behind a bank or cash account that payroll may use. */
export function payrollBankLedger(sqlite: Database.Database, bankAccountId: string) {
  const bank = sqlite.prepare(`
    SELECT ba.name, ba.currency_code AS currency, ba.ledger_account_id AS ledgerId, ba.is_active AS isActive, a.is_active AS ledgerActive
    FROM bank_accounts ba INNER JOIN accounts a ON a.id = ba.ledger_account_id WHERE ba.id = ?
  `).get(bankAccountId) as { name: string; currency: string; ledgerId: string; isActive: number; ledgerActive: number } | undefined;
  if (!bank || !bank.isActive || !bank.ledgerActive) throw new Error("Choose an active bank or cash account.");
  const base = getBaseCurrency(sqlite).code;
  if (bank.currency !== base) throw new Error(`${bank.name} is kept in ${bank.currency}. Salaries are paid from an account in ${base}.`);
  return { id: bank.ledgerId, name: bank.name };
}

/** The accounts a payslip line can post to, in chart order of name; for payslip items also the one of the advance item. */
export function listPayslipAccounts(sqlite: Database.Database, options: { forItems?: boolean } = {}) {
  const advances = options.forItems ? new Set<string>() : advanceAccountIds(sqlite);
  return (sqlite.prepare(`
    SELECT a.id, a.name FROM accounts a INNER JOIN business_accounting_settings s ON s.id = 'default'
    WHERE a.is_active = 1 AND a.id <> ? AND a.subtype NOT IN ('bank', 'cash', 'accounts_receivable', 'accounts_payable')
      AND a.id IS NOT s.accounts_receivable_account_id AND a.id IS NOT s.accounts_payable_account_id
    ORDER BY a.type = 'expense' DESC, a.name COLLATE NOCASE
  `).all(PAYROLL_PAYABLE_ACCOUNT_ID) as { id: string; name: string }[]).filter((account) => !advances.has(account.id));
}
