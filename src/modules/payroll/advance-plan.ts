import { isPeriod, periodLabel, shiftPeriod } from "./payroll-periods";

/** The latest of some months, "" when there is none (browser-safe). */
export const latestPeriod = (...periods: (string | undefined)[]) => periods.filter(isPeriod).sort().at(-1) ?? "";

/**
 * What will happen to an advance, in a sentence: "5 months, December 2026 to
 * April 2027." Empty while there is nothing to say yet. `recoveredMinor` is
 * what was already deducted or repaid of an advance being edited.
 */
export function deductionPlan({ amountMinor, recoveredMinor = 0, monthlyMinor, from, leavingDate, money }: {
  amountMinor: number;
  recoveredMinor?: number;
  /** 0 for all of it at once. */
  monthlyMinor: number;
  /** The month of the first deduction still to come. */
  from: string;
  /** Of somebody leaving: the final payslip takes back what is left by then. */
  leavingDate?: string | null;
  money: (minor: number) => string;
}) {
  const left = amountMinor - recoveredMinor;
  if (left <= 0 || !isPeriod(from)) return "";
  const months = monthlyMinor > 0 ? Math.ceil(left / monthlyMinor) : 1;
  // Half-typed amounts ("1" on the way to "100") would ask for a lifetime.
  if (months >= 600) return "";
  const leaving = leavingDate?.slice(0, 7);
  if (leaving && shiftPeriod(from, months - 1) >= leaving) {
    const plan = from >= leaving ? "All of it from the final payslip." : `${periodLabel(from)}${from < shiftPeriod(leaving, -1) ? ` to ${periodLabel(shiftPeriod(leaving, -1))}` : ""}, the rest from the final payslip.`;
    return recoveredMinor ? `${money(left)} left. ${plan}` : plan;
  }
  const last = left - monthlyMinor * (months - 1);
  const plan = months === 1
    ? `${recoveredMinor ? "all" : "All"} of it from the ${periodLabel(from)} salary.`
    : `${months} months, ${periodLabel(from)} to ${periodLabel(shiftPeriod(from, months - 1))}.${last === monthlyMinor ? "" : ` The last one is ${money(last)}.`}`;
  return recoveredMinor ? `${money(left)} left: ${plan}` : plan;
}
