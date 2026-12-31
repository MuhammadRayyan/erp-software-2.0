import { formatDate, getBusinessTodayIso } from "@/core/format";
import { addDaysIso, isDateOnly } from "@/core/dates";

const MONTHS = ["january", "february", "march", "april", "may", "june", "july", "august", "september", "october", "november", "december"];

/** 2026-12-29 as it stands in a date field: "29 Dec 2026". Anything else is shown as it is. */
export const dateText = (iso: string) => (isDateOnly(iso) ? formatDate(iso) : iso);

const month = (text: string) => (/^\d+$/.test(text) ? Number(text) : text.length < 3 ? 0 : MONTHS.findIndex((name) => name.startsWith(text === "sept" ? "sep" : text)) + 1);

function toIso(day: string, monthText: string, yearText: string | undefined, today: string): string | null {
  let year = yearText === undefined ? Number(today.slice(0, 4)) : Number(yearText);
  if (yearText?.length === 2) {
    // 26 is 2026; 85 can only be somebody's 1985.
    year += Math.floor(Number(today.slice(0, 4)) / 100) * 100;
    if (year > Number(today.slice(0, 4)) + 20) year -= 100;
  } else if (year < 1900 || year > 2199) return null;
  const iso = `${year}-${String(month(monthText)).padStart(2, "0")}-${day.padStart(2, "0")}`;
  return isDateOnly(iso) ? iso : null;
}

/**
 * What somebody typed as a date, as 2026-12-29; null when it is none. The day
 * comes first, whatever the browser's language: 3/4, 3-4-26, 3.4.2026, 3 apr,
 * April 3, 03042026, 030426, today. Without a year it is this year's. A month
 * above 12 is refused, never swapped with the day.
 */
export function parseDateText(typed: string, today = getBusinessTodayIso()): string | null {
  const text = typed.trim().toLowerCase().replace(/[٠-٩]/g, (digit) => String(digit.charCodeAt(0) - 0x660));
  if (text === "today") return today;
  if (text === "yesterday") return addDaysIso(today, -1);
  if (text === "tomorrow") return addDaysIso(today, 1);

  const digits = /^\d+$/.test(text) ? text : "";
  if (digits.length === 8) return toIso(digits.slice(0, 2), digits.slice(2, 4), digits.slice(4), today) ?? toIso(digits.slice(6), digits.slice(4, 6), digits.slice(0, 4), today);
  if (digits.length === 6 || digits.length === 4) return toIso(digits.slice(0, 2), digits.slice(2, 4), digits.slice(4) || undefined, today);

  // "3apr", "3rd April," and "29-Dec-26" fall apart into the same three words.
  const parts = text.replace(/(\d)(st|nd|rd|th)\b/g, "$1").replace(/(\d)([a-z])/g, "$1 $2").replace(/([a-z])(\d)/g, "$1 $2").split(/[\s/.,-]+/).filter(Boolean);
  if (parts.length < 2 || parts.length > 3 || !parts.every((part) => /^(\d{1,4}|[a-z]+)$/.test(part))) return null;
  const [first, second, third] = parts;
  if (/^\d{4}$/.test(first)) return third && third.length <= 2 ? toIso(third, second, first, today) : null;
  const [day, monthPart] = /^[a-z]/.test(first) ? [second, first] : [first, second];
  if (!/^\d{1,2}$/.test(day) || third !== undefined && !/^(\d{2}|\d{4})$/.test(third)) return null;
  return toIso(day, monthPart, third, today);
}

/** The date once it is typed out with its whole year, so that it counts before the field is left. */
export function finishedDateText(typed: string): string | null {
  return /^\d{4}\D\d{2}\D\d{2}$/.test(typed.trim()) || /\D\d{4}$/.test(typed.trim()) ? parseDateText(typed) : null;
}

/** The days a month's page of a calendar shows: whole weeks from Monday, in the shape of the table. */
export function calendarWeeks(iso: string): string[][] {
  const first = `${iso.slice(0, 7)}-01`;
  const start = addDaysIso(first, -((new Date(`${first}T00:00:00Z`).getUTCDay() + 6) % 7));
  const weeks: string[][] = [];
  for (let day = start; day.slice(0, 7) <= first.slice(0, 7); day = addDaysIso(day, 7)) weeks.push(Array.from({ length: 7 }, (_, index) => addDaysIso(day, index)));
  return weeks;
}
