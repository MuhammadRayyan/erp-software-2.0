/**
 * The days a report counts and what it is compared with: one set of rules for
 * the screen, the PDF, the CSV and the windows behind the amounts.
 */
import { addDaysIso, addMonthsIso, daysBetweenIso, validIsoDate } from "@/core/dates";
import { financialYearOf } from "@/core/financial-year";
import { formatDate, getBusinessTodayIso } from "@/core/format";

/** The words for comparisons, on the screen and in print. */
export const COMPARE_WORDS = { periodBefore: "Period before", change: "Change", changePercent: "Change %" };

/** The first line of a ledger or statement with a first day. */
export const BROUGHT_FORWARD = "Balance brought forward";

const NO_END = "9999-12-31";

/** The last day of a period without a last day of its own: today, so money and documents dated ahead wait. A period that begins later has no end. */
export function reportEnd(dateTo?: string | null, dateFrom?: string | null): string {
  const today = getBusinessTodayIso();
  return validIsoDate(dateTo) ?? ((validIsoDate(dateFrom) ?? "") > today ? NO_END : today);
}

export const FROM_AFTER_TO = "From must be before To";

/** Whether a report was asked for from a later day to an earlier one, also in the period it is compared with. */
export const datesReversed = (query: { dateFrom?: string; dateTo?: string; compareMode?: string; compareDateFrom?: string; compareDateTo?: string }) =>
  ([[query.dateFrom, query.dateTo], ...(query.compareMode === "custom" ? [[query.compareDateFrom, query.compareDateTo]] : [])])
    .some(([from, to]) => Boolean(validIsoDate(from) && validIsoDate(to) && from! > to!));

const words = (iso: string, options: Intl.DateTimeFormatOptions) => formatDate(iso, { day: "numeric", ...options });

/** A period as people write it: "1 to 31 Dec 2026", "1 Nov 2025 to 31 Jan 2026", "Up to 29 Dec 2026". */
export function periodText(from?: string, to?: string): string {
  const full = { month: "short", year: "numeric" } as const;
  if (!to || to === NO_END) return from ? `From ${words(from, full)}` : "All dates";
  if (!from) return `Up to ${words(to, full)}`;
  if (from === to) return words(to, full);
  const start = from.slice(0, 7) === to.slice(0, 7) ? {} : from.slice(0, 4) === to.slice(0, 4) ? { month: "short" } as const : full;
  return `${words(from, start)} to ${words(to, full)}`;
}

/**
 * The period of the same length just before: from the first of a month, as many
 * months back (December: November; 1 to 15 December: 1 to 15 November), any
 * other period by its days.
 */
export function periodBefore(from: string, to: string): { from: string; to: string } {
  if (!from.endsWith("-01")) {
    const end = addDaysIso(from, -1);
    return { from: addDaysIso(end, -Math.max(0, daysBetweenIso(from, to))), to: end };
  }
  const months = (Number(to.slice(0, 4)) - Number(from.slice(0, 4))) * 12 + Number(to.slice(5, 7)) - Number(from.slice(5, 7)) + 1;
  return { from: addMonthsIso(from, -months), to: addMonthsIso(to, -months) };
}

/** The same period a year earlier; 28 February ends it on 29 February when that year has one, and 29 February begins on 28 February. */
export function periodYearBefore(from: string, to: string): { from: string; to: string } {
  const [sameDay, dayAfter] = [addMonthsIso(from, -12), addDaysIso(addMonthsIso(addDaysIso(from, -1), -12), 1)];
  return { from: sameDay < dayAfter ? sameDay : dayAfter, to: addMonthsIso(to, -12) };
}

export type ComparativePeriodSpec = {
  label: string;
  dateFrom?: string;
  dateTo?: string;
};

const spec = (from: string | undefined, to: string): ComparativePeriodSpec => ({ label: periodText(from, to), dateFrom: from, dateTo: to });
const monthName = (iso: string, year = true) => formatDate(iso, { month: "short", ...(year ? { year: "numeric" } : {}) });

/** The columns of a profit and loss, each with the days it counts. `startMonth`: of the financial year, where a year is compared without a first day. */
export function resolveComparativePnlPeriods(params: {
  dateFrom?: string;
  dateTo?: string;
  compareMode?: string;
  compareDateFrom?: string;
  compareDateTo?: string;
}, startMonth = 1): ComparativePeriodSpec[] {
  const chosenFrom = validIsoDate(params.dateFrom);
  const mode = params.compareMode;
  const open = reportEnd(params.dateTo, chosenFrom);
  // A comparison needs a last day: of a period that begins later and has none, the end of its first month.
  const end = open === NO_END && chosenFrom && mode && mode !== "none" ? addDaysIso(addMonthsIso(`${chosenFrom.slice(0, 7)}-01`, 1), -1) : open;

  if (mode === "custom") {
    const from = validIsoDate(params.compareDateFrom);
    const to = validIsoDate(params.compareDateTo);
    return [spec(chosenFrom, end), ...(from || to ? [spec(from, reportEnd(to, from))] : [])];
  }
  if (mode === "prior_year" || mode === "prior_period") {
    const start = chosenFrom ?? (mode === "prior_year" ? financialYearOf(end, startMonth).from : `${end.slice(0, 7)}-01`);
    const before = mode === "prior_year" ? periodYearBefore(start, end) : periodBefore(start, end);
    return [spec(start, end), spec(before.from, before.to)];
  }
  if (mode === "last_3_months" || mode === "last_4_quarters") {
    const [count, months] = mode === "last_4_quarters" ? [4, 3] : [3, 1];
    const firstOfMonth = `${end.slice(0, 7)}-01`;
    return Array.from({ length: count }, (_, index) => {
      const back = (count - 1 - index) * months;
      const from = addMonthsIso(firstOfMonth, -back - (months - 1));
      const last = addDaysIso(addMonthsIso(firstOfMonth, 1 - back), -1);
      return { label: months === 1 ? monthName(from) : `${monthName(from, false)} – ${monthName(last)}`, dateFrom: from, dateTo: last > end ? end : last };
    });
  }
  return [spec(chosenFrom, end)];
}

/** What stands in the date fields: the days the columns count, when a comparison decides them; else what was typed. */
export function shownPeriod(params: { dateFrom?: string; dateTo?: string; compareMode?: string }, periods: readonly ComparativePeriodSpec[]) {
  if (!params.compareMode || params.compareMode === "none") return { dateFrom: params.dateFrom, dateTo: params.dateTo };
  const several = params.compareMode.startsWith("last_");
  return { dateFrom: periods[0].dateFrom, dateTo: (several ? periods.at(-1)! : periods[0]).dateTo };
}

const BALANCE_MONTHS_BACK: Record<string, number> = { prior_month: 1, prior_quarter: 3, prior_year: 12 };

/** The days of a balance sheet's columns. */
export function resolveComparativeBalanceDates(params: {
  throughDate?: string;
  compareMode?: string;
  compareThroughDate?: string;
}): Array<{ label: string; throughDate: string }> {
  const day = (iso: string) => ({ label: `As of ${formatDate(iso)}`, throughDate: iso });
  const base = reportEnd(params.throughDate);
  const back = BALANCE_MONTHS_BACK[params.compareMode ?? ""];
  const other = back ? addMonthsIso(base, -back) : params.compareMode === "custom" ? validIsoDate(params.compareThroughDate) : undefined;
  return [day(base), ...(other ? [day(other)] : [])];
}
