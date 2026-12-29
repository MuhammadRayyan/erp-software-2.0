import { addDaysIso } from "@/core/dates";
import { formatDate } from "@/core/format";

/** Salary months, written "2026-12" (browser-safe). */
const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;
const MONTH_NAMES = ["January", "February", "March", "April", "May", "June", "July", "August", "September", "October", "November", "December"];

export const isPeriod = (value: string | null | undefined): value is string => PERIOD.test(value ?? "");

function partsOf(period: string) {
  const match = PERIOD.exec(period);
  if (!match) throw new Error("Choose a month.");
  return { year: Number(match[1]), month: Number(match[2]) };
}

/** "2026-12" → "December 2026". Anything else comes back as it is. */
export function periodLabel(period: string) {
  if (!isPeriod(period)) return period;
  const { year, month } = partsOf(period);
  return `${MONTH_NAMES[month - 1]} ${year}`;
}

/**
 * The one month a text names: "December 2026", "Salary Sept. 2026", "2026-12",
 * "12/2026", "01/12/2026 - 31/12/2026". Null when it names none, or two.
 */
export function periodFromText(text: string | null | undefined) {
  const found = new Set<string>();
  const add = (year: string, month: number) => { if (month >= 1 && month <= 12) found.add(`${year}-${String(month).padStart(2, "0")}`); };
  const value = text ?? "";
  for (const [, word, year] of value.matchAll(/([a-z]{3,9})[\s.,/'-]*(20\d{2})(?!\d)/gi)) {
    add(year, MONTH_NAMES.findIndex((name) => name.toLowerCase().startsWith(word.toLowerCase()) || (word.toLowerCase() === "sept" && name === "September")) + 1);
  }
  for (const [, year, month] of value.matchAll(/(?<!\d)(20\d{2})[-/.](\d{1,2})(?!\d)/g)) add(year, Number(month));
  for (const [, month, year] of value.matchAll(/(?<!\d)(\d{1,2})[-/.](20\d{2})(?!\d)/g)) add(year, Number(month));
  return found.size === 1 ? [...found][0] : null;
}

/** Whether a text is only a month, so the month says all it did. */
export const isOnlyAMonth = (text: string) => /^(\w+\.?[\s,-]*\d{4}|\d{4}[-/.]\d{1,2}|\d{1,2}[-/.]\d{4})$/.test(text.trim()) && periodFromText(text) !== null;

export const monthName = (month: number) => MONTH_NAMES[month - 1];
export const periodStart = (period: string) => `${period}-01`;

export function daysInPeriod(period: string) {
  const { year, month } = partsOf(period);
  return new Date(Date.UTC(year, month, 0)).getUTCDate();
}

/** The last day of the month: gratuity set aside takes it as its date. */
export const periodEnd = (period: string) => `${period}-${String(daysInPeriod(period)).padStart(2, "0")}`;

export function shiftPeriod(period: string, months: number) {
  const { year, month } = partsOf(period);
  const index = year * 12 + (month - 1) + months;
  return `${Math.floor(index / 12)}-${String((index % 12) + 1).padStart(2, "0")}`;
}

/**
 * How many days of the month the employee was employed, joining and leaving
 * days included; null for the whole month.
 */
export function daysEmployed(period: string, joiningDate: string | null, leavingDate: string | null) {
  const first = periodStart(period);
  const last = periodEnd(period);
  const from = joiningDate && joiningDate > first ? joiningDate : first;
  const to = leavingDate && leavingDate < last ? leavingDate : last;
  if (from === first && to === last) return null;
  if (from > to) return 0;
  return Number(to.slice(8, 10)) - Number(from.slice(8, 10)) + 1;
}

/** The same as a number: every day of the month for the whole of it. */
export const employedDays = (period: string, joiningDate: string | null, leavingDate: string | null) => daysEmployed(period, joiningDate, leavingDate) ?? daysInPeriod(period);

/** The date itself, or when it is in the closed period (`lockDate` and before) today, or the first open day after today: as `openDateFor` does on the server. */
export const openDate = (date: string, today: string, lockDate: string | null | undefined) => (!lockDate || date > lockDate ? date : today > lockDate ? today : addDaysIso(lockDate, 1));

/** Said beside a date that is in the closed period, before anything else is typed. */
export const closedDateText = (date: string, lockDate: string | null | undefined) => (lockDate && date && date <= lockDate ? `Choose a date after ${formatDate(lockDate)}.` : undefined);

/**
 * The date offered for the payslips of a month: today while the month is
 * running, so that salaries paid before its end are a cost the same day, else
 * its last day. `notBefore`: an advance they take back was given then.
 */
export function payslipDate(period: string, today: string, notBefore = "") {
  const last = periodEnd(period);
  if (!today.startsWith(period)) return last;
  return notBefore > today ? (notBefore < last ? notBefore : last) : today;
}
