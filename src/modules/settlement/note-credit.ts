import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getBusinessTodayIso } from "@/core/format";
import { supersedePosting } from "@/modules/accounting/services/posting-amendment-service";
import { reverseTransaction } from "@/modules/accounting/services/posting-service";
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
 * exchange entry. The caller has checked party, currency and amount.
 */
export function allocateNoteCredit(sqlite: Database.Database, config: SettlementConfig, state: CreditState, document: NoteDocument, amountMinor: number) {
  const t = sideSql[config.partyType];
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
  const date = state.date > document.invoice_date ? state.date : document.invoice_date;
  if (existing) {
    sqlite.prepare(`
      UPDATE ${t.noteAllocationTable} SET amount_minor = amount_minor + ?,${foreign.length ? " foreign_amount_allocated = foreign_amount_allocated + ?," : ""}
        base_carrying_amount_released = base_carrying_amount_released + ?, settlement_base_amount = COALESCE(settlement_base_amount, base_carrying_amount_released) + ?,
        realized_fx_amount = realized_fx_amount + ?
      WHERE id = ?
    `).run(amountMinor, ...foreign, released, consumed, realizedFx, allocationId);
    if (realizedFx !== 0) supersedeNoteFx(sqlite, config.partyType, allocationId, state.number, date);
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

const hasEntry = (sqlite: Database.Database, sourceType: string, sourceId: string) =>
  Boolean(sqlite.prepare("SELECT 1 FROM journal_entries WHERE source_type = ? AND source_id = ?").get(sourceType, sourceId));

function supersedeNoteFx(sqlite: Database.Database, side: PartySide, allocationId: string, noteNumber: string, taxDate: string) {
  const sourceType = sideSql[side].noteFxSourceType;
  if (hasEntry(sqlite, sourceType, allocationId)) {
    supersedePosting(sqlite, { sourceType, documentId: allocationId, documentLabel: "exchange difference of", documentNumber: noteNumber, taxDate });
  }
}

/**
 * Before a posted note is edited or voided: takes back the exchange difference
 * booked beside it for the document it was issued against (only credit that
 * went on there later has one, see `reapplySourceNotes`).
 */
export function undoSourceNoteFx(sqlite: Database.Database, side: PartySide, noteId: string, noteNumber: string, reason: "edit" | "void") {
  const t = sideSql[side];
  const allocations = sqlite.prepare(`
    SELECT a.id FROM ${t.noteAllocationTable} a INNER JOIN ${t.noteTable} n ON n.id = a.${t.noteAllocationColumn}
    WHERE n.id = ? AND a.${t.allocationDocumentColumn} = n.${t.noteSourceColumn}
  `).all(noteId) as { id: string }[];
  for (const { id } of allocations) {
    if (!hasEntry(sqlite, t.noteFxSourceType, id)) continue;
    const today = getBusinessTodayIso();
    if (reason === "edit") supersedeNoteFx(sqlite, side, id, noteNumber, today);
    else reverseTransaction(sqlite, {
      originalSourceType: t.noteFxSourceType, originalSourceId: id,
      reversalSourceType: `${t.noteFxSourceType}_void`, reversalSourceId: id,
      date: today, description: `Reverse FX on credit applied from ${noteNumber}`,
    });
  }
}

export type ReappliedCredit = { noteId: string; noteNumber: string; documentId: string; documentNumber: string; amountMinor: number; currencyCode: string };

/**
 * After money came off invoices or bills (a receipt voided or edited, an
 * allocation removed): a posted credit or debit note issued against one of
 * them covers what is open again, as far as its credit goes. An invoice that
 * was cancelled while paid would otherwise turn up as unpaid. Runs in the
 * caller's transaction; the caller logs what it returns.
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
      const state = getCreditState(sqlite, config.partyType, "note", id)!;
      const amountMinor = Math.min(state.unallocatedMinor, getOpenState(sqlite, config, documentId).foreign_open_minor);
      if (amountMinor <= 0) continue;
      allocateNoteCredit(sqlite, config, state, document, amountMinor);
      applied.push({ noteId: id, noteNumber: state.number, documentId, documentNumber: document.number, amountMinor, currencyCode: state.currencyCode });
    }
  }
  return applied;
}

/** One line in the note's history and one in the document's. */
export function logReappliedCredit(businessId: string, userId: string, sqlite: Database.Database, side: PartySide, rows: readonly ReappliedCredit[]) {
  const t = sideSql[side];
  for (const row of rows) {
    const amount = formatMinor(sqlite, row.amountMinor, row.currencyCode);
    const details = { documentId: row.documentId, noteId: row.noteId, amountMinor: row.amountMinor, currency: row.currencyCode };
    recordActivity(businessId, {
      userId, action: "updated", entityType: t.noteEntityType, entityId: row.noteId, entityNumber: row.noteNumber,
      summary: `Applied ${amount} of ${row.noteNumber} credit to ${row.documentNumber}, which it was issued against`, details, sqlite,
    });
    recordActivity(businessId, {
      userId, action: "updated", entityType: t.documentEntityType, entityId: row.documentId, entityNumber: row.documentNumber,
      summary: `${row.noteNumber} now covers ${amount} of ${row.documentNumber}, because money was taken off it`, details, sqlite,
    });
  }
}
