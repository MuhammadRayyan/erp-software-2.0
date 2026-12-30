import type { PayslipDraftLine } from "../services/pay-lines";
import { countLabel } from "@/core/format";
import { hoursText, overtimeMinor } from "../overtime";
import { unusedLeaveText } from "../payroll-text";
import { amountText, daysOf } from "./money-text";

/** A payslip line as the form edits it: the amount as typed. */
export type PayslipFormLine = { itemId: string; type: "earnings" | "deduction"; description: string; accountId: string; amount: string; /** Days of unpaid leave. */ days: string; advanceId: string | null; /** The posted month it corrects. */ correctsPeriod?: string | null };

/** Used by the page (on the server) and the form (when the employee or month changes). */
export const payslipFormLines = (lines: readonly Omit<PayslipDraftLine, "itemKind">[], minorUnit: number): PayslipFormLine[] =>
  lines.map((line) => ({ itemId: line.itemId ?? "", type: line.type, description: line.description, accountId: line.accountId, amount: amountText(line.amountMinor, minorUnit), days: line.quantityMicros ? String(line.quantityMicros / 1_000_000) : "", advanceId: line.advanceId, correctsPeriod: line.correctsPeriod }));

type FormItem = { id: string; name: string; accountId: string; kind: string | null; rateBasisPoints: number | null };

/** Unpaid leave and unused leave paid out have days, overtime has hours; the others an amount only. */
export const unitOf = (item: Pick<FormItem, "kind" | "rateBasisPoints"> | undefined) => (item?.kind === "unpaid_leave" || item?.kind === "leave_salary" ? "days" as const : item?.rateBasisPoints ? "hours" as const : null);

/** The words a line gets with its days or hours. */
export function wordsOf(item: FormItem, days: string) {
  const micros = daysOf(days);
  if (item.kind === "leave_salary") return unusedLeaveText(micros / 1_000_000);
  return !micros || !unitOf(item) ? item.name : unitOf(item) === "hours" ? `${item.name}, ${hoursText(micros)}` : `${item.name} (${countLabel(micros / 1_000_000, "day")})`;
}

/**
 * Another item on a line. Hours are no days: when the unit changes, they and
 * the amount they made go. Between kinds of overtime the hours stay and are
 * worked out again. Words of one's own stay; the app's follow the item.
 */
export function withItem<Line extends PayslipFormLine>(line: Line, items: readonly FormItem[], itemId: string, basicMinor: number, minorUnit: number): Line {
  const [was, item] = [items.find((entry) => entry.id === line.itemId), items.find((entry) => entry.id === itemId)];
  const isKept = unitOf(was) === unitOf(item);
  const days = isKept || !line.days ? line.days : "";
  const hours = unitOf(item) === "hours" ? daysOf(days) : 0;
  const amount = days !== line.days ? "" : hours && basicMinor ? amountText(overtimeMinor(basicMinor, hours, item!.rateBasisPoints!), minorUnit) : line.amount;
  const own = line.description.trim();
  // A note stands behind the app's words, after a colon, and stays there.
  const words = ["", ...(was ? [wordsOf(was, line.days), was.name] : [])].find((text) => own === text || (text && own.startsWith(`${text}: `)));
  const note = words === undefined ? "" : own.slice(words.length);
  return {
    ...line, itemId: item?.id ?? "", accountId: item?.accountId ?? line.accountId, days, amount,
    description: words === undefined || (!item && days === line.days) ? line.description : item ? `${wordsOf(item, days)}${note}` : note.replace(/^: /, ""),
  };
}
