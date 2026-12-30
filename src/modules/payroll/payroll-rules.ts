/**
 * UAE payroll limits the screens point out (checked 27 Dec 2026). None is
 * enforced: a lawful exception is the employer's to judge. By itself the app
 * keeps to the first two, and whoever makes the payslip can change it.
 *  - Article 25(1)(b): what was paid too much may be taken back, at most a
 *    fifth of the wage at a time (read 30 Dec 2026). A final payslip is free
 *    of it (Executive Regulation, Article 29).
 *  - Labour Law (Federal Decree-Law 33 of 2021), Article 25(2): all deductions
 *    together may not pass half of the wage. A loan needs written consent and
 *    carries no interest (25(1)(a)).
 *  - Ministerial Resolution 340 of 2026 (from 1 June 2026): the wage of a month
 *    is due on the 1st of the next one, and WPS counts a worker as paid from
 *    85% of the wage.
 *  - Labour Law, Article 53: wages and everything else due are paid within 14
 *    days from the end of the contract (read 29 Dec 2026 in MoHRE's text with
 *    the amendments of 2024, mohre.gov.ae/assets/download/3bde4984; the text of
 *    the amendment announced on 17 Dec 2026 was not published there yet).
 */
import { addDaysIso } from "@/core/dates";
import { roundMinorRatio } from "@/modules/accounting/calculations/money";
import { shiftPeriod } from "./payroll-periods";

export const MAX_DEDUCTION_SHARE = 50;
export const MAX_TAKE_BACK_SHARE = 20;
export const WPS_PAID_SHARE = 85;

/** The most of a month's wage that comes off by itself for money paid too much before. */
export const takeBackLimit = (wageMinor: number) => Math.max(0, Math.floor((wageMinor * MAX_TAKE_BACK_SHARE) / 100));

/** The day the wages of a month are due. */
export const wagesDueOn = (period: string) => `${shiftPeriod(period, 1)}-01`;

/** The day everything has to be paid to somebody who left. */
export const finalPayDueOn = (lastDay: string) => addDaysIso(lastDay, 14);

/**
 * The wage earned (pay less unpaid leave, which was never earned; end-of-service
 * gratuity counted apart as well) and what is deducted from it: also what an
 * earlier month than `period`, the payslip's own, paid too much: this one was worked.
 */
export function wageOf(lines: readonly { type: string; itemKind: string | null; amountMinor: number; correctsPeriod?: string | null }[], period?: string) {
  const sum = (matches: (line: (typeof lines)[number]) => boolean) => lines.reduce((total, line) => (matches(line) ? total + line.amountMinor : total), 0);
  const unpaid = sum((line) => line.type === "deduction" && line.itemKind === "unpaid_leave" && (!line.correctsPeriod || line.correctsPeriod === period));
  const gratuityMinor = sum((line) => line.type === "earnings" && line.itemKind === "gratuity");
  return { wageMinor: sum((line) => line.type === "earnings") - unpaid, gratuityMinor, deductionsMinor: sum((line) => line.type === "deduction") - unpaid };
}

/** An employee's pay as unpaid leave is taken from it. */
export type LeavePay = {
  /** A normal month's pay. */
  monthlyMinor: number;
  /** What this month pays, less than that for someone who joined or left in it. */
  payMinor: number;
  /** The days of the month they were employed. */
  days: number;
};

/**
 * What days of unpaid leave take off: a thirtieth of a normal month each
 * (Labour Law, Article 67), and exactly the month's pay when none of it was
 * worked, however many days the month has.
 */
export function unpaidLeaveMinor({ monthlyMinor, payMinor, days }: LeavePay, unpaidDays: number) {
  if (unpaidDays >= days) return payMinor;
  // Days have two decimals at most, so this stays a whole number.
  return Math.min(payMinor, Math.round((monthlyMinor * Math.round(unpaidDays * 100)) / 3_000));
}

/** Unused leave paid out: a thirtieth of the basic salary a day (Labour Law, Article 29). */
export const leaveSalaryMinor = (basicMinor: number, days: number) => roundMinorRatio(BigInt(Math.round(days * 100)) * BigInt(basicMinor), 3_000n);

/** What to point out about a payslip's deductions, or null. */
export function deductionNote({ wageMinor, gratuityMinor = 0, deductionsMinor }: { wageMinor: number; gratuityMinor?: number; deductionsMinor: number }, payMethod: string | null | undefined): string | null {
  if (wageMinor <= 0 || deductionsMinor <= 0) return null;
  if (deductionsMinor * 100 > wageMinor * MAX_DEDUCTION_SHARE) return "The deductions are more than half of the pay, the most the Labour Law allows.";
  // What someone owes may be taken from their gratuity (Executive Regulation, Article 29), and WPS counts the wage alone.
  const wage = wageMinor - gratuityMinor;
  if (payMethod === "wps" && Math.min(wage, wageMinor - deductionsMinor) * 100 < wage * WPS_PAID_SHARE) return `Less than ${WPS_PAID_SHARE}% of the pay is left. WPS may not count this salary as paid in full.`;
  return null;
}
