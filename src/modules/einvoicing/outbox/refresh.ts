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

/** The customer of a document. */
const CUSTOMER = `SELECT 1 FROM customers c WHERE c.id = COALESCE(
  (SELECT customer_id FROM sales_invoices WHERE d.source_type = 'sales_invoice' AND id = d.source_id),
  (SELECT customer_id FROM sales_credit_notes WHERE d.source_type = 'sales_credit_note' AND id = d.source_id))`;
const PRIVATE = "COALESCE(c.einvoice_party_kind, 'business') = 'consumer'";
const SAME_TAX_GROUP = "COALESCE(c.einvoice_same_tax_group, 0) = 1";
/** Nothing of it can be at a provider. */
const NEVER_TRIED = "d.attempt_count = 0 AND NOT EXISTS (SELECT 1 FROM einvoice_submissions e WHERE e.document_id = d.id)";

/**
 * What changed facts can change: e-invoices waiting for details, those this app
 * could not make (a later release may be able to), those that needed none
 * because e-invoicing was off, and both ways round those of a customer who
 * became a private person or joined the same tax group, or is that no more.
 * One that was asked to be sent (Queued) is left to go: that takes seconds, and
 * "Cancel sending" is there.
 */
const MAY_HAVE_CHANGED = `(
  d.status = 'NeedsData'
  OR ${statusSql("d").unsupported}
  OR (d.status = 'NotApplicable' AND d.not_applicable_code = 'off')
  OR (d.status = 'NotApplicable' AND d.not_applicable_code IN ('consumer', 'excluded')
    AND EXISTS (${CUSTOMER} AND NOT CASE d.not_applicable_code WHEN 'consumer' THEN ${PRIVATE} ELSE ${SAME_TAX_GROUP} END))
  OR (d.status = 'Ready' AND ${NEVER_TRIED} AND EXISTS (${CUSTOMER} AND (${PRIVATE} OR ${SAME_TAX_GROUP})))
)`;

/**
 * After a customer, item, tax code, unit, bank account or business detail is
 * saved: the e-invoices this may change are checked again in the background.
 * Never throws: saving a customer must not fail because of e-invoicing.
 */
export function checkEInvoicesAgain(businessId: string, userId: string) {
  try {
    const { sqlite } = getBusinessDb(businessId, userId);
    if (!eInvoicingActive(readEInvoiceSettings(sqlite))) return;
    if (!sqlite.prepare(`SELECT 1 FROM einvoice_documents d WHERE ${MAY_HAVE_CHANGED} LIMIT 1`).get()) return;
    queueRefresh(sqlite);
    kickBackgroundRunner(businessId);
  } catch (error) {
    console.error("[einvoicing] could not queue the check:", error);
  }
}

/**
 * Checks the e-invoices again that may have changed, and follows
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
      ${MAY_HAVE_CHANGED}
      OR (d.id IS NULL AND @start IS NOT NULL AND s.date >= @start)
      OR (d.status = 'NotApplicable' AND d.not_applicable_code = 'before_start' AND (@start IS NULL OR s.date >= @start))
      OR (d.status = 'Ready' AND s.date < @start AND ${NEVER_TRIED})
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
