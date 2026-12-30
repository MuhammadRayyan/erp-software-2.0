import type Database from "better-sqlite3";
import { runImmediateTransaction } from "@/core/db/business";
import { statusSql } from "@/modules/einvoicing/domain/status";
import type { EInvoiceStatus } from "./document-service";
import { JOB_SUBMIT } from "./job-kinds";

/** On their way to the provider: queued, being sent, or failed (a retry may be due). */
const WAITING_STATUSES: readonly EInvoiceStatus[] = ["Queued", "Submitting", "Failed"];

/** Not with the provider yet: missing data, ready, waiting, or on hold. */
const UNSENT_STATUSES: readonly EInvoiceStatus[] = ["NeedsData", "Ready", ...WAITING_STATUSES, "Held"];

const list = (values: readonly string[]) => values.map((value) => `'${value}'`).join(", ");

/**
 * Holds every e-invoice that was waiting to be sent (Queued, Submitting,
 * Failed → Held, with `reason` as its last error) and cancels the background
 * jobs that would send it: submit only (`jobs: "sending"`; validation never
 * sends, and a held document skips it), or every e-invoice job, status checks
 * included (`"all"`). Nothing else changes:
 * documents already with the provider (Submitted, Accepted, Rejected) keep
 * their status, and the provider settings stay as they are. A held document
 * goes out only when someone releases it. Runs in the caller's transaction,
 * or its own.
 */
export function holdWaitingEInvoices(
  sqlite: Database.Database,
  options: { reason: string; jobReason: string; jobs: "sending" | "all" },
  now = new Date(),
) {
  const nowIso = now.toISOString();
  const kinds = options.jobs === "all" ? "kind LIKE 'einvoice.%'" : `kind = '${JOB_SUBMIT}'`;
  return runImmediateTransaction(sqlite, () => {
    const heldDocuments = sqlite.prepare(`
      UPDATE einvoice_documents
      SET status = 'Held', next_attempt_at = NULL, lease_until = NULL, last_error = ?, updated_at = ?
      WHERE status IN (${list(WAITING_STATUSES)})
    `).run(options.reason, nowIso).changes;
    const cancelledJobs = sqlite.prepare(`
      UPDATE background_jobs SET status = 'dead', last_error = ?, updated_at = ?, finished_at = ?
      WHERE ${kinds} AND status IN ('pending', 'running', 'failed')
    `).run(options.jobReason, nowIso, nowIso).changes;
    return { heldDocuments, cancelledJobs };
  });
}

/** E-invoices of posted documents that have not gone to the provider yet (see UNSENT_STATUSES). Practice ones never will. */
export function countUnsentEInvoices(sqlite: Database.Database): number {
  const row = sqlite.prepare(`SELECT COUNT(*) AS n FROM einvoice_documents d WHERE status IN (${list(UNSENT_STATUSES)}) AND ${statusSql("d").real}`).get() as { n: number };
  return row.n;
}
