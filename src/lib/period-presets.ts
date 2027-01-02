import { addDaysIso } from "@/core/dates";
import { financialYearOf } from "@/core/financial-year";

/** The periods a list can be narrowed to with one click, from the business's own day (YYYY-MM-DD). Whole periods, so later-dated documents of the month count too; `untilToday` ends the current ones today; a year is the business's financial year, which begins in `startMonth`. */
export function periodPresets(today: string, { untilToday = false, startMonth = 1 }: { untilToday?: boolean; startMonth?: number } = {}): { label: string; from: string; to: string }[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  const quarter = Math.floor(month / 3) * 3;
  const thisYear = financialYearOf(today, startMonth);
  const periods = [
    { label: "This month", from: iso(year, month, 1), to: iso(year, month + 1, 0) },
    { label: "Last month", from: iso(year, month - 1, 1), to: iso(year, month, 0) },
    { label: "This quarter", from: iso(year, quarter, 1), to: iso(year, quarter + 3, 0) },
    { label: "Last quarter", from: iso(year, quarter - 3, 1), to: iso(year, quarter, 0) },
    { label: "This year", ...thisYear },
    { label: "Last year", ...financialYearOf(addDaysIso(thisYear.from, -1), startMonth) },
  ];
  return untilToday ? periods.map((period) => (period.to > today ? { ...period, to: today } : period)) : periods;
}

export const ALL_DATES = "All dates";
/** Preference keys of the period chosen last: one for all reports, one for the Overview. */
export const REPORT_PERIOD_KEY = "reports.period";
export const OVERVIEW_PERIOD_KEY = "overview.period";

/** A period as it was chosen; `label` when with one click ("This month"). */
export type ChosenPeriod = { from: string; to: string; label?: string };

/** How it is remembered: by its name, so "This month" is the month it is then; typed dates as they are. */
export const periodToStore = ({ from, to, label }: ChosenPeriod) => label ?? (!from && !to ? ALL_DATES : `${from}/${to}`);

/** The days of the period chosen last; "This year" for who never chose one. The current ones end today, so what is dated ahead waits. */
export function storedPeriod(stored: string | undefined, today: string, startMonth: number): { from: string; to: string } {
  if (stored === ALL_DATES) return { from: "", to: "" };
  const presets = periodPresets(today, { untilToday: true, startMonth });
  const [, from, to] = /^(\d{4}-\d{2}-\d{2})?\/(\d{4}-\d{2}-\d{2})?$/.exec(stored ?? "") ?? [];
  if (from || to) return { from: from ?? "", to: to ?? "" };
  const { from: start, to: end } = presets.find((preset) => preset.label === stored) ?? presets.find((preset) => preset.label === "This year")!;
  return { from: start, to: end };
}
