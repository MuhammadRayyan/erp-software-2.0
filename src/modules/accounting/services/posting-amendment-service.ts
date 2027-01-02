import type Database from "better-sqlite3";
import { assertVersionKept, isHistoryType, keepEntry } from "@/modules/history/history-service";
import { assertDateNotLocked } from "./financial-lock-service";
import { closeEmptiedAccounts } from "./emptied-account-service";
import { foreignBankLedgers, reverseTransaction } from "./posting-service";

/**
 * Editing a posted document overwrites its journal entry: the entry is emptied
 * here and the caller posts the new version into it, under the number it has.
 * Voiding takes the entry out. What was there before stands in the document's
 * history (history-service.ts), which must have been written first.
 */
export type AmendableSourceType =
  | "sales_invoice" | "purchase_invoice" | "sales_credit_note" | "debit_note"
  | "receipt" | "supplier_payment" | "customer_refund" | "supplier_refund"
  | "payslip" | "employee_advance" | "salary_payment"
  | "bank_transaction" | "bank_transfer"
  /** Exchange differences a receipt or payment booked beside its own entry; the id is the allocation's (or its removal's). */
  | "receipt_credit_allocation" | "supplier_payment_credit_allocation"
  | "receipt_allocation_removal" | "supplier_payment_allocation_removal"
  /** The same beside a credit or debit note, by allocation. */
  | "sales_credit_note_allocation" | "debit_note_allocation";

type PostingLine = { accountId: string; taxCodeId: string; projectId?: string | null; itemId?: string | null; netAmountMinor: number; taxAmountMinor: number };
const postingLineKey = (line: PostingLine) => [line.accountId, line.taxCodeId, line.projectId ?? "", line.itemId ?? "", line.netAmountMinor, line.taxAmountMinor].join("|");

/**
 * Stable description of everything that drives a document's journal and VAT
 * rows. Equal fingerprints mean an edit changed nothing in the ledger (e.g. only
 * notes or a line description), so the existing posting is kept.
 */
export function postingFingerprint(input: {
  partyId: string;
  date: string;
  taxDate: string;
  supplyEmirate?: string | null;
  lines: readonly PostingLine[];
}) {
  const lines = input.lines.map(postingLineKey).sort();
  return JSON.stringify([input.partyId, input.date, input.taxDate, input.supplyEmirate ?? "", lines]);
}

const figuresOf = (line: PostingLine): PostingLine => ({ accountId: "", taxCodeId: line.taxCodeId, netAmountMinor: line.netAmountMinor, taxAmountMinor: line.taxAmountMinor });

/** What an edit of a posted document changes in the books. */
export type PostingChange =
  /** Wording only: nothing that was posted is touched. */
  | "none"
  /** The account or project: the journal is posted anew, VAT and settlement stay as they are. */
  | "coding"
  /** The party, a date, an amount or a VAT code. */
  | "figures";

export function postingChangeBetween(before: Parameters<typeof postingFingerprint>[0], after: Parameters<typeof postingFingerprint>[0]): PostingChange {
  if (postingFingerprint(before) === postingFingerprint(after)) return "none";
  const figures = (input: typeof before) => postingFingerprint({ ...input, lines: input.lines.map(figuresOf) });
  return figures(before) === figures(after) ? "coding" : "figures";
}

/**
 * An edit that leaves the figures alone leaves the document's VAT rows as they
 * are too, and those name its lines: each of `lines` takes over the id of the
 * one it was. `before` and `after`: what was compared.
 */
export function keepLineIds(lines: { id: string }[], before: readonly (PostingLine & { id: string })[], after: readonly PostingLine[]) {
  const same = Map.groupBy(before, postingLineKey);
  const taken = new Set<string>();
  const kept = after.map((line) => {
    const id = same.get(postingLineKey(line))?.shift()?.id;
    if (id) taken.add(id);
    return id;
  });
  const recoded = Map.groupBy(before.filter((line) => !taken.has(line.id)), (line) => postingLineKey(figuresOf(line)));
  lines.forEach((line, index) => { line.id = kept[index] ?? recoded.get(postingLineKey(figuresOf(after[index])))?.shift()?.id ?? line.id; });
}

/** A line of an entry that was taken back or out. */
export type TakenLine = { account_id: string; debit_minor: number; credit_minor: number };

function readEntry(sqlite: Database.Database, sourceType: string, sourceId: string) {
  if (!sqlite.inTransaction) throw new Error("Changing a posting must run inside a database transaction.");
  const entry = sqlite.prepare("SELECT id, entry_number AS number, date FROM journal_entries WHERE source_type = ? AND source_id = ?")
    .get(sourceType, sourceId) as { id: string; number: string; date: string } | undefined;
  return entry && { ...entry, lines: sqlite.prepare("SELECT account_id, debit_minor, credit_minor FROM journal_lines WHERE journal_entry_id = ? ORDER BY position").all(entry.id) as TakenLine[] };
}

/** Without this entry an account in another currency may stand at zero, or no longer. */
const closeForeign = (sqlite: Database.Database, entry: { date: string; lines: TakenLine[] }) =>
  closeEmptiedAccounts(sqlite, foreignBankLedgers(sqlite, entry.lines.map((line) => line.account_id)).keys(), entry.date);

/**
 * Empties the entry of a document that is edited. The caller posts the new
 * version afterwards, in the same transaction: `postTransaction` fills an empty
 * entry and keeps its number, so a bank line matched to it stays matched. VAT
 * rows are replaced by `replaceTaxEntries`, or stay when the figures do.
 */
export function takeBackPosting(sqlite: Database.Database, input: { sourceType: AmendableSourceType; documentId: string; documentLabel: string; documentNumber: string }) {
  const entry = readEntry(sqlite, input.sourceType, input.documentId);
  if (!entry) throw new Error(`The posted journal entry for ${input.documentLabel} ${input.documentNumber} could not be found.`);
  assertDateNotLocked(sqlite, entry.date, input.documentLabel);
  assertVersionKept(sqlite, input.sourceType, input.documentId, entry.number);
  sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id = ?").run(entry.id);
  closeForeign(sqlite, entry);
  return { entryId: entry.id, entryNumber: entry.number, lines: entry.lines };
}

/**
 * Takes an entry and its VAT rows out of the books: of a document that is
 * voided, or of an exchange difference that no longer is one. Returns what
 * stood in it; null when there was none.
 */
export function removePosting(sqlite: Database.Database, sourceType: string, sourceId: string, options: { /** It stands in the kept version of the document it belongs to. */ kept?: boolean } = {}) {
  const entry = readEntry(sqlite, sourceType, sourceId);
  if (!entry) return null;
  assertDateNotLocked(sqlite, entry.date);
  assertVersionKept(sqlite, sourceType, sourceId, entry.number);
  if (!options.kept && !isHistoryType(sourceType)) keepEntry(sqlite, sourceType, sourceId);
  sqlite.prepare("DELETE FROM tax_entries WHERE source_type = ? AND source_id = ?").run(sourceType, sourceId);
  sqlite.prepare("DELETE FROM vat_data_review WHERE source_type = ? AND source_id = ?").run(sourceType, sourceId);
  sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id = ?").run(entry.id);
  sqlite.prepare("DELETE FROM journal_entries WHERE id = ?").run(entry.id);
  closeForeign(sqlite, entry);
  return { entryNumber: entry.number, date: entry.date, lines: entry.lines };
}

/**
 * The one entry that is not overwritten: an exchange difference in a closed
 * month that changes because credit was used later. The month stays as it is,
 * the entry is taken back on an open day, and the new one follows. Both keep the
 * allocation's id with a running number behind it.
 */
export function takeBackOnOpenDay(sqlite: Database.Database, input: { sourceType: AmendableSourceType; documentId: string; documentNumber: string; date: string }) {
  const original = readEntry(sqlite, input.sourceType, input.documentId);
  if (!original) return;
  const before = sqlite.prepare("SELECT COUNT(*) FROM journal_entries WHERE source_type = ? AND substr(source_id, 1, ?) = ?")
    .pluck().get(`${input.sourceType}_superseded`, input.documentId.length + 1, `${input.documentId}:`) as number;
  const sourceId = `${input.documentId}:${before + 1}`;
  sqlite.prepare("UPDATE journal_entries SET source_type = ?, source_id = ? WHERE id = ?").run(`${input.sourceType}_superseded`, sourceId, original.id);
  reverseTransaction(sqlite, {
    originalSourceType: `${input.sourceType}_superseded`, originalSourceId: sourceId,
    reversalSourceType: `${input.sourceType}_amendment`, reversalSourceId: sourceId,
    date: input.date, description: `Exchange difference of ${input.documentNumber} taken back (${original.number})`,
  });
}

type LineSnapshot = {
  description: string;
  /** Its bold words and lists, as stored: they change what is printed. */
  descriptionRich: string | null;
  quantityMicros: number;
  unitPriceMinor: number;
  accountId: string;
  taxCodeId: string;
  netAmountMinor: number;
  taxAmountMinor: number;
  grossAmountMinor: number;
};

export type DocumentSnapshot = {
  date: string;
  taxDate: string;
  partyId: string;
  currencyCode: string;
  exchangeRateToBase: string;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  baseTotalMinor: number;
  lines: LineSnapshot[];
};

function sameLine(a: LineSnapshot, b: LineSnapshot) {
  return a.description === b.description
    && a.descriptionRich === b.descriptionRich
    && a.quantityMicros === b.quantityMicros
    && a.unitPriceMinor === b.unitPriceMinor
    && a.accountId === b.accountId
    && a.taxCodeId === b.taxCodeId
    && a.netAmountMinor === b.netAmountMinor
    && a.taxAmountMinor === b.taxAmountMinor;
}

/**
 * Before/after figures and a positional line diff for the activity log, so the
 * audit trail shows what an amendment changed without opening the journals.
 */
export function describeAmendment(before: DocumentSnapshot, after: DocumentSnapshot) {
  const lineChanges: Array<{
    position: number;
    change: "added" | "removed" | "changed";
    description: string;
    beforeGrossMinor?: number;
    afterGrossMinor?: number;
  }> = [];
  const count = Math.max(before.lines.length, after.lines.length);
  for (let index = 0; index < count; index += 1) {
    const oldLine = before.lines[index];
    const newLine = after.lines[index];
    if (oldLine && !newLine) {
      lineChanges.push({ position: index + 1, change: "removed", description: oldLine.description, beforeGrossMinor: oldLine.grossAmountMinor });
    } else if (!oldLine && newLine) {
      lineChanges.push({ position: index + 1, change: "added", description: newLine.description, afterGrossMinor: newLine.grossAmountMinor });
    } else if (oldLine && newLine && !sameLine(oldLine, newLine)) {
      lineChanges.push({
        position: index + 1,
        change: "changed",
        description: newLine.description,
        beforeGrossMinor: oldLine.grossAmountMinor,
        afterGrossMinor: newLine.grossAmountMinor,
      });
    }
  }
  const counts = { added: 0, removed: 0, changed: 0 };
  for (const change of lineChanges) counts[change.change] += 1;
  const parts = (Object.keys(counts) as Array<keyof typeof counts>)
    .filter((key) => counts[key] > 0)
    .map((key) => `${counts[key]} line${counts[key] === 1 ? "" : "s"} ${key}`);
  const pick = (snapshot: DocumentSnapshot) => ({
    date: snapshot.date,
    taxDate: snapshot.taxDate,
    partyId: snapshot.partyId,
    currency: snapshot.currencyCode,
    exchangeRateToBase: snapshot.exchangeRateToBase,
    netMinor: snapshot.subtotalMinor,
    vatMinor: snapshot.taxMinor,
    totalMinor: snapshot.totalMinor,
    baseTotalMinor: snapshot.baseTotalMinor,
    lineCount: snapshot.lines.length,
  });
  return {
    before: pick(before),
    after: pick(after),
    lineChanges,
    lineChangeSummary: parts.length > 0 ? parts.join(", ") : "no line changes",
    currencyChanged: before.currencyCode !== after.currencyCode || before.exchangeRateToBase !== after.exchangeRateToBase,
  };
}
