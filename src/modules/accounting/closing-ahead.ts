import { formatDate } from "@/core/format";

/**
 * What to ask before a period is closed whose last day is not over yet, or null
 * when it is: everybody then stops being able to work, and nobody would guess
 * why. The lock date and a VAT period that is finalized ask with the same words.
 */
export function closingAhead(date: string, today: string, what = "nothing") {
  if (date < today) return null;
  const lead = date === today ? "Today is not over yet." : `${formatDate(date)} is still to come.`;
  return `${lead} Until then ${what} dated up to ${formatDate(date)} can be entered.`;
}
