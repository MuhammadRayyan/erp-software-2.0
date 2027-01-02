import { countLabel } from "@/core/format";
import { periodLabel } from "./payroll-periods";
import type { PaidTooMuch } from "./services/corrections";

/** What a payslip paid for days after the last working day, in the words of every screen that says it (browser-safe). */
export function paidTooMuchText({ number, period, paidDays, days, amountMinor, dueMinor, isPaid }: PaidTooMuch, money: (minor: number) => string) {
  const what = days > 0 ? `${number} paid ${countLabel(paidDays, "day")}, employed for ${days}: ${money(amountMinor)} too much.` : `${number} pays ${periodLabel(period)}, after the last working day: ${money(amountMinor)} too much.`;
  // Not worked at all, and paid out: nothing is left to correct it to.
  return isPaid && dueMinor > 0 ? `${what} It should pay ${money(dueMinor)}.` : what;
}
