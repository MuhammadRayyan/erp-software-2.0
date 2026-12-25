import type Database from "better-sqlite3";
import type { MutableSourceType, SourceChange } from "@/modules/documents/source-mutability";
import { locksSource, type EInvoiceStatus } from "@/modules/einvoicing/domain/status";
import { lockMessage } from "@/modules/einvoicing/domain/status-words";

/**
 * Why the e-invoice state of a document blocks `change`, or null when it does
 * not (plan 6.2 step 8). Called by assertSourceMutable() from every writer of
 * sales invoices and credit notes; the v53 triggers back it up in the database.
 * Which statuses lock is decided by locksSource() (domain/status.ts), the same
 * function the lists use; the words come from domain/status-words.ts.
 *
 * - Sending, sent, delivered, not sent yet (retrying) and on hold block fiscal
 *   changes, void and delete. `internal` changes (ledger accounts, projects)
 *   stay allowed: they never reach the customer or the FTA.
 * - Except a document waiting to be sent while the platform admin has switched
 *   the account's e-invoicing module off (owner decision 2026-12-16): nothing
 *   is being sent then, so the document changes like a Ready one and
 *   assertSourceMutable() takes it back off the queue first. `moduleOn` is
 *   asked only for a Queued document.
 * - Rejected blocks too, unless the provider refused it before transmission
 *   (a validation rejection): then it may be corrected and resent with the
 *   same number.
 */
export function eInvoiceLockReason(
  sqlite: Database.Database,
  sourceType: MutableSourceType,
  sourceId: string,
  change: SourceChange,
  moduleOn: () => boolean,
): string | null {
  if (change === "internal" || change === "post") return null;
  const row = sqlite.prepare("SELECT status, rejection_stage FROM einvoice_documents WHERE source_type = ? AND source_id = ?")
    .get(sourceType, sourceId) as { status: EInvoiceStatus; rejection_stage: string | null } | undefined;
  if (!row || !locksSource({ status: row.status, rejectionStage: row.rejection_stage })) return null;
  if (row.status === "Queued" && !moduleOn()) return null;
  return lockMessage(sourceType, row.status, row.rejection_stage);
}
