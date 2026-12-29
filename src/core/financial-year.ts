/**
 * The business's financial year. `startMonth` is the month it begins (1 to 12,
 * `financialYearStartMonth` of the business profile); dates are YYYY-MM-DD.
 */

/** The first and last day of the financial year `date` lies in. */
export function financialYearOf(date: string, startMonth: number): { from: string; to: string } {
  const month = Number.isInteger(startMonth) && startMonth >= 1 && startMonth <= 12 ? startMonth : 1;
  const year = Number(date.slice(0, 4)) - (Number(date.slice(5, 7)) < month ? 1 : 0);
  const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m - 1, d)).toISOString().slice(0, 10);
  return { from: iso(year, month, 1), to: iso(year + 1, month, 0) };
}
