import type Database from "better-sqlite3";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { getCurrency } from "@/modules/currency/currency";
import { formatMinor, getCreditState, sideSql, type CreditSourceKind, type PartySide } from "./credit-sources";
import { applyPartyCredit } from "./party-credit-service";

/**
 * The corrected copy of a cancelled invoice or bill takes over the money that
 * was on the original: it was paid for this very job.
 */

type Source = { kind: CreditSourceKind; id: string; amountMinor: number };
type Document = { number: string; partyId: string; currencyCode: string; date: string; status: string; replacesId: string | null; voidedAt: string | null };

function readDocument(sqlite: Database.Database, side: PartySide, id: string) {
  const t = sideSql[side];
  return sqlite.prepare(`SELECT ${t.documentNumberColumn} AS number, ${t.partyColumn} AS partyId, currency_code AS currencyCode, invoice_date AS date,
      document_status AS status, replaces_invoice_id AS replacesId, voided_at AS voidedAt FROM ${t.documentTable} WHERE id = ?`).get(id) as Document | undefined;
}

/**
 * Where the money of the original lies now: on the notes that cancelled it, or,
 * when a bill was voided with its copy, on the payments and other notes that
 * came off it in that moment (`cancelOrCorrectInvoice`). What somebody took off
 * by hand on another day was not meant for this job any more.
 */
function moneyOfOriginal(sqlite: Database.Database, side: PartySide, originalId: string, original: Document): Source[] {
  const t = sideSql[side];
  if (original.status !== "void" || !original.voidedAt) {
    const notes = sqlite.prepare(`SELECT id FROM ${t.noteTable} WHERE ${t.noteSourceColumn} = ? AND document_status = 'posted'`).pluck().all(originalId) as string[];
    return notes.map((id) => ({ kind: "note", id, amountMinor: Number.MAX_SAFE_INTEGER }));
  }
  const since = new Date(Date.parse(original.voidedAt) - 60_000).toISOString();
  return sqlite.prepare(`SELECT source_kind AS kind, source_id AS id, amount_minor AS amountMinor, MAX(rowid) FROM credit_allocation_removals
    WHERE side = ? AND document_id = ? AND removed_at BETWEEN ? AND ? GROUP BY source_kind, source_id`).all(side, originalId, since, original.voidedAt) as Source[];
}

/**
 * Puts it on a corrected copy that is being posted, up to its total. Nothing
 * for a copy that is for another party or in another currency now, and nothing
 * of a receipt or note whose day is in a closed period. Runs in the caller's
 * transaction.
 */
export function payCopyFromOriginal(businessId: string, userId: string, sqlite: Database.Database, side: PartySide, copyId: string) {
  if (!sqlite.inTransaction) throw new Error("Money must be moved inside a database transaction.");
  const copy = readDocument(sqlite, side, copyId);
  const original = copy?.replacesId ? readDocument(sqlite, side, copy.replacesId) : undefined;
  if (!copy?.replacesId || !original || copy.partyId !== original.partyId || copy.currencyCode !== original.currencyCode) return;
  const t = sideSql[side];
  const minorUnit = getCurrency(sqlite, copy.currencyCode, false).minor_unit;
  let dueMinor = sqlite.prepare(`SELECT total_minor FROM ${t.documentTable} WHERE id = ?`).pluck().get(copyId) as number;
  const sources = moneyOfOriginal(sqlite, side, copy.replacesId, original)
    .flatMap((source) => {
      const state = getCreditState(sqlite, side, source.kind, source.id);
      return state?.documentStatus === "posted" && state.unallocatedMinor > 0 ? [{ state, amountMinor: Math.min(source.amountMinor, state.unallocatedMinor) }] : [];
    })
    .sort((a, b) => a.state.date.localeCompare(b.state.date) || a.state.number.localeCompare(b.state.number));
  for (const { state, amountMinor } of sources) {
    const minor = Math.min(amountMinor, dueMinor);
    if (minor <= 0 || closedPeriodText(sqlite, state.date > copy.date ? state.date : copy.date)) continue;
    applyPartyCredit(businessId, userId, side, { sourceKind: state.kind, sourceId: state.sourceId, documentId: copyId, amount: minorToCurrencyInput(minor, minorUnit) });
    dueMinor -= minor;
  }
}

/** Of a copy posted just now: "AED 3,000.00 already received was put on it", or null. */
export function putOnCopyText(sqlite: Database.Database, side: PartySide, copyId: string): string | null {
  const copy = readDocument(sqlite, side, copyId);
  if (!copy?.replacesId || copy.status !== "posted") return null;
  const t = sideSql[side];
  const on = (table: string, column: string, amount: string) =>
    sqlite.prepare(`SELECT COALESCE(SUM(${amount}), 0) FROM ${table} WHERE ${column} = ?`).pluck().get(copyId) as number;
  const minor = on(t.noteAllocationTable, t.allocationDocumentColumn, "amount_minor")
    + on(t.paymentAllocationTable, t.allocationDocumentColumn, "COALESCE(foreign_amount_allocated, amount_minor)");
  return minor > 0 ? `${formatMinor(sqlite, minor, copy.currencyCode)} already ${side === "customer" ? "received" : "paid"} was put on it` : null;
}
