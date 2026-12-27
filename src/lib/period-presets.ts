/** The periods a list can be narrowed to with one click, from the business's own day (YYYY-MM-DD). Whole periods, so later-dated documents of the month count too; `untilToday` ends the current ones today. */
export function periodPresets(today: string, { untilToday = false }: { untilToday?: boolean } = {}): { label: string; from: string; to: string }[] {
  const year = Number(today.slice(0, 4));
  const month = Number(today.slice(5, 7)) - 1;
  const iso = (y: number, m: number, d: number) => new Date(Date.UTC(y, m, d)).toISOString().slice(0, 10);
  const quarter = Math.floor(month / 3) * 3;
  const periods = [
    { label: "This month", from: iso(year, month, 1), to: iso(year, month + 1, 0) },
    { label: "Last month", from: iso(year, month - 1, 1), to: iso(year, month, 0) },
    { label: "This quarter", from: iso(year, quarter, 1), to: iso(year, quarter + 3, 0) },
    { label: "Last quarter", from: iso(year, quarter - 3, 1), to: iso(year, quarter, 0) },
    { label: "This year", from: iso(year, 0, 1), to: iso(year, 11, 31) },
    { label: "Last year", from: iso(year - 1, 0, 1), to: iso(year - 1, 11, 31) },
  ];
  return untilToday ? periods.map((period) => (period.to > today ? { ...period, to: today } : period)) : periods;
}
