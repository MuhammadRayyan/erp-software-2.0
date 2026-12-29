import type Database from "better-sqlite3";
import { getBusinessTodayIso } from "@/core/format";
import { closedPeriodText, lockDateOf } from "@/modules/accounting/services/financial-lock-service";

/** Why a document of payroll can't be voided, for the window that asks and for the refusal; `links`: numbers in the text that open. */
export type VoidHold = { reason: string; links: { text: string; href: string }[] };

/** What makes room for the void: a draft is deleted, a posted document voided. */
export const putAside = (documents: readonly { isDraft: number }[]) => (documents.every((document) => document.isDraft) ? "Delete" : "Void");

/** `closedPeriodText` for the dates of a list: the lock date is read once. */
export function closedTexts(sqlite: Database.Database) {
  const lockDate = lockDateOf(sqlite);
  const text = lockDate ? closedPeriodText(sqlite, lockDate) : null;
  return (date: string) => (lockDate && date <= lockDate ? text : null);
}

/** `closedHold` for the rows of a list. */
export function closedHolds(sqlite: Database.Database) {
  const closedText = closedTexts(sqlite);
  const today = closedText(getBusinessTodayIso());
  return (date: string, wayOut = ""): VoidHold | null => {
    const closed = closedText(date);
    const reason = closed ? `${closed} ${wayOut}`.trim() : today;
    return reason ? { reason, links: [] } : null;
  };
}

/**
 * The closed period a document is in, or today is: a void is dated today. Asked
 * before anything else that holds it, because what comes off first (a payment,
 * a payslip) is mostly in the closed period too. `wayOut`: what to do instead.
 */
export const closedHold = (sqlite: Database.Database, date: string, wayOut = "") => closedHolds(sqlite)(date, wayOut);

export function assertNotHeld(hold: VoidHold | null) {
  if (hold) throw new Error(hold.reason);
}

/** What the form of a posted document in a closed period says before anything is typed. `free`: what can still be changed. */
export function closedNote(sqlite: Database.Database, date: string, free: string, wayOut = "") {
  const closed = closedPeriodText(sqlite, date);
  return closed ? [closed, wayOut, `${free} can still be changed.`].filter(Boolean).join(" ") : null;
}
