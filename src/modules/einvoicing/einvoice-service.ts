import type Database from "better-sqlite3";
import { vatAnswered } from "@/modules/tax/vat-answer";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessName } from "@/core/db/access-rows";
import { enqueueOrExpediteJob } from "@/core/jobs/job-queue";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { hasActionPermission } from "@/core/permissions/permissions";
import { getBusinessTodayIso } from "@/core/format";
import { validIsoDate } from "@/core/dates";
import { buildLikePattern, clampPositiveInt, DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE } from "@/modules/shared/list-query-helpers";
import { displayStatus, isOverdue, isPractice, shownWhileOff, statusSql, type EInvoiceDisplayStatus, type NotApplicableCode } from "./domain/status";
import { refusal } from "./domain/status-words";
import { logger } from "@/core/logger";
import { parseCanonical } from "./domain/canonical";
import type { EInvoiceSourceType } from "./mapping/build-canonical";
import { JOB_REFRESH } from "./outbox/job-kinds";
import {
  getEInvoiceDocument,
  getEInvoiceDocumentBySource,
  isRebuildable,
  isStaleSpecification,
  JOB_POLL,
  JOB_SUBMIT,
  JOB_VALIDATE,
  logEInvoiceActivity,
  parseValidation,
  recordEInvoiceAtPosting,
  sourceNumber,
  unqueueEInvoice,
  upgradeStaleSpecification,
  blocksLegacyBuyerIdentifier,
  LEGACY_BUYER_MESSAGE,
  type EInvoiceStatus,
} from "./outbox/document-service";
import { fatalIssues, validatorAvailable } from "./outbox/validation";
import { readBuyerParty, readSellerParty } from "./mapping/parties";
import { draftLineFacts } from "./mapping/build-canonical";
import { documentTypeCode, isOutOfScopeType } from "./domain/document-type";
import { whatIsMissing, type MissingFrom } from "./readiness/missing";
import { buyerIssues, lineIssues, paymentAccountIssue, paymentMeansIssue, sellerIssues, unmarkedExportIssue, type ReadinessIssue } from "./readiness/rules";
import { printedBankDetails } from "@/modules/document-templates/bank-details";
import { listInvoiceNotes, notesCancelling, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { notApplicable } from "./mapping/applicability";
import { customerDetailsChanged, takeCustomerDetails } from "@/modules/documents/buyer-details-service";
import { buyerDiffers } from "@/modules/documents/engine/buyer-details";
import type { CustomerDetails } from "@/modules/customers/customer-input";
import { fillInCustomer, markCustomerPrivate } from "@/modules/customers/customer-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import { eInvoicingActive, readEInvoiceSettings } from "./settings-service";
import { sourceLockReason } from "@/modules/documents/source-mutability";
import { CURRENT_PINT_AE_VERSION } from "./pint-ae/versions";
import { isPredefinedEndpoint } from "./domain/codelists/buyer-delivery";

/**
 * User actions on e-invoices and the read models of the document panel and the
 * register. Actions only change statuses and queue jobs; the background runner
 * does the sending (plan principle 4). Server actions call
 * kickBackgroundRunner() afterwards so queued work starts at once.
 */
function context(businessId: string, userId: string) {
  return getBusinessDb(businessId, userId).sqlite;
}

function requireDocument(businessId: string, userId: string, documentId: string) {
  const sqlite = context(businessId, userId);
  const row = getEInvoiceDocument(sqlite, documentId);
  if (!row) throw new Error("E-invoice not found.");
  return { sqlite, row };
}

function requireActive(sqlite: ReturnType<typeof context>) {
  const settings = readEInvoiceSettings(sqlite);
  if (!eInvoicingActive(settings)) throw new Error("E-invoicing is turned off. Turn it on in Settings › E-invoicing.");
  return settings;
}

/** A refusal the user can act on (wrong state, missing data, Check again first), as opposed to an unexpected failure. */
class EInvoiceRefusal extends Error {}

/** Queue a Ready (or rejected) document for submission. Returns true once it is queued; refusals throw. */
export function submitEInvoice(businessId: string, userId: string, documentId: string): true {
  assertMutationPermission(businessId, userId, "einvoicing", "submit");
  const { sqlite, row: found } = requireDocument(businessId, userId, documentId);
  requireActive(sqlite);
  // Built under an older PINT AE release and never sent: regenerate it under the current one first.
  const row = isStaleSpecification(sqlite, found) ? upgradeStaleSpecification(sqlite, businessId, found.id) ?? found : found;
  if (row.status === "Rejected" && row.rejection_stage !== "provider") {
    throw new EInvoiceRefusal("This e-invoice was rejected after it was sent, so it can't be sent again.");
  }
  if (row.status !== "Ready" && row.status !== "Rejected") {
    throw new EInvoiceRefusal(row.status === "NeedsData" ? "Some details are still missing." : refusal("send", displayStatus(row.status, row.not_applicable_code)));
  }
  if (!row.xml_payload) throw new EInvoiceRefusal("Click \"Check again\" to build the e-invoice first.");
  // Built before v79 with the registration number as the buyer identifier, and this payload never transmitted: "Check again" first.
  if (blocksLegacyBuyerIdentifier(sqlite, row)) throw new EInvoiceRefusal(LEGACY_BUYER_MESSAGE);
  const now = new Date();
  sqlite.transaction(() => {
    const changed = sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'Queued', rejection_stage = NULL, last_error = NULL, next_attempt_at = NULL, updated_at = ?
      WHERE id = ? AND (status = 'Ready' OR (status = 'Rejected' AND rejection_stage = 'provider'))
    `).run(now.toISOString(), row.id).changes;
    if (!changed) throw new EInvoiceRefusal("The e-invoice changed meanwhile. Refresh and try again.");
    enqueueOrExpediteJob(sqlite, { kind: JOB_SUBMIT, dedupeKey: row.id, payload: { documentId: row.id } }, now);
    logEInvoiceActivity(sqlite, businessId, { userId }, row, "queued", row.status === "Rejected" ? "sending again after a rejection" : "sending");
  }).immediate();
  return true;
}

/**
 * Queue the Ready documents among `documentIds`: those the register shows (its
 * view and search), never others. A pre-v79 snapshot that
 * must be checked again is skipped with the reason on the document (shown in
 * the register); anything else that fails is logged and skipped; the rest go.
 */
export function submitReadyEInvoices(businessId: string, userId: string, documentIds: readonly string[]): { queued: number; skipped: number } {
  assertMutationPermission(businessId, userId, "einvoicing", "submit");
  const sqlite = context(businessId, userId);
  requireActive(sqlite);
  const ids = (sqlite.prepare("SELECT id FROM einvoice_documents WHERE status = 'Ready' AND xml_payload IS NOT NULL AND id IN (SELECT value FROM json_each(?)) ORDER BY created_at").all(JSON.stringify(documentIds)) as { id: string }[]).map((r) => r.id);
  const markSkipped = sqlite.prepare("UPDATE einvoice_documents SET last_error = ?, updated_at = ? WHERE id = ? AND status = 'Ready' AND last_error IS NOT ?");
  let queued = 0;
  let skipped = 0;
  for (const id of ids) {
    const row = getEInvoiceDocument(sqlite, id);
    if (row && blocksLegacyBuyerIdentifier(sqlite, row)) {
      markSkipped.run(LEGACY_BUYER_MESSAGE, new Date().toISOString(), id, LEGACY_BUYER_MESSAGE);
      skipped += 1;
      continue;
    }
    try {
      if (submitEInvoice(businessId, userId, id)) queued += 1;
    } catch (error) {
      if (error instanceof EInvoiceRefusal) logger.warn("Send all: an e-invoice was not queued", { businessId, userId, metadata: { documentId: id, reason: error.message } });
      else logger.error("Send all: an e-invoice could not be queued", { error, businessId, userId, metadata: { documentId: id } });
      skipped += 1;
    }
  }
  return { queued, skipped };
}

/** Retry a Failed document now instead of waiting for the backoff. */
export function retryEInvoice(businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, "einvoicing", "submit");
  const { sqlite, row } = requireDocument(businessId, userId, documentId);
  requireActive(sqlite);
  if (row.status !== "Failed") throw new Error("Only failed e-invoices can be retried.");
  const now = new Date();
  sqlite.transaction(() => {
    enqueueOrExpediteJob(sqlite, { kind: JOB_SUBMIT, dedupeKey: row.id, payload: { documentId: row.id } }, now);
    sqlite.prepare("UPDATE einvoice_documents SET next_attempt_at = ?, updated_at = ? WHERE id = ?").run(now.toISOString(), now.toISOString(), row.id);
    logEInvoiceActivity(sqlite, businessId, { userId }, row, "retried", "retry requested");
  }).immediate();
}

/** Take a Queued document back to Ready (before the queue picks it up). */
export function cancelQueuedEInvoice(businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, "einvoicing", "submit");
  const { sqlite, row } = requireDocument(businessId, userId, documentId);
  sqlite.transaction(() => {
    const changed = unqueueEInvoice(sqlite, businessId, { userId }, row, { summary: "sending cancelled; ready to send", jobReason: "Cancelled by the user" });
    if (!changed) throw new Error("This e-invoice is no longer waiting to be sent (it may be on its way already).");
  }).immediate();
}

/** Ask the provider again for the final status of a Submitted document. */
export function checkEInvoiceStatus(businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, "einvoicing", "submit");
  const { sqlite, row } = requireDocument(businessId, userId, documentId);
  if (row.status !== "Submitted") throw new Error("Only sent e-invoices wait for a final status.");
  enqueueOrExpediteJob(sqlite, { kind: JOB_POLL, dedupeKey: row.id, payload: { documentId: row.id }, maxAttempts: 20 });
}

/**
 * Rebuild the snapshot of a posted document from the current master data
 * (after fixing a customer, item or setting), or prepare one for a document
 * posted before e-invoicing was enabled. Only while nothing has been sent.
 */
export function recheckEInvoice(businessId: string, userId: string, sourceType: EInvoiceSourceType, sourceId: string) {
  assertMutationPermission(businessId, userId, "einvoicing", "submit");
  const sqlite = context(businessId, userId);
  requireActive(sqlite);
  const source = sourceNumber(sqlite, sourceType, sourceId);
  if (!source) throw new Error("Document not found.");
  if (source.document_status !== "posted") throw new Error("Only posted documents have an e-invoice.");
  const existing = getEInvoiceDocumentBySource(sqlite, sourceType, sourceId);
  if (!isRebuildable(existing)) throw new Error(refusal("rebuild", existing!.status));
  const result = recordEInvoiceAtPosting(sqlite, { businessId, userId, sourceType, sourceId, reason: "recheck" });
  if (!result) throw new Error("The e-invoice could not be built.");
  return result;
}

/**
 * "Private person" beside a missing TRN: the customer gets no e-invoices.
 * `source`: the posted document it was said on, settled at once; his others
 * follow in the background. A document of another customer is left alone.
 */
export function customerIsPrivate(businessId: string, userId: string, customerId: string, source: { type: EInvoiceSourceType; id: string } | null) {
  markCustomerPrivate(businessId, userId, customerId);
  if (source) recheckForCustomer(businessId, userId, customerId, source);
}

const isForCustomer = (sqlite: Database.Database, customerId: string, source: { type: EInvoiceSourceType; id: string }) =>
  sqlite.prepare(`SELECT customer_id FROM ${source.type === "sales_invoice" ? "sales_invoices" : "sales_credit_notes"} WHERE id = ?`).pluck().get(source.id) === customerId;

function recheckForCustomer(businessId: string, userId: string, customerId: string, source: { type: EInvoiceSourceType; id: string }) {
  const sqlite = context(businessId, userId);
  if (isForCustomer(sqlite, customerId, source)) recordEInvoiceAtPosting(sqlite, { businessId, userId, sourceType: source.type, sourceId: source.id, reason: "recheck", background: true });
}

/**
 * What the customer lacked, typed on the E-invoice tab of a document. The
 * document takes it over at once, when it named him as he was until now: then
 * nothing gets onto it but what was just typed.
 */
export function completeCustomer(businessId: string, userId: string, customerId: string, details: CustomerDetails, source: { type: EInvoiceSourceType; id: string }) {
  const sqlite = context(businessId, userId);
  sqlite.transaction(() => {
    const differed = buyerDiffers(sqlite, source.type, source.id);
    fillInCustomer(businessId, userId, customerId, details);
    if (!differed && hasActionPermission(businessId, userId, "sales", "post") && isForCustomer(sqlite, customerId, source) && customerDetailsChanged(businessId, userId, source.type, source.id)) {
      takeCustomerDetails(businessId, userId, source.type, source.id);
    } else recheckForCustomer(businessId, userId, customerId, source);
  })();
}

/** Re-check the NeedsData documents among `documentIds` (those the register shows). Never sends. */
export function recheckNeedsData(businessId: string, userId: string, documentIds: readonly string[]) {
  assertMutationPermission(businessId, userId, "einvoicing", "submit");
  const sqlite = context(businessId, userId);
  requireActive(sqlite);
  const rows = sqlite.prepare("SELECT source_type, source_id FROM einvoice_documents WHERE status = 'NeedsData' AND id IN (SELECT value FROM json_each(?))").all(JSON.stringify(documentIds)) as { source_type: EInvoiceSourceType; source_id: string }[];
  let ready = 0;
  for (const row of rows) {
    const result = recordEInvoiceAtPosting(sqlite, { businessId, userId, sourceType: row.source_type, sourceId: row.source_id, reason: "recheck" });
    if (result && result.status !== "NeedsData") ready += 1;
  }
  return { checked: rows.length, ready };
}

/** A held document (in a restored backup copy, or a business restored after deletion) is released by a configure user, under the current environment. */
export function releaseHeldEInvoice(businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, "einvoicing", "configure");
  const { sqlite, row } = requireDocument(businessId, userId, documentId);
  const settings = requireActive(sqlite);
  if (row.status !== "Held") throw new Error("Only e-invoices on hold can be released.");
  const now = new Date();
  sqlite.transaction(() => {
    sqlite.prepare(`
      UPDATE einvoice_documents SET status = 'Ready', environment = ?, last_error = NULL, next_attempt_at = NULL, lease_until = NULL, updated_at = ?
      WHERE id = ? AND status = 'Held'
    `).run(settings.aspEnvironment, now.toISOString(), row.id);
    enqueueOrExpediteJob(sqlite, { kind: JOB_VALIDATE, dedupeKey: row.id, payload: { documentId: row.id } }, now);
    logEInvoiceActivity(sqlite, businessId, { userId }, row, "released", `released from hold into the ${settings.aspEnvironment} environment; ready to send`);
  }).immediate();
}

// ---------------------------------------------------------------------------
// Read models

/** Why the document's e-invoice blocks edits and voids (null when it does not): hides those actions in the UI. */
export function eInvoiceSourceLock(businessId: string, userId: string, sourceType: EInvoiceSourceType, sourceId: string) {
  return sourceLockReason(context(businessId, userId), sourceType, sourceId, "fiscal", businessId);
}

/**
 * E-invoice status per document for a list page, or null when the column should not show
 * (no View permission, or e-invoicing is off and no provider ever had one). A document
 * that needs no e-invoice has none here.
 */
export function eInvoiceStatusesForList(businessId: string, userId: string, sourceType: EInvoiceSourceType, sourceIds: string[]): Record<string, EInvoiceDisplayStatus> | null {
  if (!hasActionPermission(businessId, userId, "einvoicing", "view")) return null;
  const sqlite = context(businessId, userId);
  const rules = statusSql("d");
  const active = eInvoicingActive(readEInvoiceSettings(sqlite));
  if (!active && !sqlite.prepare(`SELECT 1 FROM einvoice_documents d WHERE ${rules.shownWhileOff} LIMIT 1`).get()) return null;
  const result: Record<string, EInvoiceDisplayStatus> = {};
  if (!sourceIds.length) return result;
  const rows = sqlite.prepare(`
    SELECT d.source_id, d.status, d.not_applicable_code, ${rules.cancelled} AS cancelled FROM einvoice_documents d
    WHERE d.source_type = ? AND d.source_id IN (SELECT value FROM json_each(?)) AND NOT ${rules.notNeeded}${active ? "" : ` AND ${rules.shownWhileOff}`}
  `).all(sourceType, JSON.stringify(sourceIds)) as { source_id: string; status: EInvoiceStatus; not_applicable_code: string | null; cancelled: number }[];
  for (const row of rows) result[row.source_id] = displayStatus(row.status, row.not_applicable_code, Boolean(row.cancelled));
  return result;
}

type EInvoiceAttempt = {
  attemptNumber: number;
  status: string;
  providerKey: string;
  environment: string;
  submittedAt: string;
  respondedAt: string | null;
  responseCode: string | null;
  errorMessage: string | null;
  exchangeStatus: string | null;
  reportingStatus: string | null;
};

export type EInvoicePanelData = {
  active: boolean;
  environment: string;
  submissionMode: "manual" | "auto_on_post";
  document: {
    id: string;
    status: EInvoiceStatus;
    uuid: string;
    typeCode: string | null;
    specificationVersion: string;
    environment: string;
    notApplicableReason: string | null;
    /** `unsupported`: the document needs an e-invoice this app cannot make. */
    notApplicableCode: NotApplicableCode | null;
    /** The buyer is on a predefined address (not on the network): the e-invoice only reaches the FTA, so the PDF still has to be sent. */
    buyerOffNetwork: boolean;
    /** Not sent yet, and the business has another legal name now than the document was posted with. */
    nameChanged: { on: string; now: string } | null;
    /** Nothing reaches the customer or the FTA, and there is no deadline. */
    practice: boolean;
    /** A refused invoice that these credit notes cancel in full: it is done with. */
    cancelledBy: { id: string; number: string }[];
    /** What it lacks, by the record that has it. */
    missing: MissingFrom[];
    lastError: string | null;
    reportDueDate: string | null;
    overdue: boolean;
    rejectionStage: string | null;
    providerDocumentId: string | null;
    attemptCount: number;
    nextAttemptAt: string | null;
    submittedAt: string | null;
    acceptedAt: string | null;
    rejectedAt: string | null;
    hasXml: boolean;
    readiness: ReturnType<typeof parseValidation>["readiness"];
    schematron: ReturnType<typeof parseValidation>["schematron"];
    fatalRules: { ruleId: string; message: string }[];
    rebuildable: boolean;
    /** Built under an older PINT AE release and not sent yet: it is regenerated under the current one before sending. */
    staleSpecification: boolean;
    currentSpecificationVersion: string;
    /** Built before v79 with the registration number as the buyer identifier and Send is offered: "Check again" first. */
    legacyBuyerIdentifier: boolean;
  } | null;
  attempts: EInvoiceAttempt[];
  /** It is being checked in the background: a detail was just filled in. */
  checking: boolean;
  can: { view: boolean; submit: boolean; configure: boolean };
  sourcePosted: boolean;
};

/** Counts per status as the screens show them: "Can't be made here" apart from "Not needed", a refused invoice that was cancelled apart from "Rejected". */
function statusCounts(sqlite: ReturnType<typeof context>, where: string): Partial<Record<EInvoiceDisplayStatus, number>> {
  const rules = statusSql("d");
  const rows = sqlite.prepare(`SELECT d.status, d.not_applicable_code AS code, ${rules.cancelled} AS cancelled, COUNT(*) AS n FROM einvoice_documents d WHERE ${where} GROUP BY d.status, d.not_applicable_code = 'unsupported', cancelled`).all() as { status: EInvoiceStatus; code: string | null; cancelled: number; n: number }[];
  const counts: Partial<Record<EInvoiceDisplayStatus, number>> = {};
  for (const row of rows) {
    const key = displayStatus(row.status, row.code, Boolean(row.cancelled));
    counts[key] = (counts[key] ?? 0) + row.n;
  }
  return counts;
}

export function getEInvoicePanel(businessId: string, userId: string, sourceType: EInvoiceSourceType, sourceId: string): EInvoicePanelData {
  const sqlite = context(businessId, userId);
  const settings = readEInvoiceSettings(sqlite);
  const row = getEInvoiceDocumentBySource(sqlite, sourceType, sourceId);
  const source = sourceNumber(sqlite, sourceType, sourceId);
  const can = {
    view: hasActionPermission(businessId, userId, "einvoicing", "view"),
    submit: hasActionPermission(businessId, userId, "einvoicing", "submit"),
    configure: hasActionPermission(businessId, userId, "einvoicing", "configure"),
  };
  const base = { active: eInvoicingActive(settings), environment: settings.aspEnvironment, submissionMode: settings.submissionMode, can, sourcePosted: source?.document_status === "posted" };
  if (!row || (!base.active && !shownWhileOff({ status: row.status, environment: row.environment }))) return { ...base, document: null, attempts: [], checking: false };
  const cancelledBy = row.status === "Rejected" && sourceType === "sales_invoice"
    ? notesCancelling(listInvoiceNotes(sqlite, SALES_NOTES, sourceId), (sqlite.prepare("SELECT total_minor AS total FROM sales_invoices WHERE id = ?").get(sourceId) as { total: number }).total)
    : [];
  const validation = parseValidation(row.validation_json);
  let typeCode: string | null = null;
  let buyerOffNetwork = false;
  let nameChanged: { on: string; now: string } | null = null;
  try {
    const canonical = parseCanonical(row.canonical_json);
    typeCode = canonical?.typeCode ?? null;
    buyerOffNetwork = isPredefinedEndpoint(canonical?.buyer.endpoint?.id);
    const present = readSellerParty(sqlite, settings, null, getBusinessName(businessId)).legalName;
    if (canonical && isRebuildable(row) && canonical.seller.legalName !== present) nameChanged = { on: canonical.seller.legalName, now: present };
  } catch { typeCode = null; }
  const attempts = (sqlite.prepare(`
    SELECT attempt_number, status, provider_key, provider_environment, submitted_at, responded_at, response_code, error_message, exchange_status, reporting_status
    FROM einvoice_submissions WHERE document_id = ? ORDER BY attempt_number DESC
  `).all(row.id) as Record<string, string | number | null>[]).map((a) => ({
    attemptNumber: Number(a.attempt_number),
    status: String(a.status),
    providerKey: String(a.provider_key),
    environment: String(a.provider_environment),
    submittedAt: String(a.submitted_at),
    respondedAt: (a.responded_at as string | null) ?? null,
    responseCode: (a.response_code as string | null) ?? null,
    errorMessage: (a.error_message as string | null) ?? null,
    exchangeStatus: (a.exchange_status as string | null) ?? null,
    reportingStatus: (a.reporting_status as string | null) ?? null,
  }));
  return {
    ...base,
    attempts,
    checking: ["NeedsData", "Ready"].includes(row.status) && Boolean(sqlite.prepare(`
      SELECT 1 FROM background_jobs WHERE status IN ('pending', 'running') AND run_at <= ? AND (kind = ? OR (kind = ? AND dedupe_key = ?)) LIMIT 1
    `).get(new Date().toISOString(), JOB_REFRESH, JOB_VALIDATE, row.id)),
    document: {
      id: row.id,
      status: row.status,
      uuid: row.uuid,
      typeCode,
      specificationVersion: row.specification_version,
      environment: row.environment,
      notApplicableReason: row.not_applicable_reason,
      notApplicableCode: row.not_applicable_code,
      buyerOffNetwork,
      nameChanged,
      practice: isPractice(row.environment),
      cancelledBy: cancelledBy.map(({ id, number }) => ({ id, number })),
      missing: whatIsMissing(validation.readiness),
      lastError: row.last_error,
      reportDueDate: row.report_due_date,
      overdue: isOverdue({ status: displayStatus(row.status, row.not_applicable_code, cancelledBy.length > 0), reportDueDate: row.report_due_date, environment: row.environment }, getBusinessTodayIso()),
      rejectionStage: row.rejection_stage,
      providerDocumentId: row.provider_document_id,
      attemptCount: row.attempt_count,
      nextAttemptAt: row.next_attempt_at,
      submittedAt: row.submitted_at,
      acceptedAt: row.accepted_at,
      rejectedAt: row.rejected_at,
      hasXml: Boolean(row.xml_payload),
      readiness: validation.readiness,
      schematron: validation.schematron,
      fatalRules: fatalIssues(validation.schematron).map((issue) => ({ ruleId: issue.ruleId, message: issue.message })),
      rebuildable: isRebuildable(row),
      staleSpecification: isStaleSpecification(sqlite, row),
      currentSpecificationVersion: CURRENT_PINT_AE_VERSION,
      legacyBuyerIdentifier: blocksLegacyBuyerIdentifier(sqlite, row) && (row.status === "Ready" || (row.status === "Rejected" && row.rejection_stage === "provider")),
    },
  };
}

export function getEInvoiceXml(businessId: string, userId: string, documentId: string) {
  assertMutationPermission(businessId, userId, "einvoicing", "view");
  const { sqlite, row } = requireDocument(businessId, userId, documentId);
  if (!row.xml_payload) throw new Error("This e-invoice has no XML yet.");
  const number = sourceNumber(sqlite, row.source_type, row.source_id)?.number ?? row.id;
  return { xml: row.xml_payload, filename: `${number.replace(/[^A-Za-z0-9._-]+/g, "_")}-einvoice.xml` };
}

/** `unsupported`: documents that need an e-invoice this app cannot make ("Can't be made here"). `NotApplicable` leaves them out. */
export type RegisterFilter = "open" | "attention" | "in_progress" | "all" | "NeedsData" | "Ready" | "Queued" | "Submitted" | "Accepted" | "Rejected" | "Failed" | "Held" | "NotApplicable" | "unsupported" | "cancelled" | "overdue";

export type RegisterQuery = {
  /** Empty or missing: all statuses. */
  status?: RegisterFilter | "";
  /** Number or customer name. */
  q?: string;
  /** Document date range, inclusive (YYYY-MM-DD). */
  from?: string;
  to?: string;
  customerId?: string;
  /** number, documentDate, customerName, totalMinor, status or reportDueDate; anything else keeps the default order (what needs work first). */
  sort?: string;
  dir?: "asc" | "desc";
  page?: number;
  pageSize?: number;
};

export type RegisterRow = {
  id: string;
  sourceType: EInvoiceSourceType;
  sourceId: string;
  number: string;
  documentDate: string;
  customerId: string;
  customerName: string;
  totalMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  status: EInvoiceStatus;
  /** Why a NotApplicable document has no e-invoice; `unsupported` shows as "Can't be made here". */
  notApplicableCode: string | null;
  environment: string;
  reportDueDate: string | null;
  overdue: boolean;
  /** A refused invoice that credit notes cancel in full: shown as "Cancelled". */
  cancelled: boolean;
  issue: string | null;
  /** What it lacks, by the record that has it. */
  missing: MissingFrom[];
  updatedAt: string;
};

const REGISTER_SOURCE_SQL = `
  WITH src AS (
    SELECT 'sales_invoice' AS source_type, id, invoice_number AS number, invoice_date AS doc_date, customer_id, total_minor, currency_code FROM sales_invoices
    UNION ALL
    SELECT 'sales_credit_note', id, credit_note_number, date, customer_id, total_minor, currency_code FROM sales_credit_notes
  )`;

const REGISTER_SORTS: Record<string, string> = {
  number: "src.number COLLATE NOCASE",
  documentDate: "src.doc_date",
  customerName: "c.name COLLATE NOCASE",
  totalMinor: "src.total_minor",
  // By meaning (what needs work first), not by the stored name.
  status: statusSql("d").workOrder,
  reportDueDate: "d.report_due_date",
};
/** What needs work first (not sent, rejected, details missing, can't be made, on hold, ready, then the rest); then the nearest deadline. */
const REGISTER_DEFAULT_ORDER = `${statusSql("d").workFirst}, d.report_due_date IS NULL, d.report_due_date, src.doc_date DESC`;

/** The e-invoice register: one page of the documents matching `query`, with counts over all documents. */
export function listEInvoiceRegister(businessId: string, userId: string, query: RegisterQuery = {}) {
  assertMutationPermission(businessId, userId, "einvoicing", "view");
  const sqlite = context(businessId, userId);
  const today = getBusinessTodayIso();
  const rules = statusSql("d");
  // While e-invoicing is off, practice e-invoices are not listed.
  const listed = eInvoicingActive(readEInvoiceSettings(sqlite)) ? "1" : rules.shownWhileOff;
  const where: string[] = [listed];
  const params: (string | number)[] = [];
  const filter = query.status || "all";
  if (filter === "open") where.push(rules.open);
  else if (filter === "overdue") { where.push(rules.overdue("?")); params.push(today); }
  else if (filter === "attention") { where.push(rules.attention("?")); params.push(today); }
  else if (filter === "in_progress") where.push(rules.inProgress);
  else if (filter === "unsupported") where.push(rules.unsupported);
  else if (filter === "cancelled") where.push(rules.cancelled);
  else if (filter === "Rejected") where.push(`d.status = 'Rejected' AND NOT ${rules.cancelled}`);
  else if (filter === "NotApplicable") where.push(rules.notNeeded);
  else if (filter === "Submitted") where.push("d.status IN ('Submitting', 'Submitted')");
  else if (filter !== "all") { where.push("d.status = ?"); params.push(filter); }
  const like = buildLikePattern(query.q);
  if (like) {
    where.push("(LOWER(src.number) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(c.name, '')) LIKE ? ESCAPE '\\')");
    params.push(like, like);
  }
  const from = validIsoDate(query.from ?? "");
  const to = validIsoDate(query.to ?? "");
  if (from) { where.push("src.doc_date >= ?"); params.push(from); }
  if (to) { where.push("src.doc_date <= ?"); params.push(to); }
  if (query.customerId) { where.push("src.customer_id = ?"); params.push(query.customerId); }
  const fromSql = `
    FROM einvoice_documents d
    JOIN src ON src.source_type = d.source_type AND src.id = d.source_id
    LEFT JOIN customers c ON c.id = src.customer_id
    WHERE ${where.join(" AND ")}`;
  const total = (sqlite.prepare(`${REGISTER_SOURCE_SQL} SELECT COUNT(*) AS n ${fromSql}`).get(...params) as { n: number }).n;
  const pageSize = clampPositiveInt(query.pageSize, DEFAULT_LIST_PAGE_SIZE, MAX_LIST_PAGE_SIZE);
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(clampPositiveInt(query.page, 1, Number.MAX_SAFE_INTEGER), totalPages);
  const sortColumn = REGISTER_SORTS[query.sort ?? ""];
  const direction = query.dir === "desc" ? "DESC" : "ASC";
  // A missing value (no deadline) sorts last either way; the id makes every order stable.
  const orderBy = sortColumn ? `${sortColumn} IS NULL, ${sortColumn} ${direction}, src.doc_date DESC, d.id` : `${REGISTER_DEFAULT_ORDER}, d.id`;
  const rows = sqlite.prepare(`${REGISTER_SOURCE_SQL}
    SELECT d.id, d.source_type, d.source_id, d.status, d.not_applicable_code, d.environment, d.report_due_date, d.updated_at, d.not_applicable_reason,
      d.last_error, d.validation_json, ${rules.cancelled} AS cancelled,
      CASE WHEN ${rules.cancelled} THEN (SELECT group_concat(credit_note_number, ', ') FROM sales_credit_notes WHERE source_invoice_id = d.source_id AND document_status = 'posted') END AS cancelled_by, src.number, src.doc_date, src.total_minor, src.currency_code, src.customer_id, c.name AS customer_name,
      COALESCE((SELECT minor_unit FROM currencies WHERE code = src.currency_code), 2) AS currency_minor_unit
    ${fromSql}
    ORDER BY ${orderBy}
    LIMIT ? OFFSET ?
  `).all(...params, pageSize, (page - 1) * pageSize) as Record<string, string | number | null>[];
  const counts = statusCounts(sqlite, listed);
  const count = (condition: string, ...values: string[]) => (sqlite.prepare(`SELECT COUNT(*) AS n FROM einvoice_documents d WHERE ${listed} AND (${condition})`).get(...values) as { n: number }).n;
  return {
    counts: {
      ...counts,
      unsupported: counts.Unsupported ?? 0,
      cancelled: counts.Cancelled ?? 0,
      overdue: count(rules.overdue("?"), today),
      attention: count(rules.attention("?"), today),
      in_progress: count(rules.inProgress),
      open: count(rules.open),
      all: Object.values(counts).reduce((sum, n) => sum + (n ?? 0), 0),
    } as Record<string, number>,
    total,
    page,
    pageSize,
    totalPages,
    rows: rows.map((row): RegisterRow => {
      const validation = parseValidation(row.validation_json as string | null);
      const missing = whatIsMissing(validation.readiness);
      const issue = (row.cancelled ? `Cancelled with credit note ${row.cancelled_by}` : null)
        ?? (missing.length ? missing.flatMap((entry) => entry.sentences).join(" ") : null)
        ?? fatalIssues(validation.schematron)[0]?.message
        ?? (row.status === "NotApplicable" ? row.not_applicable_reason as string | null : null)
        ?? (row.last_error as string | null);
      return {
        id: String(row.id),
        sourceType: row.source_type as EInvoiceSourceType,
        sourceId: String(row.source_id),
        number: String(row.number),
        documentDate: String(row.doc_date),
        customerId: String(row.customer_id ?? ""),
        customerName: String(row.customer_name ?? ""),
        totalMinor: Number(row.total_minor),
        currencyCode: String(row.currency_code),
        currencyMinorUnit: Number(row.currency_minor_unit),
        status: row.status as EInvoiceStatus,
        notApplicableCode: (row.not_applicable_code as string | null) ?? null,
        environment: String(row.environment),
        reportDueDate: (row.report_due_date as string | null) ?? null,
        overdue: isOverdue({ status: displayStatus(row.status as EInvoiceStatus, row.not_applicable_code as string | null, Boolean(row.cancelled)), reportDueDate: row.report_due_date as string | null, environment: String(row.environment) }, today),
        cancelled: Boolean(row.cancelled),
        issue,
        missing,
        updatedAt: String(row.updated_at),
      };
    }),
  };
}

/** Customers that have e-invoice documents, by name, for the register's customer filter. */
export function listEInvoiceRegisterCustomers(businessId: string, userId: string): { id: string; name: string }[] {
  assertMutationPermission(businessId, userId, "einvoicing", "view");
  const sqlite = context(businessId, userId);
  return sqlite.prepare(`${REGISTER_SOURCE_SQL}
    SELECT DISTINCT c.id, c.name FROM einvoice_documents d
    JOIN src ON src.source_type = d.source_type AND src.id = d.source_id
    JOIN customers c ON c.id = src.customer_id
    ${eInvoicingActive(readEInvoiceSettings(sqlite)) ? "" : `WHERE ${statusSql("d").shownWhileOff}`}
    ORDER BY c.name COLLATE NOCASE, c.id
  `).all() as { id: string; name: string }[];
}

/** Whether the invoice form shows its e-invoice hint to this user: e-invoicing is on and the user may view it. */
export function eInvoiceHintsActive(businessId: string, userId: string): boolean {
  return hasActionPermission(businessId, userId, "einvoicing", "view") && eInvoicingActive(readEInvoiceSettings(context(businessId, userId)));
}

export type DraftEInvoiceInput = {
  /** A credit note names no payment method. */
  kind?: "invoice" | "credit_note";
  customerId: string;
  invoiceDate?: string;
  currencyCode?: string;
  paymentMeansCode?: string;
  lines: { itemId?: string | null; taxCodeId?: string | null; description?: string | null }[];
};

/**
 * What an invoice still being typed would miss for its e-invoice (flow finding
 * F7): the business, customer, item, tax code and payment method checks that
 * posting applies, and whether it could be made at all, run early so they can
 * be fixed first. A hint only: posting is never blocked. Empty when
 * e-invoicing is off or hidden from the user, and when the invoice will need
 * no e-invoice (consumer, same tax group, dated before the start).
 */
export function draftEInvoiceIssues(businessId: string, userId: string, input: DraftEInvoiceInput, /** A saved invoice, for the bank account it names. */ savedInvoiceId: string | null = null): ReadinessIssue[] {
  if (!input.customerId || !hasActionPermission(businessId, userId, "einvoicing", "view")) return [];
  const sqlite = context(businessId, userId);
  const settings = readEInvoiceSettings(sqlite);
  if (!eInvoicingActive(settings)) return [];
  const invoiceDate = validIsoDate(input.invoiceDate ?? "") ?? getBusinessTodayIso();
  if (settings.startDate && invoiceDate < settings.startDate) return [];
  const { vatRegistered, ...seller } = readSellerParty(sqlite, settings, invoiceDate, getBusinessName(businessId));
  const lines = draftLineFacts(sqlite, input.lines.slice(0, 500), vatRegistered);
  const isExport = lines.some((line) => line.isExport);
  const buyerRead = readBuyerParty(sqlite, input.customerId, { export: isExport });
  if (!buyerRead) return [];
  const { sameTaxGroup, ...buyer } = buyerRead;
  const currency = (input.currencyCode || "AED").toUpperCase();
  const booksInAed = getBaseCurrency(sqlite).code === "AED";
  // The same decision posting takes: no e-invoice (nothing to hint), or one this app cannot make.
  const why = notApplicable(
    { buyer, seller, currency, fx: currency !== "AED" && booksInAed ? { rate: "1", taxAmountAed: "0.00", totalAmountAed: "0.00" } : null },
    { sellerVatRegistered: vatRegistered, transactionFlagsJson: null, lineVatCategories: lines.map((line) => line.vatCategory), buyerSameTaxGroup: sameTaxGroup },
  );
  if (why) return why.code === "unsupported" ? [{ ruleId: "UNSUPPORTED", field: "document", severity: "error", message: `Can't be made here: ${why.reason}`, specRules: [], fix: { target: "document" } }] : [];
  const categories = lines.map((line) => line.vat.category);
  const outOfScope = isOutOfScopeType(documentTypeCode(input.kind ?? "invoice", categories));
  const unmarkedExport = unmarkedExportIssue({ buyerCountryCode: buyer.address.countryCode, export: isExport, categories });
  const found = [
    ...sellerIssues(seller, { vatRegistered }),
    ...buyerIssues(buyer, { customerId: input.customerId, outOfScope, export: isExport || Boolean(unmarkedExport) }),
    ...(unmarkedExport ? [unmarkedExport] : []),
    // A line without a description yet is still being typed: the form itself asks for it.
    ...lines.flatMap((line, index) => lineIssues(line, index)).filter((issue) => issue.ruleId !== "LINE_DESCRIPTION"),
    ...(input.kind === "credit_note" ? [] : paymentIssues(sqlite, input.paymentMeansCode || settings.defaultPaymentMeansCode, savedInvoiceId)),
  ].filter((issue) => issue.severity === "error");
  // One mention per missing fact: ten lines with the same tax code ask once why it is exempt.
  const seen = new Set<string>();
  return found.filter((issue) => {
    const key = `${issue.ruleId}:${issue.fix.target}:${issue.fix.id ?? ""}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

function paymentIssues(sqlite: ReturnType<typeof context>, meansCode: string | null, savedInvoiceId: string | null): ReadinessIssue[] {
  if (!meansCode) return [paymentMeansIssue()];
  return meansCode === "30" && !printedBankDetails(sqlite, "sales-invoice", savedInvoiceId, "") ? [paymentAccountIssue()] : [];
}

/** The same for an invoice or credit note saved as a draft, for the line above its Post button. */
export function missingOnDraft(businessId: string, userId: string, sourceType: EInvoiceSourceType, sourceId: string): MissingFrom[] {
  if (!hasActionPermission(businessId, userId, "einvoicing", "view")) return [];
  const sqlite = context(businessId, userId);
  const [table, lines, parent, date, means] = sourceType === "sales_invoice"
    ? ["sales_invoices", "sales_invoice_lines", "invoice_id", "invoice_date", "payment_means_code"]
    : ["sales_credit_notes", "sales_credit_note_lines", "credit_note_id", "date", "NULL"];
  const draft = sqlite.prepare(`SELECT customer_id, ${date} AS date, currency_code, ${means} AS means, document_status AS status FROM ${table} WHERE id = ?`).get(sourceId) as
    { customer_id: string; date: string; currency_code: string; means: string | null; status: string } | undefined;
  if (!draft || !["draft", "pending_approval"].includes(draft.status)) return [];
  return whatIsMissing(draftEInvoiceIssues(businessId, userId, {
    kind: sourceType === "sales_invoice" ? "invoice" : "credit_note",
    customerId: draft.customer_id, invoiceDate: draft.date, currencyCode: draft.currency_code, paymentMeansCode: draft.means ?? "",
    lines: sqlite.prepare(`SELECT item_id AS itemId, tax_code_id AS taxCodeId, description FROM ${lines} WHERE ${parent} = ? ORDER BY position, id`).all(sourceId) as DraftEInvoiceInput["lines"],
  }, sourceType === "sales_invoice" ? sourceId : null));
}

/** E-invoices with something to do (needs attention, or ready to send), for the sidebar; 0 while e-invoicing is off or hidden. */
export function countEInvoicesToDo(businessId: string, userId: string): number {
  if (!hasActionPermission(businessId, userId, "einvoicing", "view")) return 0;
  const sqlite = context(businessId, userId);
  if (!eInvoicingActive(readEInvoiceSettings(sqlite))) return 0;
  return (sqlite.prepare(`SELECT COUNT(*) AS n FROM einvoice_documents d WHERE d.status = 'Ready' OR ${statusSql("d").attention("@today")}`).get({ today: getBusinessTodayIso() }) as { n: number }).n;
}

/** Data of Settings › E-invoicing: settings, the seller as e-invoices will show it, and its readiness. */
export function getEInvoiceSettingsOverview(businessId: string, userId: string) {
  assertMutationPermission(businessId, userId, "einvoicing", "view");
  const sqlite = context(businessId, userId);
  const settings = readEInvoiceSettings(sqlite);
  // As the business is today: what the next invoice will be sent with.
  const { vatRegistered, ...seller } = readSellerParty(sqlite, settings, getBusinessTodayIso(), getBusinessName(businessId));
  return {
    settings,
    seller,
    vatRegistered,
    vatAnswered: vatAnswered(sqlite),
    sellerIssues: sellerIssues(seller, { vatRegistered, vatAnswered: vatAnswered(sqlite) }),
    validatorInstalled: validatorAvailable(settings.specificationVersion),
    /** A bank transfer without an account of its own is paid into the main bank account. */
    mainBankHasIban: Boolean(printedBankDetails(sqlite, "sales-invoice", null, "")),
    canConfigure: hasActionPermission(businessId, userId, "einvoicing", "configure"),
  };
}

