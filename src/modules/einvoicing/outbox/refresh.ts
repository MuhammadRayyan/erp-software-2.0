import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { JobDeferred } from "@/core/jobs/job-queue";
import { kickBackgroundRunner } from "@/core/jobs/runner";
import type { EInvoiceSourceType } from "@/modules/einvoicing/mapping/build-canonical";
import { eInvoicingActive, readEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { recordEInvoiceAtPosting, SYSTEM_ACTOR } from "./document-service";
import { statusSql } from "@/modules/einvoicing/domain/status";
import { queueRefresh } from "./queue-refresh";

/** How long one pass may take before the rest waits for the next one (it blocks other requests). */
const PASS_MS = 500;

/**
 * After a customer, item, tax code, unit, bank account or business detail is
 * saved: e-invoices waiting for details are checked again in the background.
 * Never throws: saving a customer must not fail because of e-invoicing.
 */
export function checkEInvoicesAgain(businessId: string, userId: string) {
  try {
    const { sqlite } = getBusinessDb(businessId, userId);
    if (!eInvoicingActive(readEInvoiceSettings(sqlite))) return;
    if (!sqlite.prepare(`SELECT 1 FROM einvoice_documents d WHERE d.status = 'NeedsData' OR ${statusSql("d").unsupported} LIMIT 1`).get()) return;
    queueRefresh(sqlite);
    kickBackgroundRunner(businessId);
  } catch (error) {
    console.error("[einvoicing] could not queue the check:", error);
  }
}

/**
 * Checks the e-invoices that wait for details again, and those this app could
 * not make ("Can't be made here": a later release may be able to), and follows
 * the start date: posted documents dated from it on that have no e-invoice are listed
 * (Ready or Needs details), those dated before it need none. Never sends, and
 * leaves alone what may already be at the provider (an attempt was made).
 *
 * One pass takes PASS_MS at most; the job then goes on after the last document
 * it looked at, so each is looked at once and the passes end.
 */
export function handleRefreshJob(sqlite: Database.Database, businessId: string, job?: { id: string; payload: unknown }) {
  const settings = readEInvoiceSettings(sqlite);
  if (!eInvoicingActive(settings)) return;
  const rows = sqlite.prepare(`
    WITH source AS (
      SELECT 'sales_invoice' AS source_type, id AS source_id, invoice_date AS date FROM sales_invoices WHERE document_status = 'posted'
      UNION ALL SELECT 'sales_credit_note', id, date FROM sales_credit_notes WHERE document_status = 'posted'
    )
    SELECT s.source_type, s.source_id, s.source_type || ':' || s.source_id AS key FROM source s
    LEFT JOIN einvoice_documents d ON d.source_type = s.source_type AND d.source_id = s.source_id
    WHERE key > @after AND (
      d.status = 'NeedsData'
      OR (d.id IS NULL AND @start IS NOT NULL AND s.date >= @start)
      OR ${statusSql("d").unsupported}
      OR (d.status = 'NotApplicable' AND d.not_applicable_code = 'before_start' AND (@start IS NULL OR s.date >= @start))
      OR (d.status = 'Ready' AND s.date < @start AND d.attempt_count = 0 AND NOT EXISTS (SELECT 1 FROM einvoice_submissions e WHERE e.document_id = d.id))
    )
    ORDER BY key
  `).all({ start: settings.startDate, after: (job?.payload as { after?: string } | undefined)?.after ?? "" }) as { source_type: EInvoiceSourceType; source_id: string; key: string }[];
  const until = Date.now() + PASS_MS;
  for (const [index, row] of rows.entries()) {
    recordEInvoiceAtPosting(sqlite, { businessId, userId: SYSTEM_ACTOR.userId, sourceType: row.source_type, sourceId: row.source_id, reason: "recheck", background: true });
    if (job && index < rows.length - 1 && Date.now() > until) {
      sqlite.prepare("UPDATE background_jobs SET payload_json = ? WHERE id = ?").run(JSON.stringify({ after: row.key }), job.id);
      throw new JobDeferred("More documents to check.", 1_000);
    }
  }
}
