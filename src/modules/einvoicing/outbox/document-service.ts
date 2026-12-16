import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { cancelJobs, enqueueJob, enqueueOrExpediteJob } from "@/core/jobs/job-queue";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { eInvoicingAllowedForAccount } from "@/modules/einvoicing/account-module";
import { parseCanonical, type CanonicalDocument } from "@/modules/einvoicing/domain/canonical";
import { reportingDueDate } from "@/modules/einvoicing/domain/deadline";
import { notApplicableReason } from "@/modules/einvoicing/mapping/applicability";
import { buildCanonicalDocument, type EInvoiceSourceType } from "@/modules/einvoicing/mapping/build-canonical";
import { CURRENT_PINT_AE_VERSION, generateXml } from "@/modules/einvoicing/pint-ae/registry";
import { documentIssues, hasBlockingIssues, type ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import { eInvoicingActive, readEInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { pendingSchematron, type SchematronRecord } from "./validation";

export type EInvoiceStatus = "NotApplicable" | "NeedsData" | "Ready" | "Queued" | "Submitting" | "Submitted" | "Accepted" | "Rejected" | "Failed" | "Held";

export type EInvoiceDocumentRow = {
  id: string;
  source_type: EInvoiceSourceType;
  source_id: string;
  document_type: "invoice" | "credit_note";
  uuid: string;
  specification_version: string;
  status: EInvoiceStatus;
  not_applicable_reason: string | null;
  environment: "disabled" | "mock" | "sandbox" | "production";
  canonical_json: string | null;
  xml_payload: string | null;
  payload_hash: string | null;
  validation_json: string | null;
  provider_key: string | null;
  provider_environment: string | null;
  provider_document_id: string | null;
  exchange_status: string | null;
  reporting_status: string | null;
  attempt_count: number;
  next_attempt_at: string | null;
  lease_until: string | null;
  last_error: string | null;
  created_at: string;
  updated_at: string;
  validated_at: string | null;
  submitted_at: string | null;
  accepted_at: string | null;
  rejected_at: string | null;
  report_due_date: string | null;
  rejection_stage: "provider" | "exchange" | "reporting" | null;
};

/** validation_json: readiness issues of the snapshot and the Schematron result of the payload. */
export type ValidationRecord = {
  readiness: ReadinessIssue[];
  schematron: SchematronRecord | null;
  buildError?: string;
};

export const JOB_VALIDATE = "einvoice.validate";
export const JOB_SUBMIT = "einvoice.submit";
export const JOB_POLL = "einvoice.poll";
/** Builds the e-invoice of a document posted or changed while the account's e-invoicing module was off. */
export const JOB_BUILD = "einvoice.build";
const EINVOICE_JOB_KINDS = [JOB_VALIDATE, JOB_SUBMIT, JOB_POLL];

/** The background actor recorded in the activity log for queue work. */
export const SYSTEM_ACTOR = { userId: "system", userName: "E-invoicing", userEmail: "system" };

export function parseValidation(json: string | null | undefined): ValidationRecord {
  if (!json) return { readiness: [], schematron: null };
  try {
    const parsed = JSON.parse(json) as Partial<ValidationRecord>;
    return { readiness: parsed.readiness ?? [], schematron: parsed.schematron ?? null, buildError: parsed.buildError };
  } catch {
    return { readiness: [], schematron: null };
  }
}

function payloadHash(xml: string) {
  return createHash("sha256").update(xml, "utf8").digest("hex");
}

export function getEInvoiceDocumentBySource(sqlite: Database.Database, sourceType: EInvoiceSourceType, sourceId: string) {
  return sqlite.prepare("SELECT * FROM einvoice_documents WHERE source_type = ? AND source_id = ?").get(sourceType, sourceId) as EInvoiceDocumentRow | undefined;
}

export function getEInvoiceDocument(sqlite: Database.Database, documentId: string) {
  return sqlite.prepare("SELECT * FROM einvoice_documents WHERE id = ?").get(documentId) as EInvoiceDocumentRow | undefined;
}

/**
 * True while the snapshot may still be rebuilt from the source: nothing was
 * sent, or the provider refused it before transmission (validation rejection).
 */
export function isRebuildable(row: Pick<EInvoiceDocumentRow, "status" | "rejection_stage"> | undefined) {
  if (!row) return true;
  if (row.status === "NotApplicable" || row.status === "NeedsData" || row.status === "Ready") return true;
  return row.status === "Rejected" && row.rejection_stage === "provider";
}

export function sourceNumber(sqlite: Database.Database, sourceType: EInvoiceSourceType, sourceId: string) {
  const row = sourceType === "sales_invoice"
    ? sqlite.prepare("SELECT invoice_number AS number, document_status FROM sales_invoices WHERE id = ?").get(sourceId)
    : sqlite.prepare("SELECT credit_note_number AS number, document_status FROM sales_credit_notes WHERE id = ?").get(sourceId);
  return row as { number: string; document_status: string } | undefined;
}

export function logEInvoiceActivity(
  sqlite: Database.Database,
  businessId: string,
  actor: { userId: string; userName?: string; userEmail?: string },
  row: Pick<EInvoiceDocumentRow, "source_type" | "source_id" | "id">,
  event: string,
  summary: string,
  details: Record<string, unknown> = {},
) {
  const number = sourceNumber(sqlite, row.source_type, row.source_id)?.number;
  const label = row.source_type === "sales_invoice" ? "invoice" : "credit note";
  recordActivity(businessId, {
    ...actor,
    action: `einvoice_${event}`,
    entityType: row.source_type,
    entityId: row.source_id,
    entityNumber: number,
    summary: `E-invoice for ${label} ${number ?? row.source_id}: ${summary}`,
    details: { einvoiceDocumentId: row.id, ...details },
    sqlite,
  });
}

type RecordReason = "posted" | "amended" | "recheck" | "recoded" | "released";

export type RecordResult = { documentId: string; status: EInvoiceStatus; changed: boolean } | null;

function store(
  sqlite: Database.Database,
  existing: EInvoiceDocumentRow | undefined,
  values: {
    sourceType: EInvoiceSourceType; sourceId: string; uuid: string; specificationVersion: string; status: EInvoiceStatus;
    notApplicableReason: string | null; environment: string; canonical: CanonicalDocument | null; xml: string | null;
    hash: string | null; validation: ValidationRecord; reportDueDate: string | null; now: string;
  },
) {
  const id = existing?.id ?? randomUUID();
  const documentType = values.sourceType === "sales_invoice" ? "invoice" : "credit_note";
  sqlite.prepare(`
    INSERT INTO einvoice_documents (
      id, source_type, source_id, document_type, uuid, specification_version, status, not_applicable_reason, environment,
      canonical_json, xml_payload, payload_hash, validation_json, attempt_count, last_error, created_at, updated_at,
      validated_at, report_due_date, rejection_stage
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 0, NULL, ?, ?, ?, ?, NULL)
    ON CONFLICT(source_type, source_id) DO UPDATE SET
      status = excluded.status, not_applicable_reason = excluded.not_applicable_reason, environment = excluded.environment,
      specification_version = excluded.specification_version, canonical_json = excluded.canonical_json,
      xml_payload = excluded.xml_payload, payload_hash = excluded.payload_hash, validation_json = excluded.validation_json,
      validated_at = excluded.validated_at, report_due_date = excluded.report_due_date, rejection_stage = NULL,
      provider_document_id = NULL, exchange_status = NULL, reporting_status = NULL, next_attempt_at = NULL, lease_until = NULL,
      last_error = NULL, updated_at = excluded.updated_at
  `).run(
    id, values.sourceType, values.sourceId, documentType, values.uuid, values.specificationVersion, values.status,
    values.notApplicableReason, values.environment, values.canonical ? JSON.stringify(values.canonical) : null, values.xml,
    values.hash, JSON.stringify(values.validation), values.now, values.now,
    values.validation.schematron?.checkedAt ?? null, values.reportDueDate,
  );
  return id;
}

function buildAndStore(
  sqlite: Database.Database,
  input: { businessId: string; userId: string; sourceType: EInvoiceSourceType; sourceId: string; reason: RecordReason; now: Date },
): RecordResult {
  const settings = readEInvoiceSettings(sqlite);
  const existing = getEInvoiceDocumentBySource(sqlite, input.sourceType, input.sourceId);
  const nowIso = input.now.toISOString();
  const source = sourceNumber(sqlite, input.sourceType, input.sourceId);
  if (!eInvoicingActive(settings) || source?.document_status !== "posted") {
    if (!existing || !isRebuildable(existing) || existing.status === "NotApplicable") return existing ? { documentId: existing.id, status: existing.status, changed: false } : null;
    const reason = source?.document_status === "void" ? "Document voided." : "E-invoicing is turned off.";
    sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'NotApplicable', not_applicable_reason = ?, rejection_stage = NULL, updated_at = ? WHERE id = ?
    `).run(reason, nowIso, existing.id);
    cancelJobs(sqlite, EINVOICE_JOB_KINDS, existing.id, `Cancelled: ${reason}`, input.now);
    return { documentId: existing.id, status: "NotApplicable", changed: true };
  }
  // Queued, in flight, sent, failed-and-retrying or held: never rebuilt here (the guard
  // stops the source edit first; this is the second line of defence).
  if (existing && !isRebuildable(existing)) return { documentId: existing.id, status: existing.status, changed: false };

  const uuid = existing?.uuid ?? randomUUID();
  const { document, context } = buildCanonicalDocument(sqlite, { sourceType: input.sourceType, sourceId: input.sourceId, uuid, settings, now: input.now });
  const reason = notApplicableReason(document, context);
  const readiness = reason ? [] : documentIssues(document, context);
  let status: EInvoiceStatus;
  let xml: string | null = null;
  let hash: string | null = null;
  let schematron: SchematronRecord | null = null;
  if (reason) status = "NotApplicable";
  else if (hasBlockingIssues(readiness)) status = "NeedsData";
  else {
    xml = generateXml(document);
    hash = payloadHash(xml);
    const previous = parseValidation(existing?.validation_json).schematron;
    schematron = previous && previous.payloadHash === hash && previous.status !== "pending" && previous.status !== "error"
      ? previous
      : pendingSchematron(document.specificationVersion, hash);
    status = schematron.status === "failed" ? "NeedsData" : "Ready";
  }
  const queue = status === "Ready" && settings.submissionMode === "auto_on_post";
  const actor = input.userId === SYSTEM_ACTOR.userId ? SYSTEM_ACTOR : { userId: input.userId };
  const documentId = store(sqlite, existing, {
    sourceType: input.sourceType,
    sourceId: input.sourceId,
    uuid,
    specificationVersion: document.specificationVersion,
    status: queue ? "Queued" : status,
    notApplicableReason: reason,
    environment: settings.aspEnvironment,
    canonical: document,
    xml,
    hash,
    validation: { readiness, schematron },
    reportDueDate: reason ? null : reportingDueDate(context.taxDate),
    now: nowIso,
  });
  if (status === "Ready" && schematron?.status === "pending") {
    enqueueOrExpediteJob(sqlite, { kind: JOB_VALIDATE, dedupeKey: documentId, payload: { documentId } }, input.now);
  }
  if (queue) enqueueOrExpediteJob(sqlite, { kind: JOB_SUBMIT, dedupeKey: documentId, payload: { documentId } }, input.now);
  else cancelJobs(sqlite, [JOB_SUBMIT, JOB_POLL], documentId, "Cancelled: document rebuilt", input.now);

  const finalStatus: EInvoiceStatus = queue ? "Queued" : status;
  const changed = !existing || existing.status !== finalStatus || existing.payload_hash !== hash;
  if (changed) {
    const blocking = readiness.filter((entry) => entry.severity === "error");
    const summary = finalStatus === "NotApplicable" ? `not applicable (${reason})`
      : finalStatus === "NeedsData" ? `needs data (${blocking.length || 1} issue${blocking.length === 1 ? "" : "s"})`
      : finalStatus === "Queued" ? "built and queued for submission"
      : "built and ready to submit";
    logEInvoiceActivity(sqlite, input.businessId, actor, { id: documentId, source_type: input.sourceType, source_id: input.sourceId }, input.reason === "recheck" ? "rechecked" : "built", summary, { status: finalStatus });
  }
  return { documentId, status: finalStatus, changed };
}

type RecordInput = { businessId: string; userId: string; sourceType: EInvoiceSourceType; sourceId: string; reason?: RecordReason; now?: Date };

/** The dedupe key of the build job of one source document. */
function buildJobKey(sourceType: EInvoiceSourceType, sourceId: string) {
  return `${sourceType}:${sourceId}`;
}

/**
 * Called inside the posting transaction of sales invoices and credit notes
 * (and their amendments): freezes the canonical snapshot and decides the
 * status. Runs in a savepoint, and any failure is recorded on the e-invoice
 * row instead of being thrown: posting never fails because of e-invoicing
 * (plan principle 4).
 *
 * While the platform admin has switched the e-invoicing module off for the
 * account, nothing is built or changed: a build job is queued instead (when
 * the build could do anything), held by the runner until the module is back
 * on, and then builds from the document as it stands (`handleBuildJob`).
 */
export function recordEInvoiceAtPosting(sqlite: Database.Database, input: RecordInput): RecordResult {
  if (!eInvoicingAllowedForAccount(input.businessId)) return holdBuild(sqlite, input);
  return recordNow(sqlite, input);
}

function holdBuild(sqlite: Database.Database, input: RecordInput): RecordResult {
  const existing = getEInvoiceDocumentBySource(sqlite, input.sourceType, input.sourceId);
  // A document that is queued, in flight or sent is never rebuilt; without one, only an active business builds.
  if (existing ? isRebuildable(existing) : eInvoicingActive(readEInvoiceSettings(sqlite))) {
    enqueueJob(sqlite, { kind: JOB_BUILD, dedupeKey: buildJobKey(input.sourceType, input.sourceId), payload: { sourceType: input.sourceType, sourceId: input.sourceId } }, input.now);
  }
  return existing ? { documentId: existing.id, status: existing.status, changed: false } : null;
}

/**
 * Builds the e-invoice of a document whose posting was held while the
 * account's e-invoicing module was off (the build job): the same as at
 * posting, from the document and settings as they are now, recorded as the
 * e-invoicing system actor.
 */
export function buildHeldEInvoice(sqlite: Database.Database, businessId: string, payload: { sourceType: EInvoiceSourceType; sourceId: string }, now = new Date()) {
  return recordNow(sqlite, { businessId, userId: SYSTEM_ACTOR.userId, sourceType: payload.sourceType, sourceId: payload.sourceId, reason: "posted", now });
}

function recordNow(sqlite: Database.Database, input: RecordInput): RecordResult {
  const now = input.now ?? new Date();
  try {
    return sqlite.transaction(() => buildAndStore(sqlite, { ...input, reason: input.reason ?? "posted", now }))();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    console.error(`[einvoicing] could not build the e-invoice for ${input.sourceType} ${input.sourceId}:`, error);
    try {
      return sqlite.transaction(() => {
        const settings = readEInvoiceSettings(sqlite);
        if (!eInvoicingActive(settings)) return null;
        const existing = getEInvoiceDocumentBySource(sqlite, input.sourceType, input.sourceId);
        if (existing && !isRebuildable(existing)) return { documentId: existing.id, status: existing.status, changed: false };
        const documentId = store(sqlite, existing, {
          sourceType: input.sourceType, sourceId: input.sourceId, uuid: existing?.uuid ?? randomUUID(),
          specificationVersion: settings.specificationVersion, status: "NeedsData", notApplicableReason: null,
          environment: settings.aspEnvironment, canonical: null, xml: null, hash: null,
          validation: {
            readiness: [{ ruleId: "BUILD_ERROR", field: "document", severity: "error", message: `The e-invoice could not be built: ${message}`, specRules: [], fix: { target: "document" } }],
            schematron: null,
            buildError: message,
          },
          reportDueDate: null, now: now.toISOString(),
        });
        return { documentId, status: "NeedsData" as const, changed: true };
      })();
    } catch (inner) {
      console.error("[einvoicing] could not record the build failure:", inner);
      return null;
    }
  }
}

/** Voiding the source of an unsent e-invoice makes it not applicable (the guard blocks voiding a sent one). */
export function recordSourceVoided(sqlite: Database.Database, input: { businessId: string; userId: string; sourceType: EInvoiceSourceType; sourceId: string }) {
  return recordEInvoiceAtPosting(sqlite, { ...input, reason: "amended" });
}

type UpgradeCheckRow = Pick<EInvoiceDocumentRow, "id" | "specification_version" | "status" | "rejection_stage" | "canonical_json" | "attempt_count" | "environment">;

/**
 * True when the document may already be at the provider of its environment:
 * an attempt was recorded for it there (a row is written before every
 * provider call), or its attempt counter says so. Attempts made in another
 * environment (mock or sandbox, before a switch reset the document) never
 * reached this provider.
 */
function hasEarlierAttempt(sqlite: Database.Database, row: UpgradeCheckRow) {
  if (row.attempt_count > 0) return true;
  return Boolean(sqlite.prepare(`
    SELECT 1 FROM einvoice_submissions
    WHERE document_id = ? AND (provider_environment IS NULL OR provider_environment = ? OR ? IS NULL)
    LIMIT 1
  `).get(row.id, row.environment ?? null, row.environment ?? null));
}

/**
 * Whether the payload may be regenerated under a new PINT AE release: its
 * status says it never left the app (Failed is excluded: the attempt may have
 * reached the provider) and no attempt was ever made for it in its
 * environment. A new payload changes the hash and with it the idempotency key,
 * so a document that may already be at the provider (for example one held
 * after a restore while it was Failed or Submitting, then released) keeps its
 * stored version and is resent unchanged.
 */
function upgradable(sqlite: Database.Database, row: UpgradeCheckRow) {
  const unsentStatus = row.status === "NeedsData" || row.status === "Ready" || row.status === "Queued" || (row.status === "Rejected" && row.rejection_stage === "provider");
  return unsentStatus && !hasEarlierAttempt(sqlite, row);
}

/** True when the document was built under an older PINT AE release and was never sent. */
export function isStaleSpecification(sqlite: Database.Database, row: UpgradeCheckRow) {
  return row.specification_version !== CURRENT_PINT_AE_VERSION && Boolean(row.canonical_json) && upgradable(sqlite, row);
}

/**
 * Regenerates an unsent e-invoice built under an older PINT AE release (1.0.4)
 * as the current one (1.0.5), from its frozen canonical snapshot (never from
 * live master data), and re-runs the readiness rules of the new release. The
 * status is kept (Ready, Queued) unless the new rules find missing data
 * (NeedsData; a queued submission is then cancelled). Sent documents keep
 * their stored XML: the database refuses to change it.
 *
 * Called by the validate and submit jobs, by Send, and for every stale
 * document by the jobs business schema v70 queues. Returns the current row.
 */
export function upgradeStaleSpecification(sqlite: Database.Database, businessId: string, documentId: string, now = new Date()): EInvoiceDocumentRow | undefined {
  return sqlite.transaction(() => {
    const row = getEInvoiceDocument(sqlite, documentId);
    if (!row || !isStaleSpecification(sqlite, row)) return row;
    let canonical: CanonicalDocument | null;
    try {
      canonical = parseCanonical(row.canonical_json);
    } catch {
      canonical = null;
    }
    if (!canonical) return row;
    const document: CanonicalDocument = { ...canonical, specificationVersion: CURRENT_PINT_AE_VERSION };
    const precedingId = document.creditNote?.precedingInvoice?.id;
    const precedingEInvoiceStatus = precedingId
      ? (sqlite.prepare("SELECT status FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ?").get(precedingId) as { status: string } | undefined)?.status ?? null
      : undefined;
    const readiness = documentIssues(document, { calculationVersion: document.source.calculationVersion, precedingEInvoiceStatus });
    const blocked = hasBlockingIssues(readiness);
    const xml = blocked ? null : generateXml(document);
    const hash = xml ? payloadHash(xml) : null;
    const schematron = hash ? pendingSchematron(document.specificationVersion, hash) : null;
    // Queued stays queued; Ready, NeedsData and a provider-stage rejection become Ready.
    const status: EInvoiceStatus = blocked ? "NeedsData" : row.status === "Queued" ? "Queued" : "Ready";
    const nowIso = now.toISOString();
    const changed = sqlite.prepare(`
      UPDATE einvoice_documents SET specification_version = ?, canonical_json = ?, xml_payload = ?, payload_hash = ?, validation_json = ?,
        status = ?, rejection_stage = NULL, validated_at = NULL, last_error = NULL, updated_at = ?
      WHERE id = ? AND status = ? AND specification_version = ?
    `).run(
      document.specificationVersion, JSON.stringify(document), xml, hash, JSON.stringify({ readiness, schematron } satisfies ValidationRecord),
      status, nowIso, row.id, row.status, row.specification_version,
    ).changes;
    if (!changed) return getEInvoiceDocument(sqlite, documentId);
    if (status === "NeedsData") cancelJobs(sqlite, [JOB_SUBMIT, JOB_POLL], row.id, "Cancelled: missing data under the new PINT AE release", now);
    else enqueueOrExpediteJob(sqlite, { kind: JOB_VALIDATE, dedupeKey: row.id, payload: { documentId: row.id } }, now);
    // A queued document always has a live submit job (one may have been lost with an old queue).
    if (status === "Queued") enqueueOrExpediteJob(sqlite, { kind: JOB_SUBMIT, dedupeKey: row.id, payload: { documentId: row.id } }, now);
    logEInvoiceActivity(
      sqlite, businessId, SYSTEM_ACTOR, row, "upgraded",
      `rebuilt from its snapshot as PINT AE ${document.specificationVersion} (was ${row.specification_version})${status === "NeedsData" ? "; needs data under the new rules" : ""}`,
      { from: row.specification_version, to: document.specificationVersion, status },
    );
    return getEInvoiceDocument(sqlite, documentId);
  }).immediate();
}
