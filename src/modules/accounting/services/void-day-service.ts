import type Database from "better-sqlite3";
import { addDaysIso, isDateOnly } from "@/core/dates";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { assertVatDayOpen, firstOpenVatDay, isVatDateLocked, isVatSourceLocked, reachesVat } from "@/modules/tax/tax-lock-service";
import { reverseTaxEntries } from "@/modules/tax/tax-entry-service";
import { assertDateNotLocked, isDateLocked, lockDateOf } from "./financial-lock-service";
import { removePosting, type TakenLine } from "./posting-amendment-service";
import { reverseTransaction } from "./posting-service";

/**
 * On which day something posted leaves the books: its own while that month and
 * its VAT return are open, as if it had never been there; else the first open
 * day, today as a rule. The one place that decides it, for every document that
 * is voided or deleted.
 *
 * On its own day the entry goes. On another day it stays in its month and a
 * counter-entry (`…_void`) stands on the chosen day, with the VAT rows turned
 * round on it, or on its tax date when that is later: reports of the days in
 * between keep the document, so whoever reads documents on a past day asks for
 * that entry too (`liveAtSql`).
 */
export type PostedSource = { type: string; id: string; date: string; /** Of money and stock papers there is none. */ taxDate?: string | null };

/** The first day from `from` on that the books take, and with `vat` the VAT return as well. */
export function firstOpenDay(sqlite: Database.Database, from: string, vat: boolean): string {
  const lockDate = lockDateOf(sqlite);
  const day = lockDate && from <= lockDate ? addDaysIso(lockDate, 1) : from;
  return vat ? firstOpenVatDay(sqlite, day) : day;
}

const later = (a: string, b: string) => (a > b ? a : b);
export const laterOf = (chosen: string | undefined, earliest: string) => later(chosen ?? earliest, earliest);

/** The day its VAT is turned round when it leaves the books on `day`: never before the day it counted. */
const vatDayOf = (source: PostedSource, day: string) => later(day, source.taxDate || day);

export type VoidDay = {
  /** What is proposed. */
  day: string;
  /** Its own day; the earliest that can be chosen. */
  ownDay: string;
  /** Its own day is open. */
  own: boolean;
  /** The last that can be chosen. */
  latest: string;
  /** Its entry stays in its month and a counter-entry stands on `day`. */
  stays: boolean;
};

/** `cameBack`: the bank took the money back, so both days stay in the books, and today is proposed. */
export function voidDayOf(sqlite: Database.Database, source: PostedSource, cameBack = false): VoidDay {
  const vat = reachesVat(sqlite, source.type, source.id);
  const own = !isDateLocked(sqlite, source.date) && !isVatSourceLocked(sqlite, source.type, source.id, source.taxDate || source.date);
  const today = later(getBusinessTodayIso(), source.date);
  const open = firstOpenDay(sqlite, today, false);
  const vatDay = vatDayOf(source, open);
  const day = own && !cameBack ? source.date : vat && isVatDateLocked(sqlite, vatDay) ? firstOpenDay(sqlite, vatDay, true) : open;
  return { day, ownDay: source.date, own, latest: later(today, day), stays: cameBack || day !== source.date };
}

/** The day somebody chose, checked, or the proposed one. */
export function chosenVoidDay(sqlite: Database.Database, source: PostedSource, chosen?: string | null, cameBack = false): VoidDay {
  const proposed = voidDayOf(sqlite, source, cameBack);
  if (chosen === undefined || chosen === null || chosen === proposed.day) return proposed;
  if (!isDateOnly(chosen)) throw new Error("Enter a valid date.");
  if (chosen < source.date) throw new Error(`Choose ${formatDate(source.date)} or a later day.`);
  if (chosen > proposed.latest) throw new Error(`Choose ${formatDate(proposed.latest)} or an earlier day.`);
  assertDateNotLocked(sqlite, chosen);
  if (chosen === source.date ? !proposed.own : reachesVat(sqlite, source.type, source.id)) assertVatDayOpen(sqlite, chosen === source.date ? source.taxDate || chosen : vatDayOf(source, chosen));
  return { ...proposed, day: chosen, stays: cameBack || chosen !== source.date };
}

/**
 * The first day an invoice can leave the books: its own, or a later one on
 * which a payment or note on it was taken back that had booked an exchange
 * difference. Until then that difference stands in the ledger, so the invoice
 * has to as well or the ageing would differ from it.
 */
export function earliestInvoiceVoid(sqlite: Database.Database, side: "sales" | "purchases", invoice: { id: string; date: string }): string {
  const shares = side === "sales"
    ? [["receipt_allocations", "receipt_id", "sales_invoice_id", "receipt_void"], ["sales_credit_note_allocations", "credit_note_id", "sales_invoice_id", "sales_credit_note_void"]]
    : [["supplier_payment_allocations", "payment_id", "purchase_invoice_id", "supplier_payment_void"], ["debit_note_allocations", "debit_note_id", "purchase_invoice_id", "debit_note_void"]];
  const day = sqlite.prepare(shares.map(([table, source, target, type]) => `
    SELECT MAX(je.date) AS date FROM ${table} a INNER JOIN journal_entries je ON je.source_type = '${type}' AND je.source_id = a.${source}
    WHERE a.${target} = @id AND a.realized_fx_amount <> 0`).join(" UNION ALL ") + " ORDER BY 1 DESC LIMIT 1").pluck().get({ id: invoice.id }) as string | null;
  return later(invoice.date, day ?? invoice.date);
}

/** An exchange difference booked beside a document leaves with it: one from that day on goes, an earlier one is taken back on that day. */
export function takeOutBeside(sqlite: Database.Database, type: string, id: string, day: Pick<VoidDay, "day" | "stays">) {
  const date = sqlite.prepare("SELECT date FROM journal_entries WHERE source_type = ? AND source_id = ?").pluck().get(type, id) as string | undefined;
  if (!date) return;
  if (!day.stays || date > day.day) removePosting(sqlite, type, id, { kept: true });
  else counterEntry(sqlite, type, id, day.day);
}

function counterEntry(sqlite: Database.Database, type: string, id: string, day: string) {
  const entry = sqlite.prepare("SELECT description FROM journal_entries WHERE source_type = ? AND source_id = ?").get(type, id) as { description: string } | undefined;
  if (!entry) return;
  reverseTransaction(sqlite, { originalSourceType: type, originalSourceId: id, reversalSourceType: `${type}_void`, reversalSourceId: id, date: day, description: `Taken back: ${entry.description}` });
}

/**
 * Takes the posting of a document out of the books on `day` (`chosenVoidDay`).
 * Its version must be kept before. Returns the lines when the entry itself
 * went, null when it stays with a counter-entry.
 */
export function takeOutOfBooks(sqlite: Database.Database, source: PostedSource, day: VoidDay): TakenLine[] | null {
  if (!day.stays) return removePosting(sqlite, source.type, source.id)?.lines ?? [];
  counterEntry(sqlite, source.type, source.id, day.day);
  reverseTaxEntries(sqlite, { sourceType: source.type, sourceId: source.id, taxDate: vatDayOf(source, day.day) });
  return null;
}

/** " on 5 Dec 2026", for the log, when it isn't simply gone. */
export const onDayText = (day: Pick<VoidDay, "day" | "stays">) => (!day.stays ? "" : ` on ${formatDate(day.day)}`);
