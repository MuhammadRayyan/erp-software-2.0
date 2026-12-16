import type Database from "better-sqlite3";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import { eInvoiceLockReason } from "@/modules/einvoicing/guard";
import { releaseQueuedForSourceChange } from "@/modules/einvoicing/outbox/document-service";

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

/** Who is changing the document: the queued e-invoice it takes off the queue is logged in their name. */
export type SourceActor = { businessId: string; userId: string };

/**
 * Why `change` is refused for this document, or null when it is allowed.
 * Changes nothing: for pages and pre-checks (what to offer). Writers call
 * assertSourceMutable().
 */
export function sourceLockReason(
  sqlite: Database.Database,
  sourceType: MutableSourceType,
  sourceId: string,
  change: SourceChange,
  businessId: string,
) {
  return eInvoiceLockReason(sqlite, sourceType, sourceId, change, () => eInvoicingAllowedForAccount(businessId));
}

/**
 * The single guard every writer of sales invoices and credit notes calls before
 * changing an existing document (enforced in CI by scripts/check-source-mutability.mjs).
 * A sent or accepted document can no longer change and must be corrected by credit note.
 *
 * Call it inside the writer's transaction: while the account's e-invoicing
 * module is off, a Queued e-invoice is allowed through and taken back to Ready
 * here (logged for `actor`), so the writer's own e-invoice step treats it like
 * any unsent one; if the change then fails, the rollback leaves it Queued.
 */
export function assertSourceMutable(
  sqlite: Database.Database,
  sourceType: MutableSourceType,
  sourceId: string,
  change: SourceChange,
  actor: SourceActor,
) {
  const reason = sourceLockReason(sqlite, sourceType, sourceId, change, actor.businessId);
  if (reason) throw new SourceLockedError(reason);
  // A document still Queued here passed only because the module is off (with it on, Queued is refused above).
  if (change === "fiscal" || change === "void" || change === "delete") releaseQueuedForSourceChange(sqlite, actor, sourceType, sourceId);
}
