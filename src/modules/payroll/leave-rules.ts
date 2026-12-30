import type { LeaveType } from "./payroll-input";
import { leaveDaysBetween, type LeaveEntry } from "./leave-balance";
import { periodEnd, shiftPeriod } from "./payroll-periods";

/**
 * What UAE law gives for each kind of leave (browser-safe): Federal Decree-Law
 * 33 of 2021 with its amendments, Articles 29 to 33, in MOHRE's English text
 * (read 30 Dec 2026). The app says it and deducts nothing by itself: paying
 * more is allowed.
 */
export const LEAVE_HELP: Record<LeaveType, string> = {
  annual: "30 calendar days a year, 2 a month between 6 and 12 months of service.",
  sick: "After probation up to 90 days a year: 15 at full pay, 30 at half pay, 45 unpaid.",
  unpaid: "Comes off the pay of its month, or off the next payslips when that month is posted.",
  maternity: "60 days: 45 at full pay, 15 at half pay.",
  parental: "5 working days within 6 months of the birth.",
  bereavement: "5 days for husband or wife, 3 for parent, child, brother, sister, grandparent or grandchild.",
  study: "10 working days a year after two years of service.",
  other: "Paid like working days.",
};

export const MATERNITY_DAYS = 60;

type Step = readonly [days: number, pay: string];
/** Days in turn, and what is left over. */
const SICK: readonly Step[] = [[15, "at full pay"], [30, "at half pay"], [Infinity, "unpaid"]];
const MATERNITY: readonly Step[] = [[45, "at full pay"], [15, "at half pay"], [Infinity, "beyond the law"]];

function byLaw(days: number, steps: readonly Step[]) {
  let left = days;
  return steps.flatMap(([most, pay]) => {
    const part = Math.min(left, most);
    left -= part;
    return part > 0 ? [`${part} ${pay}`] : [];
  }).join(", ");
}

const daysUntil = (leave: readonly LeaveEntry[], from: string | null, until: string | null) => leave.reduce((days, entry) => days + leaveDaysBetween(entry, from, until), 0) / 1_000_000;
const sickText = (year: string, days: number) => `Sick days in ${year}: ${days}. By law ${byLaw(days, SICK)}.`;
const maternityText = (days: number) => `Maternity leave: ${days} days. By law ${byLaw(days, MATERNITY)}.`;

/** The sick days of a calendar year, and a maternity leave of it that is not at full pay to its end. */
export function leaveNotes(entries: readonly (LeaveEntry & { toDate: string })[], year: string): string[] {
  const sick = daysUntil(entries.filter((entry) => entry.type === "sick"), `${year}-01-01`, `${year}-12-31`);
  const maternity = entries.filter((entry) => entry.type === "maternity" && entry.fromDate <= `${year}-12-31` && entry.toDate >= `${year}-01-01`).map((entry) => entry.daysMicros / 1_000_000);
  return [...(sick > 0 ? [sickText(year, sick)] : []), ...maternity.filter((days) => days > MATERNITY[0][0]).map(maternityText)];
}

/** The same for a month's pay: said when days of that month are at half pay or unpaid by law. */
export function monthLeaveNote(entries: readonly LeaveEntry[], period: string): string | null {
  const [year, end, before] = [period.slice(0, 4), periodEnd(period), periodEnd(shiftPeriod(period, -1))];
  /** Whether days beyond those at full pay fall in the month. */
  const isCut = (days: number, daysBefore: number, [fullPay]: Step) => days > Math.max(daysBefore, fullPay);
  const sick = entries.filter((entry) => entry.type === "sick");
  const [sickDays, sickBefore] = [end, before].map((until) => (until < `${year}-01-01` ? 0 : daysUntil(sick, `${year}-01-01`, until)));
  const maternity = entries.filter((entry) => entry.type === "maternity" && isCut(daysUntil([entry], null, end), daysUntil([entry], null, before), MATERNITY[0]));
  return [...(isCut(sickDays, sickBefore, SICK[0]) ? [sickText(year, sickDays)] : []), ...maternity.map((entry) => maternityText(entry.daysMicros / 1_000_000))].join(" ") || null;
}
