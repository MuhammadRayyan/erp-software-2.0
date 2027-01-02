import { countLabel, formatDate, formatMoney } from "@/core/format";
import type { BankMatch } from "./matching-service";

/** The words of the bank pages, each written once. Browser-safe. */

/** An entry of the books the bank has not shown yet. */
export const NOT_ON_STATEMENT = "Not on the statement yet";
/** Imported lines nothing in the books is matched with. */
export const BANK_LINES_TO_CHECK = "Bank lines to check";
/** What was typed as the bank's balance. */
export const BANK_SAID = "Bank said";

/** Why something reconciled can't change; `FormError` puts the link to the reconciliation beside it. */
export const reconciledText = (statementDate: string, held = "") => `${held && `${held} can't be changed. `}It is in the reconciliation of ${formatDate(statementDate)}. Undo that first.`;

/** What the bank knows of a receipt, payment or refund, and holds once it is reconciled. */
export const HELD_BY_BANK = "Date, account and amount";

const listed = (parts: string[]) => (parts.length > 1 ? `${parts.slice(0, -1).join(", ")} and ${parts.at(-1)}` : parts[0]);
/** "bank line of 29 Dec 2026, AED 800.00" */
export const bankLinesText = (lines: BankMatch["lines"]) =>
  `bank ${lines.length === 1 ? "line" : "lines"} of ${listed(lines.map((line) => `${formatDate(line.date)}, ${formatMoney(line.amountMinor, line.currencyCode)}`))}`;
/** What cancelling or changing it did to them. */
export const linesOpenText = (lines: BankMatch["lines"]) => `The ${bankLinesText(lines)}, ${lines.length === 1 ? "is" : "are"} open again.`;

/** What its cancel window says about them; a reconciled one is refused with its reason (`reconciledText`). */
export const voidMatchText = (match: BankMatch | null | undefined) =>
  !match || match.reconciliation ? "" : `The ${bankLinesText(match.lines)}, ${match.lines.length === 1 ? "opens" : "open"} again.`;

/** What to know before an account is made inactive; null when nothing is on it. */
export function deactivateQuestion(account: { book_balance_minor: number; later_balance_minor: number; open_cheque_count: number; currency_code: string }) {
  const balance = account.book_balance_minor + account.later_balance_minor;
  const held = [
    ...(balance ? [`Its balance is ${formatMoney(balance, account.currency_code)}`] : []),
    ...(account.open_cheque_count ? [`${countLabel(account.open_cheque_count, "cheque")} on it ${account.open_cheque_count === 1 ? "is" : "are"} still to be paid`] : []),
  ];
  if (!held.length) return null;
  return `${held.join(", and ")}. It stays in your books, but can't be chosen for new money.`;
}

/** Where an entry of a bank account stands: "" for what no statement will show (opening balance, void pair, before the first statement). */
export type EntryState = "" | "open" | "matched" | "reconciled";
export const ENTRY_STATE: Record<Exclude<EntryState, "">, string> = { reconciled: "Reconciled", matched: "Matched", open: NOT_ON_STATEMENT };

/** The menu entry and page of the bank and cash accounts, as the owner wants it; the group in the chart of accounts is called "Bank & cash". */
export const ACCOUNTS = "Accounts";
