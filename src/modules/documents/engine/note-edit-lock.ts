import "server-only";

import type Database from "better-sqlite3";
import { moneyText } from "@/core/format";
import { shortList } from "@/lib/and-list";
import { LinkedError } from "@/lib/document-links";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import type { PostingChange } from "@/modules/accounting/services/posting-amendment-service";
import { assertPeriodAllows, periodLock, type EditLock } from "@/modules/documents/engine/invoice-edit-lock";
import { liveCopyOf, type NoteSide } from "@/modules/documents/engine/invoice-notes";
import { isVatSourceLocked } from "@/modules/tax/tax-lock-service";
import { noteCreditUses, type CreditUse } from "@/modules/settlement/credit-sources";

/**
 * What a posted credit or debit note can't change any more, for its form and
 * its save. It belongs to its invoice for good. Its period holds it as it holds
 * an invoice (`invoice-edit-lock.ts`). Credit that is used elsewhere or paid
 * back holds the party and the date, and the total can go down to what is used.
 * Reference, reason, wording and files are always free.
 */

type Sqlite = Database.Database;
export type EditedNote = { id: string; number: string; documentStatus: string; date: string; taxDate: string; invoiceId: string | null; currencyCode: string };

const sourceOf = (side: NoteSide) => (side.party === "customer" ? ("sales_credit_note" as const) : ("debit_note" as const));

const notePeriodLock = (sqlite: Sqlite, side: NoteSide, note: EditedNote) =>
  periodLock(sqlite, { id: note.id, source: sourceOf(side), date: note.date, taxDate: note.taxDate }, {
    free: side.party === "customer" ? "reference, reason and wording" : "reference and wording",
    party: side.party, closed: "", vat: "reopen the VAT period",
  });

function belongsTo(sqlite: Sqlite, side: NoteSide, invoiceId: string | null) {
  if (!invoiceId) return { text: `This note belongs to no ${side.invoiceLabel}. To put it on one, cancel it and make a new one.`, links: [] };
  const number = sqlite.prepare(`SELECT ${side.order.invoiceNumber} FROM ${side.order.invoices} WHERE id = ?`).pluck().get(invoiceId) as string;
  return { text: `This note belongs to ${number}. For another invoice, cancel it and make a new one.`, links: [{ number, path: `${side.party === "customer" ? "sales" : "purchases"}/invoices/${invoiceId}` }] };
}

const minorUnitOf = (sqlite: Sqlite, currencyCode: string) => sqlite.prepare("SELECT minor_unit FROM currencies WHERE code = ?").pluck().get(currencyCode) as number;

/** "AED 50.00 of CN-0002 is used on INV-00046 and paid back with CRF-0001" */
export function creditUsedText(sqlite: Sqlite, note: { number: string; currencyCode: string }, uses: readonly CreditUse[]) {
  const total = uses.reduce((sum, use) => sum + use.amountMinor, 0);
  const names = (kind: CreditUse["kind"]) => shortList(uses.filter((use) => use.kind === kind).map((use) => use.link.number));
  const ways = [names("document") && `used on ${names("document")}`, names("refund") && `paid back with ${names("refund")}`].filter(Boolean);
  return `${moneyText(total, note.currencyCode, minorUnitOf(sqlite, note.currencyCode))} of ${note.number} is ${ways.join(" and ")}`;
}

export function noteEditLock(sqlite: Sqlite, side: NoteSide, note: EditedNote): EditLock | null {
  if (note.documentStatus !== "posted") return null;
  const period = notePeriodLock(sqlite, side, note);
  if (period) return { ...period, held: [...period.held, "invoice"] };
  const uses = noteCreditUses(sqlite, side.party, note.id, note.invoiceId);
  if (uses.length) return { text: `${creditUsedText(sqlite, note, uses)}, so the ${side.party} and date stay and the total can't be lower than that.`, links: uses.map((use) => use.link), held: ["party", "invoice", "dates"] };
  return { ...belongsTo(sqlite, side, note.invoiceId), held: note.invoiceId ? ["party", "invoice"] : ["invoice"] };
}

/** Refuses a change of a posted note that is held. Returns what of its credit is used, which its new amounts have to cover. */
export function assertNoteEditable(
  sqlite: Sqlite,
  side: NoteSide,
  note: EditedNote,
  change: { posting: PostingChange; invoiceId: string | null; partyChanged: boolean; dateChanged: boolean; totalMinor: number },
): { amountMinor: number; baseMinor: number } {
  if (change.invoiceId !== note.invoiceId) {
    const { text, links } = belongsTo(sqlite, side, note.invoiceId);
    throw new LinkedError(text, links);
  }
  assertPeriodAllows(notePeriodLock(sqlite, side, note), change.posting);
  const uses = noteCreditUses(sqlite, side.party, note.id, note.invoiceId);
  const used = { amountMinor: uses.reduce((sum, use) => sum + use.amountMinor, 0), baseMinor: uses.reduce((sum, use) => sum + use.baseMinor, 0) };
  if (uses.length && (change.partyChanged || change.dateChanged || change.totalMinor < used.amountMinor)) {
    const why = change.totalMinor < used.amountMinor ? "the total can't be lower than that" : `the ${side.party} and date stay`;
    throw new LinkedError(`${creditUsedText(sqlite, note, uses)}, so ${why}.`, uses.map((use) => use.link));
  }
  return used;
}

/** For its page; the reason inside another sentence is for the window Cancel alone. */
export type NoteVoidLock = Pick<EditLock, "text" | "links"> | null;

/**
 * Why a posted note can't be voided and what to do first, or null. Its page asks before it offers the button.
 * A closed month is no reason: it is taken out on an open day then (void-day-service.ts), but not `onItsDay`,
 * with a bill that leaves its own month.
 */
export function noteVoidLock(sqlite: Sqlite, side: NoteSide, note: EditedNote, onItsDay = false): (Pick<EditLock, "text" | "links"> & { /** Ends "… can't be voided, because …". */ because: string }) | null {
  const uses = noteCreditUses(sqlite, side.party, note.id, note.invoiceId);
  if (uses.length) {
    const first = [uses.some((use) => use.kind === "document") && "take it off there", uses.some((use) => use.kind === "refund") && "delete the refund"].filter(Boolean).join(" and ");
    return { text: `${creditUsedText(sqlite, note, uses)}. ${first.charAt(0).toUpperCase()}${first.slice(1)} first.`, links: uses.map((use) => use.link), because: `the credit of ${note.number} is used` };
  }
  const closed = onItsDay ? closedPeriodText(sqlite, note.date) : null;
  if (closed) return { text: closed, because: `${note.number} is in a closed period` };
  if (onItsDay && isVatSourceLocked(sqlite, sourceOf(side), note.id, note.taxDate)) return { text: "Its VAT return is finalized. Reopen the VAT period first.", because: `the VAT return of ${note.number} is finalized` };
  const copy = note.invoiceId && liveCopyOf(sqlite, side.order, note.invoiceId);
  if (!copy) return null;
  const { number, left } = sqlite.prepare(`SELECT i.${side.order.invoiceNumber} AS number, i.total_minor - COALESCE((SELECT SUM(n.total_minor) FROM ${side.notes} n WHERE n.${side.invoiceColumn} = i.id AND n.document_status = 'posted' AND n.id <> ?), 0) AS left
    FROM ${side.order.invoices} i WHERE i.id = ?`).get(note.id, note.invoiceId) as { number: string; left: number };
  return left > 0 ? { text: `${number} has a corrected copy, ${copy.number}. Cancel or delete ${copy.number} first.`, links: [{ number: copy.number, path: `${side.party === "customer" ? "sales" : "purchases"}/invoices/${copy.id}` }], because: `${number} has a corrected copy` } : null;
}
