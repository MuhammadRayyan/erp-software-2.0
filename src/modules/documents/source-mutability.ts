import type Database from "better-sqlite3";
import { eInvoiceLockReason } from "@/modules/einvoicing/guard";

/** Sales documents that can be issued as e-invoices. */
export type MutableSourceType = "sales_invoice" | "sales_credit_note";

/**
 * What a writer is about to do to a document:
 * - `fiscal`: amounts, tax, parties, dates, items or lines change (an amendment);
 * - `internal`: only ledger accounts or projects change (Find & Recode), which
 *   never alters what the customer or the FTA received;
 * - `void` / `delete` / `post`: status changes.
 */
export type SourceChange = "fiscal" | "internal" | "void" | "delete" | "post";

export class SourceLockedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SourceLockedError";
  }
}

/**
 * The single guard every writer of sales invoices and credit notes calls before
 * changing an existing document (enforced in CI by scripts/check-source-mutability.mjs).
 * Phase 0 only defines the seam; Phase 1 plugs in the e-invoice status, after which a
 * submitted or accepted document can no longer change and must be corrected by credit note.
 */
export function assertSourceMutable(
  sqlite: Database.Database,
  sourceType: MutableSourceType,
  sourceId: string,
  change: SourceChange,
) {
  const reason = eInvoiceLockReason(sqlite, sourceType, sourceId, change);
  if (reason) throw new SourceLockedError(reason);
}
