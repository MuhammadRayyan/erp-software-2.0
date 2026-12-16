import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { enqueueOrExpediteJob, JobDeferred, retryDelayMs, type ClaimedJob } from "@/core/jobs/job-queue";
import { providerFor } from "@/modules/einvoicing/providers/registry";
import { ProviderTransportError, type ProviderEnvironment, type ProviderOutcome } from "@/modules/einvoicing/providers/types";
import { eInvoicingActive, readEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import {
  getEInvoiceDocument,
  JOB_POLL,
  logEInvoiceActivity,
  parseValidation,
  SYSTEM_ACTOR,
  upgradeStaleSpecification,
  upgradeLegacyBuyerIdentifier,
  hasLegacyBuyerIdentifier,
  type EInvoiceDocumentRow,
  type ValidationRecord,
} from "./document-service";
import { fatalIssues, runSchematron, validatorAvailable, type SchematronRecord } from "./validation";

/**
 * Background handlers of the e-invoice outbox (plan 6.2 steps 5–7):
 *
 *   Ready ─submit→ Queued ─job→ Submitting ─provider→ Accepted | Submitted | Rejected | Failed
 *   Submitted ─poll→ Accepted | Rejected        Failed ─backoff→ Submitting
 *
 * `Submitting` is entered inside the job's lease. A crash leaves the job
 * claimable after the lease expires; the retry resends with the same
 * idempotency key (UUID + payload hash), so the provider answers with the
 * original outcome instead of receiving a second document.
 *
 * While the platform admin has switched the account's e-invoicing module off,
 * the runner does not claim the validate and submit jobs (`holdWhile` in
 * jobs.ts): queued, failed and ready documents keep their status and resume
 * when it is back on. Polling continues. Building is never held: the snapshot
 * is frozen at posting. Meanwhile a queued document may be amended or voided:
 * the change takes it off the queue first (assertSourceMutable).
 */
const SUBMIT_LEASE_MS = 5 * 60_000;
const POLL_DELAY_MS = 30_000;
const MODULE_OFF = "E-invoicing is switched off for this account.";

/** Retry later without counting against the document (the job backs off). */
class EInvoiceRetryLater extends Error {
  constructor(message: string) {
    super(message);
    this.name = "EInvoiceRetryLater";
  }
}

function saveValidation(sqlite: Database.Database, row: EInvoiceDocumentRow, schematron: SchematronRecord, now: Date) {
  const record: ValidationRecord = { ...parseValidation(row.validation_json), schematron };
  sqlite.prepare("UPDATE einvoice_documents SET validation_json = ?, validated_at = ?, updated_at = ? WHERE id = ? AND payload_hash IS ?")
    .run(JSON.stringify(record), schematron.checkedAt, now.toISOString(), row.id, row.payload_hash);
}

/**
 * True when a document may go to the mock provider without the official
 * validator (a development machine that has not fetched the artefacts). Never
 * in a production build: the image ships the artefacts (the build fails
 * without them), so a missing validator there is a fault, not a shortcut.
 */
function maySkipMissingValidator(row: Pick<EInvoiceDocumentRow, "environment">) {
  return row.environment === "mock" && process.env.NODE_ENV !== "production";
}

/**
 * Ensures the current payload passed the official Schematron. Returns false
 * (and moves the document to NeedsData) when it failed. A missing validator
 * blocks (retry later) everywhere except the mock on a development machine,
 * which records the gap and continues.
 */
async function ensureValidated(sqlite: Database.Database, businessId: string, row: EInvoiceDocumentRow, now: Date): Promise<boolean> {
  if (!row.xml_payload || !row.payload_hash) throw new Error("The e-invoice has no payload.");
  let schematron = parseValidation(row.validation_json).schematron;
  // Re-run when there is no current result, when it could not run, or when the validator was
  // missing earlier but is installed now (a cached "unavailable" must never outlive the gap).
  if (!schematron || schematron.payloadHash !== row.payload_hash || schematron.status === "pending" || schematron.status === "error"
    || (schematron.status === "unavailable" && validatorAvailable(row.specification_version))) {
    schematron = await runSchematron(row.specification_version, row.xml_payload, row.payload_hash, now);
    saveValidation(sqlite, row, schematron, now);
  }
  if (schematron.status === "error") throw new EInvoiceRetryLater(schematron.message ?? "Validation could not run.");
  if (schematron.status === "unavailable" && !maySkipMissingValidator(row)) {
    throw new EInvoiceRetryLater(schematron.message ?? "The PINT AE validator is not installed.");
  }
  if (schematron.status === "failed") {
    const moved = sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'NeedsData', last_error = ?, updated_at = ?
      WHERE id = ? AND status IN ('Ready', 'Queued', 'Failed') AND payload_hash = ?
    `).run(`Official validation failed: ${fatalIssues(schematron).map((issue) => issue.ruleId).join(", ")}`, now.toISOString(), row.id, row.payload_hash).changes;
    if (moved) logEInvoiceActivity(sqlite, businessId, SYSTEM_ACTOR, row, "validation_failed", `official validation failed (${fatalIssues(schematron).length} rule(s))`, { rules: fatalIssues(schematron).map((issue) => issue.ruleId) });
    return false;
  }
  return true;
}

/** einvoice.validate: validates a Ready document's payload early, so problems show before submission. */
export async function handleValidateJob(sqlite: Database.Database, businessId: string, payload: { documentId: string }, now = new Date()) {
  // The runner holds these jobs while the module is off; this covers a switch-off between claim and run.
  if (!eInvoicingAllowedForAccount(businessId)) throw new JobDeferred(MODULE_OFF);
  // A document built under an older PINT AE release and never sent is first regenerated under the current one.
  const row = upgradeStaleSpecification(sqlite, businessId, payload.documentId, now);
  if (!row || (row.status !== "Ready" && row.status !== "Queued")) return;
  await ensureValidated(sqlite, businessId, row, now);
}

function applyOutcome(sqlite: Database.Database, businessId: string, row: EInvoiceDocumentRow, attemptId: string | null, outcome: ProviderOutcome, now: Date) {
  const nowIso = now.toISOString();
  const raw = JSON.stringify(outcome.raw ?? null).slice(0, 20_000);
  if (attemptId) {
    sqlite.prepare(`
      UPDATE einvoice_submissions SET status = ?, provider_request_id = ?, exchange_status = ?, reporting_status = ?,
        response_code = ?, response_payload = ?, error_message = ?, responded_at = ?
      WHERE id = ?
    `).run(
      outcome.kind === "accepted" ? "Accepted" : outcome.kind === "rejected" ? "Rejected" : "Submitted",
      outcome.providerDocumentId, outcome.exchangeStatus, outcome.reportingStatus, outcome.responseCode, raw,
      outcome.kind === "rejected" ? outcome.message : null, nowIso, attemptId,
    );
  }
  if (outcome.kind === "accepted") {
    const changed = sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'Accepted', provider_document_id = ?, exchange_status = ?, reporting_status = ?,
        accepted_at = ?, submitted_at = COALESCE(submitted_at, ?), lease_until = NULL, next_attempt_at = NULL, last_error = NULL, updated_at = ?
      WHERE id = ? AND status IN ('Submitting', 'Submitted')
    `).run(outcome.providerDocumentId, outcome.exchangeStatus, outcome.reportingStatus, nowIso, nowIso, nowIso, row.id).changes;
    if (changed) logEInvoiceActivity(sqlite, businessId, SYSTEM_ACTOR, row, "accepted", `accepted by the provider (${outcome.providerDocumentId})`, { providerDocumentId: outcome.providerDocumentId });
  } else if (outcome.kind === "pending") {
    const changed = sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'Submitted', provider_document_id = ?, exchange_status = ?, reporting_status = ?,
        submitted_at = COALESCE(submitted_at, ?), lease_until = NULL, next_attempt_at = NULL, last_error = NULL, updated_at = ?
      WHERE id = ? AND status = 'Submitting'
    `).run(outcome.providerDocumentId, outcome.exchangeStatus, outcome.reportingStatus, nowIso, nowIso, row.id).changes;
    if (!changed) return;
    enqueueOrExpediteJob(sqlite, { kind: JOB_POLL, dedupeKey: row.id, payload: { documentId: row.id }, runAt: new Date(now.getTime() + POLL_DELAY_MS).toISOString(), maxAttempts: 20 }, now);
    logEInvoiceActivity(sqlite, businessId, SYSTEM_ACTOR, row, "submitted", `submitted (${outcome.providerDocumentId}); waiting for the final status`, { providerDocumentId: outcome.providerDocumentId });
  } else {
    const changed = sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'Rejected', rejection_stage = ?, provider_document_id = COALESCE(?, provider_document_id),
        exchange_status = ?, reporting_status = ?, rejected_at = ?, lease_until = NULL, next_attempt_at = NULL, last_error = ?, updated_at = ?
      WHERE id = ? AND status IN ('Submitting', 'Submitted')
    `).run(outcome.stage, outcome.providerDocumentId, outcome.exchangeStatus, outcome.reportingStatus, nowIso, `${outcome.responseCode}: ${outcome.message}`, nowIso, row.id).changes;
    if (changed) logEInvoiceActivity(sqlite, businessId, SYSTEM_ACTOR, row, "rejected", `rejected at the ${outcome.stage} stage (${outcome.responseCode}: ${outcome.message})`, { stage: outcome.stage, code: outcome.responseCode });
  }
}

function providerContext(sqlite: Database.Database, environment: ProviderEnvironment, config: Record<string, unknown>, now: Date) {
  return { sqlite, environment, config, now };
}

/** einvoice.submit: sends one queued (or failed, or interrupted) document to the provider. */
export async function handleSubmitJob(sqlite: Database.Database, businessId: string, job: Pick<ClaimedJob, "attempts" | "maxAttempts"> & { payload: { documentId: string } }, now = new Date()) {
  let row = getEInvoiceDocument(sqlite, job.payload.documentId);
  if (!row || !["Queued", "Failed", "Submitting"].includes(row.status)) return;
  // The runner holds these jobs while the module is off; this covers a switch-off between claim and send.
  if (!eInvoicingAllowedForAccount(businessId)) throw new JobDeferred(MODULE_OFF);
  const settings = readEInvoiceSettings(sqlite);
  const environment = settings.aspEnvironment;
  if (!eInvoicingActive(settings) || environment === "disabled") {
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready', last_error = ?, updated_at = ? WHERE id = ? AND status IN ('Queued', 'Failed')")
      .run("Not sent: e-invoicing is turned off.", now.toISOString(), row.id);
    return;
  }
  const provider = providerFor(environment, settings.aspProviderKey);
  if (!provider) throw new EInvoiceRetryLater(`No provider adapter is available for the ${environment} environment.`);
  // A queued document built under an older PINT AE release is regenerated before it is sent.
  // (Failed and Submitting ones are resent unchanged: their payload may already be at the provider.)
  if (row.status === "Queued") {
    row = upgradeStaleSpecification(sqlite, businessId, row.id, now);
    if (!row || row.status !== "Queued") return;
    // Queued before v79 with the registration number as the buyer identifier: its buyer is upgraded first.
    row = upgradeLegacyBuyerIdentifier(sqlite, { businessId, userId: SYSTEM_ACTOR.userId, documentId: row.id, now });
    if (!row || row.status !== "Queued") return;
    // Still the old identifier: it had an earlier attempt, so it is not rebuilt here (D9) and not sent either.
    if (hasLegacyBuyerIdentifier(row)) {
      const message = "Not sent: this e-invoice identifies the customer by its registration number. Click \"Check again\" to rebuild it with the customer's TIN.";
      const moved = sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready', last_error = ?, updated_at = ? WHERE id = ? AND status = 'Queued'")
        .run(message, now.toISOString(), row.id).changes;
      if (moved) logEInvoiceActivity(sqlite, businessId, SYSTEM_ACTOR, row, "not_sent", "not sent: the buyer is identified by its registration number; Check again rebuilds it");
      return;
    }
  }
  const validatedHash = row.status === "Submitting" ? null : row.payload_hash;
  if (validatedHash !== null && !(await ensureValidated(sqlite, businessId, row, now))) return;
  row = getEInvoiceDocument(sqlite, row.id)!;
  if (!row.xml_payload || !row.payload_hash) throw new Error("The e-invoice has no payload.");
  // Validation awaits: meanwhile the module may have been switched off, or (with it off) the
  // document amended into a new payload. Check both again; the next run validates the new one.
  if (!eInvoicingAllowedForAccount(businessId)) throw new JobDeferred(MODULE_OFF);
  if (validatedHash !== null && row.payload_hash !== validatedHash) throw new JobDeferred("The e-invoice changed while it was being validated.", 0);

  // Enter Submitting under the job's lease and record the attempt before calling out.
  const nowIso = now.toISOString();
  const attemptNumber = ((sqlite.prepare("SELECT MAX(attempt_number) AS n FROM einvoice_submissions WHERE document_id = ?").get(row.id) as { n: number | null }).n ?? 0) + 1;
  const idempotencyKey = `${row.uuid}:${row.payload_hash}`;
  const attemptId = randomUUID();
  const entered = sqlite.transaction(() => {
    // A document another worker is sending right now (its lease has not expired) is left alone:
    // the job lease already prevents this, the document lease is the second line of defence.
    const changes = sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'Submitting', attempt_count = attempt_count + 1, lease_until = ?, environment = ?,
        provider_key = ?, provider_environment = ?, next_attempt_at = NULL, updated_at = ?
      WHERE id = ? AND (status IN ('Queued', 'Failed') OR (status = 'Submitting' AND (lease_until IS NULL OR lease_until <= ?)))
        AND payload_hash IS ?
    `).run(new Date(now.getTime() + SUBMIT_LEASE_MS).toISOString(), environment, provider.key, environment, nowIso, row!.id, nowIso, row!.payload_hash).changes;
    if (!changes) return false;
    sqlite.prepare(`
      INSERT INTO einvoice_submissions (id, document_id, provider_key, provider_environment, attempt_number, status, submitted_at, created_at, idempotency_key, payload_hash)
      VALUES (?, ?, ?, ?, ?, 'Submitted', ?, ?, ?, ?)
    `).run(attemptId, row!.id, provider.key, environment, attemptNumber, nowIso, nowIso, idempotencyKey, row!.payload_hash);
    return true;
  }).immediate();
  if (!entered) {
    const current = getEInvoiceDocument(sqlite, row.id);
    // Another worker holds the document lease: try again after it expires (never leave it in Submitting).
    if (current?.status === "Submitting" && current.lease_until && current.lease_until > nowIso) {
      throw new EInvoiceRetryLater("The e-invoice is being sent by another worker.");
    }
    return;
  }

  let outcome: ProviderOutcome;
  try {
    outcome = await provider.submit(providerContext(sqlite, environment as ProviderEnvironment, settings.aspConfig, now), {
      idempotencyKey,
      documentUuid: row.uuid,
      documentNumber: sourceDocumentNumber(row),
      documentKind: row.document_type,
      payloadHash: row.payload_hash,
      xml: row.xml_payload,
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    const finalAttempt = job.attempts >= job.maxAttempts;
    const nextAt = finalAttempt ? null : new Date(now.getTime() + retryDelayMs(job.attempts)).toISOString();
    sqlite.prepare("UPDATE einvoice_submissions SET status = 'Failed', error_message = ?, responded_at = ? WHERE id = ?").run(message.slice(0, 2000), nowIso, attemptId);
    sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'Failed', lease_until = NULL, next_attempt_at = ?, last_error = ?, updated_at = ?
      WHERE id = ? AND status = 'Submitting'
    `).run(nextAt, finalAttempt ? `${message} — automatic retries exhausted; retry manually.` : message, nowIso, row.id);
    logEInvoiceActivity(sqlite, businessId, SYSTEM_ACTOR, row, "failed", `attempt ${attemptNumber} failed (${message})${finalAttempt ? "; automatic retries exhausted" : `; retrying at ${nextAt}`}`, { attempt: attemptNumber, transport: error instanceof ProviderTransportError });
    if (finalAttempt) return;
    throw error;
  }
  applyOutcome(sqlite, businessId, row, attemptId, outcome, now);
}

function sourceDocumentNumber(row: EInvoiceDocumentRow) {
  try {
    return (JSON.parse(row.canonical_json ?? "{}") as { number?: string }).number ?? row.id;
  } catch {
    return row.id;
  }
}

/** einvoice.poll: asks the provider for the final status of a submitted document. */
export async function handlePollJob(sqlite: Database.Database, businessId: string, job: Pick<ClaimedJob, "attempts" | "maxAttempts"> & { payload: { documentId: string } }, now = new Date()) {
  const row = getEInvoiceDocument(sqlite, job.payload.documentId);
  if (!row || row.status !== "Submitted" || !row.provider_document_id) return;
  const settings = readEInvoiceSettings(sqlite);
  const environment = (row.provider_environment ?? settings.aspEnvironment) as ProviderEnvironment;
  const provider = providerFor(environment, row.provider_key);
  if (!provider) throw new EInvoiceRetryLater(`No provider adapter for ${environment}.`);
  const outcome = await provider.status(providerContext(sqlite, environment, settings.aspConfig, now), row.provider_document_id);
  if (outcome.kind === "pending") {
    if (job.attempts >= job.maxAttempts) {
      sqlite.prepare("UPDATE einvoice_documents SET last_error = ?, updated_at = ? WHERE id = ?")
        .run("The provider has not confirmed the final status yet. Use “Check status” to ask again.", now.toISOString(), row.id);
      return;
    }
    throw new EInvoiceRetryLater("Final status not available yet.");
  }
  applyOutcome(sqlite, businessId, row, null, outcome, now);
}
