import type Database from "better-sqlite3";
import type { MutableSourceType, SourceChange } from "@/modules/documents/source-mutability";

const LABEL: Record<MutableSourceType, string> = { sales_invoice: "invoice", sales_credit_note: "credit note" };

/**
 * Why the e-invoice state of a document blocks `change`, or null when it does
 * not (plan 6.2 step 8). Called by assertSourceMutable() from every writer of
 * sales invoices and credit notes; the v53 triggers back it up in the database.
 *
 * - Queued, Submitting, Submitted, Accepted, Failed (retrying) and Held block
 *   fiscal changes, void and delete. `internal` changes (ledger accounts,
 *   projects) stay allowed: they never reach the customer or the FTA.
 * - Except Queued while the platform admin has switched the account's
 *   e-invoicing module off (owner decision 2026-12-16): nothing is being sent
 *   then, so the document changes like a Ready one and assertSourceMutable()
 *   takes it back off the queue first. `moduleOn` is asked only for a Queued
 *   document.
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
    .get(sourceType, sourceId) as { status: string; rejection_stage: string | null } | undefined;
  if (!row) return null;
  const label = LABEL[sourceType];
  const correction = sourceType === "sales_invoice"
    ? "Correct it with a credit note (Cancel with Credit Note issues a full one)."
    : "Correct it with a new invoice or credit note.";
  switch (row.status) {
    case "Queued":
      if (!moduleOn()) return null;
      return `This ${label} is queued for e-invoice submission. Cancel the submission first, then edit it.`;
    case "Submitting":
    case "Submitted":
      return `This ${label} has been sent as an e-invoice and can no longer be changed. ${correction}`;
    case "Accepted":
      return `This ${label} was accepted as an e-invoice and can no longer be changed. ${correction}`;
    case "Failed":
      return `This ${label} is being retried for e-invoice submission and may already have reached the provider. It cannot be changed. ${correction}`;
    case "Held":
      return `This ${label}'s e-invoice is held (restored from a backup). Release or review it in E-invoicing before changing the document.`;
    case "Rejected":
      return row.rejection_stage === "provider"
        ? null
        : `This ${label}'s e-invoice was rejected after it was transmitted (${row.rejection_stage ?? "unknown"} stage). ${correction}`;
    default:
      return null;
  }
}
