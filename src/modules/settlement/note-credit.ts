import { takeOutBeside, type VoidDay } from "@/modules/accounting/services/void-day-service";
import { currentActor } from "@/core/db/actor";
import { keepVersion } from "@/modules/history/history-service";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { isDateLocked, openDateFor } from "@/modules/accounting/services/financial-lock-service";
import { removePosting, takeBackOnOpenDay } from "@/modules/accounting/services/posting-amendment-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { proportionalCarryingRelease } from "@/modules/currency/conversion";
import { formatMinor, getCreditState, sideSql, type CreditState, type PartySide } from "./credit-sources";
import { getOpenState, postCreditAllocationFx, type SettlementConfig } from "./settlement-service";

/** Settling an invoice or bill with what is left of a credit or debit note. */

type NoteDocument = { id: string; number: string; invoice_date: string };

/**
 * Puts part of a note's credit on a document and books the exchange
 * difference. A note already on that document (the one it was issued against)
 * gets a larger allocation: there is one per note and document, with one live
 * exchange entry. The caller has checked party, currency and amount. That entry
 * belongs to the later of the two dates; when a note steps in by itself that may
 * be in a closed period, and then it goes to an open day.
 */
export function allocateNoteCredit(sqlite: Database.Database, config: SettlementConfig, state: CreditState, document: NoteDocument, amountMinor: number) {
  const t = sideSql[config.partyType];
  keepVersion(sqlite, { type: config.partyType === "customer" ? "sales_credit_note" : "debit_note", id: state.sourceId, action: "edited" });
  const open = getOpenState(sqlite, config, document.id);
  const released = proportionalCarryingRelease(amountMinor, open.foreign_open_minor, open.base_carrying_minor);
  const consumed = proportionalCarryingRelease(amountMinor, state.unallocatedMinor, state.unallocatedBaseMinor);
  const realizedFx = consumed - released;
  const existing = sqlite.prepare(`
    SELECT id, realized_fx_amount AS fx FROM ${t.noteAllocationTable} WHERE ${t.noteAllocationColumn} = ? AND ${t.allocationDocumentColumn} = ?
  `).get(state.sourceId, document.id) as { id: string; fx: number } | undefined;
  const allocationId = existing?.id ?? randomUUID();
  // Only credit notes keep the amount in a column of its own as well.
  const foreign = config.partyType === "customer" ? [amountMinor] : [];
  const date = openDateFor(sqlite, state.date > document.invoice_date ? state.date : document.invoice_date);
  if (existing) {
    sqlite.prepare(`
      UPDATE ${t.noteAllocationTable} SET amount_minor = amount_minor + ?,${foreign.length ? " foreign_amount_allocated = foreign_amount_allocated + ?," : ""}
        base_carrying_amount_released = base_carrying_amount_released + ?, settlement_base_amount = COALESCE(settlement_base_amount, base_carrying_amount_released) + ?,
        realized_fx_amount = realized_fx_amount + ?
      WHERE id = ?
    `).run(amountMinor, ...foreign, released, consumed, realizedFx, allocationId);
    if (realizedFx !== 0) supersedeNoteFx(sqlite, config.partyType, allocationId, state.number);
  } else {
    const columns = ["id", t.noteAllocationColumn, t.allocationDocumentColumn, "amount_minor", ...(foreign.length ? ["foreign_amount_allocated"] : []), "base_carrying_amount_released", "settlement_base_amount", "realized_fx_amount"];
    sqlite.prepare(`INSERT INTO ${t.noteAllocationTable} (${columns.join(", ")}) VALUES (${columns.map(() => "?").join(", ")})`)
      .run(allocationId, state.sourceId, document.id, amountMinor, ...foreign, released, consumed, realizedFx);
  }
  if (realizedFx !== 0) {
    postCreditAllocationFx(sqlite, config, {
      allocationId, paymentNumber: state.number, partyId: state.partyId, documentNumber: document.number, date,
      realizedFxMinor: realizedFx + (existing?.fx ?? 0),
    }, t.noteFxSourceType);
  }
  return { allocationId };
}

const entryDate = (sqlite: Database.Database, sourceType: string, sourceId: string) =>
  sqlite.prepare("SELECT date FROM journal_entries WHERE source_type = ? AND source_id = ?").pluck().get(sourceType, sourceId) as string | undefined;

function supersedeNoteFx(sqlite: Database.Database, side: PartySide, allocationId: string, noteNumber: string) {
  const sourceType = sideSql[side].noteFxSourceType;
  const booked = entryDate(sqlite, sourceType, allocationId);
  if (!booked) return;
  if (isDateLocked(sqlite, booked)) takeBackOnOpenDay(sqlite, { sourceType, documentId: allocationId, documentNumber: noteNumber, date: openDateFor(sqlite, booked) });
  else removePosting(sqlite, sourceType, allocationId);
}

/** The same when the note is voided: its differences leave the books on the day it does. */
export function takeOutSourceNoteFx(sqlite: Database.Database, side: PartySide, noteId: string, day: VoidDay) {
  const type = sideSql[side].noteFxSourceType;
  for (const id of ownAllocationsOf(sqlite, side, noteId)) {
    if (!day.stays) removeOldPairs(sqlite, type, id);
    takeOutBeside(sqlite, type, id, day);
  }
}

/** Differences that were taken back on an open day because their month was closed (`takeBackOnOpenDay`): gone with the note once both days are open. */
function removeOldPairs(sqlite: Database.Database, sourceType: string, allocationId: string) {
  const entries = sqlite.prepare("SELECT source_type AS type, source_id AS id, date FROM journal_entries WHERE source_type IN (?, ?) AND source_id GLOB ?")
    .all(`${sourceType}_superseded`, `${sourceType}_amendment`, `${allocationId}:*`) as { type: string; id: string; date: string }[];
  for (const pair of Map.groupBy(entries, (entry) => entry.id).values()) {
    if (pair.length === 2 && !pair.some((entry) => isDateLocked(sqlite, entry.date))) for (const entry of pair) removePosting(sqlite, entry.type, entry.id);
  }
}

const ownAllocationsOf = (sqlite: Database.Database, side: PartySide, noteId: string) => {
  const t = sideSql[side];
  return sqlite.prepare(`
    SELECT a.id FROM ${t.noteAllocationTable} a INNER JOIN ${t.noteTable} n ON n.id = a.${t.noteAllocationColumn}
    WHERE n.id = ? AND a.${t.allocationDocumentColumn} = n.${t.noteSourceColumn}
  `).pluck().all(noteId) as string[];
};

/**
 * Before a posted note is edited: takes back the exchange difference
 * booked beside it for the document it was issued against (only credit that
 * went on there later has one, see `reapplySourceNotes`).
 */
export function undoSourceNoteFx(sqlite: Database.Database, side: PartySide, noteId: string, noteNumber: string) {
  const t = sideSql[side];
  for (const id of ownAllocationsOf(sqlite, side, noteId)) {
    if (entryDate(sqlite, t.noteFxSourceType, id)) supersedeNoteFx(sqlite, side, id, noteNumber);
  }
}

export type ReappliedCredit = {
  noteId: string; noteNumber: string; documentId: string; documentNumber: string; amountMinor: number; currencyCode: string;
  /** The corrected copy the credit had gone on to, and how much of it came back from there. */
  from?: { id: string; number: string; amountMinor: number };
};

/**
 * The money of a cancelled invoice went on to its corrected copy
 * (copy-credit.ts). When that money turns out not to be there (the receipt is
 * deleted, a cheque bounced), it is the copy that is unpaid, not the invoice
 * that was cancelled: the note comes off the copy as far as the original needs
 * it. The caller covers the original with what is free then, and calls `rest`
 * for what can go back on the copy.
 */
function takeBackFromCopy(sqlite: Database.Database, config: SettlementConfig, note: CreditState, documentId: string) {
  const t = sideSql[config.partyType];
  const row = sqlite.prepare(`
    SELECT a.id, a.amount_minor AS amountMinor, a.base_carrying_amount_released AS released, COALESCE(a.settlement_base_amount, a.base_carrying_amount_released) AS consumed,
      COALESCE(a.realized_fx_amount, 0) AS fx, d.id AS copyId, d.${t.documentNumberColumn} AS number, d.invoice_date
    FROM ${t.noteAllocationTable} a INNER JOIN ${t.documentTable} d ON d.id = a.${t.allocationDocumentColumn} AND d.document_status = 'posted' AND d.replaces_invoice_id = ?
    WHERE a.${t.noteAllocationColumn} = ? LIMIT 1
  `).get(documentId, note.sourceId) as { id: string; amountMinor: number; released: number; consumed: number; fx: number; copyId: string; number: string; invoice_date: string } | undefined;
  if (!row) return null;
  keepVersion(sqlite, { type: config.partyType === "customer" ? "sales_credit_note" : "debit_note", id: note.sourceId, action: "edited" });
  supersedeNoteFx(sqlite, config.partyType, row.id, note.number);
  sqlite.prepare(`
    INSERT INTO credit_allocation_removals (id, side, source_kind, source_id, allocation_id, document_id, amount_minor, base_carrying_amount_released, settlement_base_amount, realized_fx_amount, allocation_date, removed_by, removed_at)
    VALUES (?, ?, 'note', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), config.partyType, note.sourceId, row.id, row.copyId, row.amountMinor, row.released, row.consumed, row.fx, note.date > row.invoice_date ? note.date : row.invoice_date, currentActor() ?? "", new Date().toISOString());
  sqlite.prepare(`DELETE FROM ${t.noteAllocationTable} WHERE id = ?`).run(row.id);
  const rest = () => {
    const state = getCreditState(sqlite, config.partyType, "note", note.sourceId)!;
    const backMinor = Math.min(row.amountMinor, state.unallocatedMinor);
    if (backMinor > 0) allocateNoteCredit(sqlite, config, state, { id: row.copyId, number: row.number, invoice_date: row.invoice_date }, backMinor);
    return { id: row.copyId, number: row.number, amountMinor: row.amountMinor - Math.max(0, backMinor) };
  };
  return { rest };
}

/**
 * After invoices or bills opened again, or a note issued against one got credit
 * back: a posted credit or debit note covers what is open on the document it was
 * issued against, as far as its credit goes. An invoice that was cancelled while
 * paid would otherwise turn up as unpaid beside the credit that cancels it.
 *
 * Call it with those documents whenever money comes off them (a receipt voided
 * or edited, an allocation removed), another of their notes is made smaller or
 * voided, or their total is raised; and with `sourceDocumentsOf` when a refund of
 * a note, or a note's use on another document, is undone. Runs in the caller's
 * transaction; the caller logs what it returns.
 */
export function reapplySourceNotes(sqlite: Database.Database, config: SettlementConfig, documentIds: readonly string[]): ReappliedCredit[] {
  if (!sqlite.inTransaction) throw new Error("Credit must be applied inside a database transaction.");
  const t = sideSql[config.partyType];
  const applied: ReappliedCredit[] = [];
  for (const documentId of new Set(documentIds)) {
    const document = sqlite.prepare(`SELECT id, ${t.documentNumberColumn} AS number, invoice_date FROM ${t.documentTable} WHERE id = ? AND document_status = 'posted'`)
      .get(documentId) as NoteDocument | undefined;
    if (!document) continue;
    const notes = sqlite.prepare(`SELECT id FROM ${t.noteTable} WHERE ${t.noteSourceColumn} = ? AND document_status = 'posted' ORDER BY ${t.noteDateColumn}, created_at`)
      .all(documentId) as { id: string }[];
    for (const { id } of notes) {
      let state = getCreditState(sqlite, config.partyType, "note", id)!;
      const back = getOpenState(sqlite, config, documentId).foreign_open_minor > state.unallocatedMinor ? takeBackFromCopy(sqlite, config, state, documentId) : null;
      if (back) state = getCreditState(sqlite, config.partyType, "note", id)!;
      const amountMinor = Math.min(state.unallocatedMinor, getOpenState(sqlite, config, documentId).foreign_open_minor);
      if (amountMinor <= 0) continue;
      allocateNoteCredit(sqlite, config, state, document, amountMinor);
      const from = back?.rest();
      applied.push({ noteId: id, noteNumber: state.number, documentId, documentNumber: document.number, amountMinor, currencyCode: state.currencyCode, ...(from ? { from } : {}) });
      // The copy may be cancelled itself, with a copy of its own.
      if (from) applied.push(...reapplySourceNotes(sqlite, config, [from.id]));
    }
  }
  return applied;
}

/** The documents these notes were issued against. */
export function sourceDocumentsOf(sqlite: Database.Database, side: PartySide, noteIds: readonly string[]): string[] {
  const t = sideSql[side];
  const source = sqlite.prepare(`SELECT ${t.noteSourceColumn} FROM ${t.noteTable} WHERE id = ?`).pluck();
  return noteIds.flatMap((id) => (source.get(id) as string | null | undefined) ?? []);
}

/** `reapplySourceNotes` with its activity, for the services of notes and invoices. */
export function coverWithSourceNotes(businessId: string, userId: string, sqlite: Database.Database, config: SettlementConfig, documentIds: readonly string[]) {
  logReappliedCredit(businessId, userId, sqlite, config.partyType, reapplySourceNotes(sqlite, config, documentIds));
}

/** One line in the note's history and one in the document's. */
export function logReappliedCredit(businessId: string, userId: string, sqlite: Database.Database, side: PartySide, rows: readonly ReappliedCredit[]) {
  const t = sideSql[side];
  for (const row of rows) {
    const amount = formatMinor(sqlite, row.amountMinor, row.currencyCode);
    const details = { documentId: row.documentId, noteId: row.noteId, amountMinor: row.amountMinor, currency: row.currencyCode };
    recordActivity(businessId, {
      userId, action: "updated", entityType: t.noteEntityType, entityId: row.noteId, entityNumber: row.noteNumber,
      summary: `Used ${amount} of ${row.noteNumber} on ${row.documentNumber}, which it was issued against`, details, sqlite,
    });
    recordActivity(businessId, {
      userId, action: "updated", entityType: t.documentEntityType, entityId: row.documentId, entityNumber: row.documentNumber,
      summary: `${row.noteNumber} now covers ${amount} of ${row.documentNumber}, which was open again`, details, sqlite,
    });
    if (row.from) recordActivity(businessId, {
      userId, action: "updated", entityType: t.documentEntityType, entityId: row.from.id, entityNumber: row.from.number,
      summary: `Took ${formatMinor(sqlite, row.from.amountMinor, row.currencyCode)} of ${row.noteNumber} off ${row.from.number}, because ${row.documentNumber} was open again`, details, sqlite,
    });
  }
}
