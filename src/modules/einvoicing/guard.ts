import type Database from "better-sqlite3";
import type { MutableSourceType, SourceChange } from "@/modules/documents/source-mutability";

/**
 * Why the e-invoice state of a document blocks `change`, or null when it does not.
 *
 * Phase 0: e-invoicing is not live, so nothing is locked. Phase 1 reads
 * einvoice_documents.status here: Queued/Submitting/Submitted/Accepted (and
 * Failed while retrying) block `fiscal`, `void` and `delete`; `internal`
 * changes (accounts, projects) stay allowed.
 */
export function eInvoiceLockReason(
  _sqlite: Database.Database,
  _sourceType: MutableSourceType,
  _sourceId: string,
  _change: SourceChange,
): string | null {
  return null;
}
