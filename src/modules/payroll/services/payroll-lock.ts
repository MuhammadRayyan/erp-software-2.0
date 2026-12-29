import type Database from "better-sqlite3";
import { getBusinessTodayIso } from "@/core/format";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";

/** Why a document of payroll can't be voided, for the window that asks and for the refusal; `links`: numbers in the text that open. */
export type VoidHold = { reason: string; links: { text: string; href: string }[] };

/** What makes room for the void: a draft is deleted, a posted document voided. */
export const putAside = (documents: readonly { isDraft: number }[]) => (documents.every((document) => document.isDraft) ? "Delete" : "Void");

/** The closed period a document is in, or today is: a void is dated today. `wayOut`: what to do instead. */
export function closedHold(sqlite: Database.Database, date: string, wayOut = ""): VoidHold | null {
  const closed = closedPeriodText(sqlite, date);
  const reason = closed ? `${closed} ${wayOut}`.trim() : closedPeriodText(sqlite, getBusinessTodayIso());
  return reason ? { reason, links: [] } : null;
}

export function assertNotHeld(hold: VoidHold | null) {
  if (hold) throw new Error(hold.reason);
}

/** What the form of a posted document in a closed period says before anything is typed. `free`: what can still be changed. */
export function closedNote(sqlite: Database.Database, date: string, free: string, wayOut = "") {
  const closed = closedPeriodText(sqlite, date);
  return closed ? [closed, wayOut, `${free} can still be changed.`].filter(Boolean).join(" ") : null;
}
