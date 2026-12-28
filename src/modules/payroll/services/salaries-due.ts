import type Database from "better-sqlite3";
import { wagesDueOn } from "../payroll-rules";
import { PAYROLL_PAYABLE_ACCOUNT_ID } from "./payroll-accounts";

/**
 * Salaries still to be paid on a date, by month (no names, no single pay), for
 * reports. Never more than the ledger owes on that date.
 */
export function salariesDueByMonth(sqlite: Database.Database, asOfDate: string, options: { includeFutureDated?: boolean } = {}): { period: string; dueOn: string; amountMinor: number }[] {
  const until = options.includeFutureDated ? "9999-12-31" : asOfDate;
  const months = sqlite.prepare(`
    SELECT period, SUM(amount) AS amountMinor FROM (
      SELECT p.period, p.net_amount_minor - p.settled_minor AS amount FROM payslips p WHERE p.document_status = 'posted' AND p.date <= @until
      UNION ALL
      SELECT p.period, -l.amount_minor FROM salary_payment_lines l
      INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status = 'posted' AND sp.date <= @until
      INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status = 'posted' AND p.date <= @until
    ) GROUP BY period HAVING amountMinor > 0 ORDER BY period DESC
  `).all({ until }) as { period: string; amountMinor: number }[];
  if (!months.length) return [];
  let owed = (sqlite.prepare(`
    SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) AS owed FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.date <= ? WHERE jl.account_id = ?
  `).get(until, PAYROLL_PAYABLE_ACCOUNT_ID) as { owed: number }).owed;
  return months.flatMap(({ period, amountMinor }) => {
    const due = Math.min(amountMinor, Math.max(owed, 0));
    owed -= due;
    return due ? [{ period, dueOn: wagesDueOn(period), amountMinor: due }] : [];
  });
}

/**
 * For payslips brought in with the entries that paid them (an import): what
 * Payroll Payable still owes is the newest ones, the rest were paid.
 */
export function settlePayslipsFromLedger(sqlite: Database.Database) {
  let { owed } = sqlite.prepare("SELECT COALESCE(SUM(credit_minor - debit_minor), 0) AS owed FROM journal_lines WHERE account_id = ?").get(PAYROLL_PAYABLE_ACCOUNT_ID) as { owed: number };
  const settle = sqlite.prepare("UPDATE payslips SET settled_minor = ? WHERE id = ?");
  for (const { id, net } of sqlite.prepare("SELECT id, net_amount_minor AS net FROM payslips WHERE document_status = 'posted' ORDER BY period DESC, date DESC, rowid DESC").all() as { id: string; net: number }[]) {
    const unpaid = Math.min(net, Math.max(owed, 0));
    owed -= unpaid;
    if (net > unpaid) settle.run(net - unpaid, id);
  }
}
