import type Database from "better-sqlite3";
import { allocateDocumentNumber } from "../../src/modules/accounting/services/numbering-service";

const NUMBERS = { receipts: ["receipt_number", "receipt"], supplier_payments: ["payment_number", "supplierPayment"], customer_refunds: ["refund_number", "supplierPayment"], supplier_refunds: ["refund_number", "receipt"] } as const;

/**
 * Receipts, payments and refunds are posted as they are saved, but older
 * businesses hold drafts of them: a draft reference for a number, and what
 * they settle only planned, without a trace in the ledger.
 */
export function asOldDraft(sqlite: Database.Database, table: keyof typeof NUMBERS, id: string, status = "draft") {
  const [column, series] = NUMBERS[table];
  const shares = table === "receipts" ? "receipt_allocations WHERE receipt_id" : "supplier_payment_allocations WHERE payment_id";
  // Its own entry, and the exchange differences booked on a later invoice's day.
  const entries = sqlite.prepare(`SELECT id FROM journal_entries WHERE source_id = ? OR source_id IN (SELECT id FROM ${shares} = ?)`).pluck().all(id, id) as string[];
  for (const entry of entries) {
    sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id = ?").run(entry);
    sqlite.prepare("DELETE FROM journal_entries WHERE id = ?").run(entry);
  }
  const reference = allocateDocumentNumber(sqlite, series, false);
  sqlite.prepare(`UPDATE ${table} SET ${column} = ?, document_status = ?, posted_at = NULL WHERE id = ?`).run(reference, status, id);
  if (table === "receipts" || table === "supplier_payments") sqlite.prepare(`UPDATE ${table} SET draft_number = ? WHERE id = ?`).run(reference, id);
  return id;
}
