/** A calendar date must round-trip exactly; Date otherwise normalizes impossible days. */
export function isDateOnly(value: string): boolean {
  if (!/^\d{4}-\d{2}-\d{2}$/.test(value)) return false;
  const date = new Date(`${value}T00:00:00.000Z`);
  return Number.isFinite(date.getTime()) && date.toISOString().slice(0, 10) === value;
}

export function parseDateOnly(value: string): Date {
  if (!isDateOnly(value)) throw new Error("Enter a valid calendar date in YYYY-MM-DD format.");
  return new Date(`${value}T00:00:00.000Z`);
}

/**
 * `iso` plus `days` calendar days, as YYYY-MM-DD. Pure UTC arithmetic, so the
 * result never shifts with the browser's or server's time zone.
 */
export function addDaysIso(iso: string, days: number): string {
  const date = parseDateOnly(iso);
  date.setUTCDate(date.getUTCDate() + days);
  return date.toISOString().slice(0, 10);
}

/** Calendar days from `from` to `to` (negative when `to` is earlier). */
export function daysBetweenIso(from: string, to: string): number {
  return Math.round((parseDateOnly(to).getTime() - parseDateOnly(from).getTime()) / 86_400_000);
}

/** `value` when it is a real YYYY-MM-DD date, otherwise undefined (for optional filters). */
export function validIsoDate(value?: string | null): string | undefined {
  return value && isDateOnly(value) ? value : undefined;
}

/** The moment `iso` (YYYY-MM-DD) starts in Dubai (UTC+4 all year), as an ISO timestamp. */
export function businessDayStart(iso: string): string {
  parseDateOnly(iso);
  return new Date(`${iso}T00:00:00.000+04:00`).toISOString();
}

/**
 * `iso` moved by whole months. The last day of a month moves to the last day
 * of a month (31 Dec, a month back: 30 Nov; 30 Nov: 31 Oct); any other day
 * stays that day, or the last one there is (30 Mar, a month back: 28 Feb).
 */
export function addMonthsIso(iso: string, months: number): string {
  const date = parseDateOnly(iso);
  const [year, month, day] = [date.getUTCFullYear(), date.getUTCMonth(), date.getUTCDate()];
  const lastDay = (offset: number) => new Date(Date.UTC(year, month + offset + 1, 0)).getUTCDate();
  const target = day === lastDay(0) ? lastDay(months) : Math.min(day, lastDay(months));
  return new Date(Date.UTC(year, month + months, target)).toISOString().slice(0, 10);
}
