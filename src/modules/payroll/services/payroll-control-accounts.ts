import type Database from "better-sqlite3";
import { formatDate, formatMoney } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import { periodLabel } from "../payroll-periods";
import { advanceRecoveredSql } from "./payroll-sql";

/**
 * Payroll Payable and the employee advances account are kept by payroll once
 * it is used: their balance is the sum of unpaid payslips and open advances.
 * Anything posted to them from elsewhere would leave a payslip unpaid that was
 * paid, so it is refused with where to go instead. A business that runs no
 * payslips here can use both freely.
 */
const PAYROLL_PAYABLE = "acct-payroll-payable-2200";

const creditBalance = (sqlite: Database.Database, accountId: string) => sqlite.prepare("SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) FROM journal_lines jl WHERE jl.account_id = ?").pluck().get(accountId) as number;
/** What posted payslips are still owed. */
const payslipsDue = (sqlite: Database.Database) => sqlite.prepare(`
  SELECT COALESCE(SUM(p.net_amount_minor - p.settled_minor), 0) - COALESCE((
    SELECT SUM(l.amount_minor) FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status = 'posted'), 0)
  FROM payslips p WHERE p.document_status = 'posted'
`).pluck().get() as number;

/**
 * Salaries owed from before the books, entered as an opening balance before
 * payslips were made here: no payslip stands for them, so nothing can pay them.
 * The way out: the same amount as payslips of that month instead.
 */
function salariesInOpening(sqlite: Database.Database): string | null {
  const opening = sqlite.prepare(`
    SELECT je.date, SUM(jl.credit_minor - jl.debit_minor) AS amountMinor FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id AND jl.account_id = ?
    WHERE je.source_type = 'opening_balance' AND je.source_id = 'default' AND je.status = 'posted' GROUP BY je.id
  `).get(PAYROLL_PAYABLE) as { date: string; amountMinor: number } | undefined;
  if (!opening) return null;
  // Part of it may be paid already, by an entry from before the first payslip.
  const amountMinor = Math.min(opening.amountMinor, creditBalance(sqlite, PAYROLL_PAYABLE) - payslipsDue(sqlite));
  if (amountMinor <= 0) return null;
  const currency = getBaseCurrency(sqlite);
  return `${formatMoney(amountMinor, currency.code, currency.minor_unit)} of it is from your opening balances. Take it out there and make the payslips of ${periodLabel(opening.date.slice(0, 7))} instead, dated ${formatDate(opening.date)}.`;
}

export function payrollAccountHint(sqlite: Database.Database, accountId: string): string | null {
  if (accountId === PAYROLL_PAYABLE && sqlite.prepare("SELECT 1 FROM payslips WHERE document_status = 'posted' LIMIT 1").get()) {
    return ["Pay salaries under HR & payroll > Salary payments, so the payslips show as paid.", salariesInOpening(sqlite)].filter(Boolean).join(" ");
  }
  if (sqlite.prepare("SELECT 1 FROM employee_advances WHERE account_id = ? AND document_status = 'posted' LIMIT 1").get(accountId)) {
    return "Record it under HR & payroll > Advances, so the employee's balance is right.";
  }
  return null;
}

/** The same accounts all at once, for lists. */
export function payrollHeldAccountIds(sqlite: Database.Database): Set<string> {
  return new Set(sqlite.prepare(`
    SELECT ? WHERE EXISTS (SELECT 1 FROM payslips WHERE document_status = 'posted')
    UNION SELECT account_id FROM employee_advances WHERE document_status = 'posted'
  `).pluck().all(PAYROLL_PAYABLE) as string[]);
}

/** Refuses the first account payroll keeps, naming it. */
export function assertNotPayrollAccount(sqlite: Database.Database, accountIds: Iterable<string>) {
  for (const id of new Set(accountIds)) {
    const hint = payrollAccountHint(sqlite, id);
    if (!hint) continue;
    const { name } = sqlite.prepare("SELECT name FROM accounts WHERE id = ?").get(id) as { name: string };
    throw new Error(`${name} is kept by payroll. ${hint}`);
  }
}

/**
 * An entry from before payroll kept these accounts was voided. Salaries it had
 * paid are owed again: the payslips it settled go back to unpaid, newest
 * first. A loan it had booked can't go while an advance stands on it.
 */
export function afterOldEntryVoided(sqlite: Database.Database, reversal: { sourceType: string; sourceId: string }) {
  const changed = new Map((sqlite.prepare(`
    SELECT jl.account_id AS id, SUM(jl.credit_minor - jl.debit_minor) AS credit FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.source_type = ? AND je.source_id = ? GROUP BY jl.account_id
  `).all(reversal.sourceType, reversal.sourceId) as { id: string; credit: number }[]).map((row) => [row.id, row.credit]));
  let more = Math.min(changed.get(PAYROLL_PAYABLE) ?? 0, creditBalance(sqlite, PAYROLL_PAYABLE) - payslipsDue(sqlite));
  for (const { id, settled } of sqlite.prepare("SELECT id, settled_minor AS settled FROM payslips WHERE settled_minor > 0 AND document_status = 'posted' ORDER BY period DESC, date DESC, rowid DESC").all() as { id: string; settled: number }[]) {
    if (more <= 0) break;
    const back = Math.min(settled, more);
    more -= back;
    sqlite.prepare("UPDATE payslips SET settled_minor = settled_minor - ? WHERE id = ?").run(back, id);
  }
  for (const { accountId, open } of sqlite.prepare(`
    SELECT a.account_id AS accountId, SUM(a.amount_minor - ${advanceRecoveredSql("a")}) AS open FROM employee_advances a WHERE a.document_status = 'posted' GROUP BY a.account_id
  `).all() as { accountId: string; open: number }[]) {
    if ((changed.get(accountId) ?? 0) > 0 && -creditBalance(sqlite, accountId) < open) throw new Error("This entry booked money that is now an advance under HR & payroll > Advances. Void that advance first.");
  }
}
