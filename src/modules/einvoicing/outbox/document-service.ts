import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { cancelJobs, enqueueOrExpediteJob } from "@/core/jobs/job-queue";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { parseCanonical, type CanonicalDocument } from "@/modules/einvoicing/domain/canonical";
import { reportingDueDate } from "@/modules/einvoicing/domain/deadline";
import { notApplicableReason } from "@/modules/einvoicing/mapping/applicability";
import { buildCanonicalDocument, type EInvoiceSourceType } from "@/modules/einvoicing/mapping/build-canonical";
import { readBuyerParty } from "@/modules/einvoicing/mapping/parties";
import { logger } from "@/core/logger";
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
    // Background work passes only the system id; it is logged under the e-invoicing actor.
    ...(actor.userId === SYSTEM_ACTOR.userId ? SYSTEM_ACTOR : actor),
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
    reportDueDate: reason ? null : reportingDueDate(context.taxDate, { typeCode: document.typeCode, sellerVatRegistered: context.sellerVatRegistered }),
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
    logEInvoiceActivity(sqlite, input.businessId, { userId: input.userId }, { id: documentId, source_type: input.sourceType, source_id: input.sourceId }, input.reason === "recheck" ? "rechecked" : "built", summary, { status: finalStatus });
  }
  return { documentId, status: finalStatus, changed };
}

/**
 * Called inside the posting transaction of sales invoices and credit notes
 * (and their amendments): freezes the canonical snapshot and decides the
 * status. Runs in a savepoint, and any failure is recorded on the e-invoice
 * row instead of being thrown: posting never fails because of e-invoicing
 * (plan principle 4).
 */
export function recordEInvoiceAtPosting(
  sqlite: Database.Database,
  input: { businessId: string; userId: string; sourceType: EInvoiceSourceType; sourceId: string; reason?: RecordReason; now?: Date },
): RecordResult {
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

/**
 * Takes a Queued document back to Ready and cancels its pending submission.
 * A pending validate job stays: a Ready document is validated early as usual,
 * and a rebuild reuses it. Returns false when the document is no longer
 * Queued (the queue may be sending it already). Runs inside the caller's
 * transaction.
 */
export function unqueueEInvoice(
  sqlite: Database.Database,
  businessId: string,
  actor: { userId: string },
  row: Pick<EInvoiceDocumentRow, "id" | "source_type" | "source_id">,
  note: { summary: string; jobReason: string },
  now = new Date(),
) {
  const changed = sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready', updated_at = ? WHERE id = ? AND status = 'Queued'").run(now.toISOString(), row.id).changes;
  if (!changed) return false;
  cancelJobs(sqlite, [JOB_SUBMIT], row.id, note.jobReason, now);
  logEInvoiceActivity(sqlite, businessId, actor, row, "cancelled", note.summary);
  return true;
}

/**
 * A Queued document that the guard let through (the account's e-invoicing
 * module is off) is taken off the queue before its source changes, inside the
 * writer's transaction: a failed change leaves it Queued. The writer's own
 * e-invoice step then treats it as Ready (rebuild, or not applicable on void).
 */
export function releaseQueuedForSourceChange(
  sqlite: Database.Database,
  actor: { businessId: string; userId: string },
  sourceType: EInvoiceSourceType,
  sourceId: string,
) {
  const row = sqlite.prepare("SELECT id, source_type, source_id FROM einvoice_documents WHERE source_type = ? AND source_id = ? AND status = 'Queued'")
    .get(sourceType, sourceId) as Pick<EInvoiceDocumentRow, "id" | "source_type" | "source_id"> | undefined;
  if (!row) return;
  unqueueEInvoice(sqlite, actor.businessId, { userId: actor.userId }, row, {
    summary: "submission cancelled; e-invoicing is switched off for this account",
    jobReason: "Cancelled: the document was changed while e-invoicing is switched off for this account",
  });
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

/**
 * True when the snapshot identifies a buyer without a TRN by the identifier
 * the mapper used before business schema v79: the registration (trade
 * licence) number in IBT-046, with no scheme. Since v79 IBT-046 is the
 * buyer's TIN with scheme 0235 (MoF Guidelines V2.1 §18.2.1).
 */
export function hasLegacyBuyerIdentifier(row: Pick<EInvoiceDocumentRow, "canonical_json">) {
  let canonical: CanonicalDocument | null;
  try {
    canonical = parseCanonical(row.canonical_json);
  } catch {
    return false;
  }
  const buyer = canonical?.buyer;
  return Boolean(buyer && !buyer.trn && buyer.identifier && !buyer.identifierScheme);
}

/** True while an unsent document with the pre-v79 buyer identifier can still be upgraded (never sent, D9). */
export function isLegacyBuyerUpgradable(sqlite: Database.Database, row: EInvoiceDocumentRow) {
  return hasLegacyBuyerIdentifier(row) && upgradable(sqlite, row);
}

/**
 * Upgrades an unsent snapshot that identifies a buyer without a TRN by its
 * registration number (pre-v79) before it is queued or sent: only the buyer
 * party is replaced from the customer record (TIN as IBT-046, scheme 0235);
 * seller, lines, amounts, payment and the PINT AE version stay as frozen
 * (plan 6.8: snapshots are never rebuilt from live master data). Readiness is
 * re-run and the XML regenerated, like the PINT AE version upgrade. A queued
 * document stays queued unless the buyer now needs data. Documents with any
 * earlier send attempt are left alone (D9). A failure is recorded on the
 * document as a build error (NeedsData) and in the error log, never thrown.
 * Returns the current row.
 */
export function upgradeLegacyBuyerIdentifier(
  sqlite: Database.Database,
  input: { businessId: string; userId: string; documentId: string; now?: Date },
): EInvoiceDocumentRow | undefined {
  const now = input.now ?? new Date();
  const nowIso = now.toISOString();
  try {
    return sqlite.transaction(() => {
      const row = getEInvoiceDocument(sqlite, input.documentId);
      if (!row || !isLegacyBuyerUpgradable(sqlite, row)) return row;
      const canonical = parseCanonical(row.canonical_json)!;
      const current = readBuyerParty(sqlite, canonical.buyer.customerId);
      if (!current) throw new Error("Customer not found.");
      // Only the buyer party; the buyer reference (IBT-010) stays as frozen.
      const buyer: CanonicalDocument["buyer"] = { ...current };
      delete (buyer as Partial<typeof current>).buyerReference;
      const document: CanonicalDocument = { ...canonical, buyer };
      const precedingId = document.creditNote?.precedingInvoice?.id;
      const precedingEInvoiceStatus = precedingId
        ? (sqlite.prepare("SELECT status FROM einvoice_documents WHERE source_type = 'sales_invoice' AND source_id = ?").get(precedingId) as { status: string } | undefined)?.status ?? null
        : undefined;
      const readiness = documentIssues(document, { calculationVersion: document.source.calculationVersion, precedingEInvoiceStatus });
      const blocked = hasBlockingIssues(readiness);
      const xml = blocked ? null : generateXml(document);
      const hash = xml ? payloadHash(xml) : null;
      const schematron = hash ? pendingSchematron(document.specificationVersion, hash) : null;
      const status: EInvoiceStatus = blocked ? "NeedsData" : row.status === "Queued" ? "Queued" : "Ready";
      const changed = sqlite.prepare(`
        UPDATE einvoice_documents SET canonical_json = ?, xml_payload = ?, payload_hash = ?, validation_json = ?,
          status = ?, rejection_stage = NULL, validated_at = NULL, last_error = NULL, updated_at = ?
        WHERE id = ? AND status = ? AND canonical_json IS ? AND attempt_count = 0
      `).run(
        JSON.stringify(document), xml, hash, JSON.stringify({ readiness, schematron } satisfies ValidationRecord),
        status, nowIso, row.id, row.status, row.canonical_json,
      ).changes;
      if (!changed) return getEInvoiceDocument(sqlite, row.id);
      if (status === "NeedsData") cancelJobs(sqlite, [JOB_SUBMIT, JOB_POLL], row.id, "Cancelled: the buyer needs a TRN or TIN", now);
      else enqueueOrExpediteJob(sqlite, { kind: JOB_VALIDATE, dedupeKey: row.id, payload: { documentId: row.id } }, now);
      if (status === "Queued") enqueueOrExpediteJob(sqlite, { kind: JOB_SUBMIT, dedupeKey: row.id, payload: { documentId: row.id } }, now);
      logEInvoiceActivity(sqlite, input.businessId, { userId: input.userId }, row, "buyer_identifier_upgraded",
        `buyer identified by its TIN instead of its registration number (Guidelines V2.1 §18.2.1)${status === "NeedsData" ? "; the customer needs a TRN or TIN" : ""}`,
        { status, identifier: buyer.identifier });
      return getEInvoiceDocument(sqlite, row.id);
    }).immediate();
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    logger.error("E-invoice buyer identifier upgrade failed", { error, businessId: input.businessId, userId: input.userId, metadata: { documentId: input.documentId } });
    try {
      sqlite.transaction(() => {
        const validation: ValidationRecord = {
          readiness: [{ ruleId: "BUILD_ERROR", field: "document", severity: "error", message: `The e-invoice could not be built: ${message}`, specRules: [], fix: { target: "document" } }],
          schematron: null,
          buildError: message,
        };
        const changed = sqlite.prepare(`
          UPDATE einvoice_documents SET status = 'NeedsData', xml_payload = NULL, payload_hash = NULL, validation_json = ?, rejection_stage = NULL,
            last_error = NULL, updated_at = ?
          WHERE id = ? AND status IN ('NeedsData', 'Ready', 'Queued', 'Rejected') AND attempt_count = 0
        `).run(JSON.stringify(validation), nowIso, input.documentId).changes;
        if (changed) cancelJobs(sqlite, [JOB_SUBMIT, JOB_POLL], input.documentId, `Cancelled: ${message}`, now);
      }).immediate();
    } catch (inner) {
      logger.error("Could not record the e-invoice buyer identifier upgrade failure", { error: inner, businessId: input.businessId, metadata: { documentId: input.documentId } });
    }
    return getEInvoiceDocument(sqlite, input.documentId);
  }
}
