import { assertBusinessAdministrator, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessAccess, hasActionPermission } from "@/core/permissions/permissions";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, formatMoney } from "@/core/format";
import { FieldInputError } from "@/lib/action-result";
import { compareNamesNumeric } from "@/lib/compare-text";
import { parseSignedMoneyToMinor } from "@/modules/accounting/calculations/money";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import { userNames } from "@/modules/shared/user-names";
import { namedByDates } from "./vat-period-words";
import { buildVatSnapshot, getVatWorkingPaper } from "./vat-report-service";
import {
  filedExternallyInputSchema,
  reopenPeriodInputSchema,
  vatAdjustmentInputSchema,
  vatPeriodInputSchema,
  type FiledExternallyInput,
  type ReopenPeriodInput,
  type VatAdjustmentInput,
  type VatPeriodInput,
} from "./vat-period-input";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];
type VatPeriodRow = {
  id: string;
  period_reference: string;
  start_date: string;
  end_date: string;
  filing_due_date: string;
  status: string;
  finalized_at: string | null;
  finalized_by: string | null;
  filed_at: string | null;
  filed_by: string | null;
  filing_reference: string | null;
  reopened_at: string | null;
  reopened_by: string | null;
  reopen_reason: string | null;
  notes: string | null;
  created_at: string;
  updated_at: string;
};

const AUDIT_WORDS = {
  created: { action: "created", verb: "Created VAT period" },
  prepared: { action: "updated", verb: "Marked as prepared: VAT period" },
  adjustment_added: { action: "updated", verb: "Added an adjustment to VAT period" },
  finalized: { action: "posted", verb: "Finalized VAT period" },
  reopened: { action: "updated", verb: "Reopened VAT period" },
  filed_externally: { action: "updated", verb: "Marked as filed: VAT period" },
} as const;

/** Steps the period's own history has no name for (its list of names is fixed in the database): only the activity log has them, which never clears a VAT period's entries. */
const LOGGED_STEPS = {
  changed: { action: "updated", verb: "Changed VAT period" },
  adjustment_removed: { action: "updated", verb: "Took back an adjustment to VAT period" },
} as const;

function logStep(businessId: string, sqlite: Sqlite, period: Pick<VatPeriodRow, "id" | "period_reference">, step: keyof typeof LOGGED_STEPS, userId: string, note: string) {
  const words = LOGGED_STEPS[step];
  // The history of a return may not have holes: without the entry there is no change either.
  if (!recordActivity(businessId, {
    userId, action: words.action, entityType: "vat_period", entityId: period.id, entityNumber: period.period_reference,
    summary: `${words.verb} ${period.period_reference}`, details: { step, note }, sqlite,
  })) throw new Error("This could not be written to the history, so nothing was changed. Try again.");
}

/** The period's own history, and the same step in the business's activity log. */
function audit(businessId: string, sqlite: Sqlite, periodId: string, action: keyof typeof AUDIT_WORDS, userId: string, reason?: string | null) {
  sqlite.prepare(`
    INSERT INTO vat_period_audit (id, period_id, action, reason_or_reference, created_by, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), periodId, action, reason ?? null, userId, new Date().toISOString());
  const { period_reference: reference } = sqlite.prepare("SELECT period_reference FROM vat_periods WHERE id = ?").get(periodId) as { period_reference: string };
  const words = AUDIT_WORDS[action];
  recordActivity(businessId, {
    userId, action: words.action, entityType: "vat_period", entityId: periodId, entityNumber: reference,
    summary: `${words.verb} ${reference}`, details: reason ? { note: reason } : null, sqlite,
  });
}

function recalculateLock(sqlite: Sqlite) {
  const row = sqlite.prepare(`
    SELECT MAX(end_date) AS lock_date FROM vat_periods
    WHERE status IN ('finalized', 'filed_externally')
  `).get() as { lock_date: string | null };
  sqlite.prepare("UPDATE business_tax_settings SET tax_lock_date = ?, updated_at = ? WHERE id = 'default'")
    .run(row.lock_date, new Date().toISOString());
}

const readPeriod = (sqlite: Sqlite, periodId: string) =>
  sqlite.prepare("SELECT * FROM vat_periods WHERE id = ?").get(periodId) as VatPeriodRow | undefined;

/** A period that was finalized once holds what was, or could have been, filed: it stays as it is. Before that it only groups dates. */
const wasFinalized = (sqlite: Sqlite, period: VatPeriodRow) =>
  Boolean(period.finalized_at) || !["open", "prepared"].includes(period.status) || Boolean(sqlite.prepare("SELECT 1 FROM vat_period_snapshots WHERE period_id = ? LIMIT 1").get(period.id));

export function listVatPeriods(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const periods = sqlite.prepare("SELECT * FROM vat_periods ORDER BY start_date DESC").all() as VatPeriodRow[];
  return periods.map((period) => {
    const report = getVatWorkingPaper(businessId, userId, String(period.id));
    return { ...period, net_vat_minor: report.netVatMinor, needs_review: report.reviewCount > 0, can_change: !wasFinalized(sqlite, period), adjustment_count: report.adjustments.length };
  });
}

type Snapshot = ReturnType<typeof buildVatSnapshot> & { filedExternally?: { filedAt: string; filingReference: string | null } };
type SnapshotRow = { id: string; snapshot_kind: "finalized" | "filed_externally"; snapshot_json: string; created_by: string; created_at: string };

/** The figures of a return as they were when it was finalized or filed. */
export function getVatSnapshot(businessId: string, userId: string, periodId: string, snapshotId: string) {
  const row = getBusinessDb(businessId, userId).sqlite.prepare("SELECT * FROM vat_period_snapshots WHERE id = ? AND period_id = ?").get(snapshotId, periodId) as SnapshotRow | undefined;
  // The first copies (July 2026) have no boxes yet: there is nothing to print.
  const figures = row && (JSON.parse(row.snapshot_json) as Snapshot);
  return row && figures?.vat201 ? { kind: row.snapshot_kind, createdAt: row.created_at, ...figures } : null;
}

export type VatPeriodStep = { id: string; step: string; note: string | null; at: string; by: string | null; filing?: { snapshotId: string; filedAt: string; reference: string | null; netVatMinor: number; printable: boolean } };

export function getVatPeriod(businessId: string, userId: string, periodId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const period = readPeriod(sqlite, periodId);
  if (!period) return null;
  const auditRows = sqlite.prepare("SELECT * FROM vat_period_audit WHERE period_id = ? ORDER BY created_at DESC, rowid DESC").all(periodId) as { id: string; action: string; reason_or_reference: string | null; created_by: string; created_at: string }[];
  const snapshots = sqlite.prepare("SELECT * FROM vat_period_snapshots WHERE period_id = ? ORDER BY created_at DESC, rowid DESC").all(periodId) as SnapshotRow[];
  const logged = sqlite.prepare(`
    SELECT id, json_extract(details_json, '$.step') AS step, json_extract(details_json, '$.note') AS note, user_name AS by, created_at AS at
    FROM activity_logs WHERE entity_type = 'vat_period' AND entity_id = ? AND json_extract(details_json, '$.step') IS NOT NULL
  `).all(periodId) as VatPeriodStep[];
  const names = userNames(auditRows.map((row) => row.created_by));
  // Every filing made one entry and one copy of the figures, so they pair up by their order.
  const filings = snapshots.filter((row) => row.snapshot_kind === "filed_externally").map((row) => {
    const figures = JSON.parse(row.snapshot_json) as Snapshot;
    return { snapshotId: row.id, filedAt: figures.filedExternally!.filedAt, reference: figures.filedExternally!.filingReference, netVatMinor: figures.totals.netVatMinor, printable: Boolean(figures.vat201) };
  });
  const filingSteps = auditRows.filter((row) => row.action === "filed_externally");
  const history: VatPeriodStep[] = [
    ...auditRows.map((row) => ({ id: row.id, step: row.action, note: row.reason_or_reference, at: row.created_at, by: names.get(row.created_by) ?? null, filing: filings[filingSteps.indexOf(row)] })),
    ...logged,
  ].sort((a, b) => b.at.localeCompare(a.at));
  return { period, audit: auditRows, snapshots, history, canChange: !wasFinalized(sqlite, period) };
}

/**
 * What was filed last against what the books say now, for a return that was
 * reopened: the net VAT of both, and the boxes that are different. Null while
 * the period is filed, or was never.
 */
export function compareWithFiled(businessId: string, userId: string, periodId: string, now: Pick<ReturnType<typeof getVatWorkingPaper>, "vat201" | "netVatMinor">) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare(`
    SELECT s.* FROM vat_period_snapshots s INNER JOIN vat_periods p ON p.id = s.period_id
    WHERE s.period_id = ? AND s.snapshot_kind = 'filed_externally' AND p.status <> 'filed_externally' ORDER BY s.created_at DESC, s.rowid DESC LIMIT 1
  `).get(periodId) as SnapshotRow | undefined;
  if (!row) return null;
  const filed = JSON.parse(row.snapshot_json) as Snapshot;
  const boxes = (vat201: Snapshot["vat201"] | undefined) => new Map((vat201 ? [...vat201.outputs, ...vat201.inputs] : []).map((box) => [`${box.box} ${box.label}`, box]));
  const [before, after] = [boxes(filed.vat201), boxes(now.vat201)];
  const none = { amountMinor: 0, vatMinor: 0 };
  return {
    snapshotId: row.id,
    printable: Boolean(filed.vat201),
    filedAt: filed.filedExternally!.filedAt,
    reference: filed.filedExternally!.filingReference,
    filedNetMinor: filed.totals.netVatMinor,
    differenceMinor: now.netVatMinor - filed.totals.netVatMinor,
    boxes: filed.vat201 ? [...new Set([...after.keys(), ...before.keys()])].map((key) => {
      const [was, is] = [before.get(key) ?? none, after.get(key) ?? none];
      const { box, label } = (after.get(key) ?? before.get(key))!;
      return { box, label, was, is };
    }).filter(({ was, is }) => was.amountMinor !== is.amountMinor || was.vatMinor !== is.vatMinor)
      .sort((a, b) => compareNamesNumeric(a.box, b.box)) : [],
  };
}

/** Refuses dates another period has, and a name that is taken. */
function assertPeriodFits(sqlite: Sqlite, data: { periodReference: string; startDate: string; endDate: string }, ownId = "") {
  const overlap = sqlite.prepare("SELECT * FROM vat_periods WHERE start_date <= ? AND end_date >= ? AND id <> ? ORDER BY start_date LIMIT 1")
    .get(data.endDate, data.startDate, ownId) as VatPeriodRow | undefined;
  if (overlap) {
    const dates = `${formatDate(overlap.start_date)} to ${formatDate(overlap.end_date)}`;
    const other = namedByDates(overlap) ? `another period, ${dates}` : `${overlap.period_reference} (${dates})`;
    // The date that is inside the other period is the one to look at.
    const field = data.startDate >= overlap.start_date ? "startDate" : "endDate";
    throw new FieldInputError(field, `These dates overlap with ${other}. ${wasFinalized(sqlite, overlap) ? "Choose other dates." : "Change that period or choose other dates."}`);
  }
  if (sqlite.prepare("SELECT 1 FROM vat_periods WHERE period_reference = ? AND id <> ?").get(data.periodReference, ownId)) {
    throw new FieldInputError("periodReference", `There is a VAT period called ${data.periodReference} already.`);
  }
}

/** The bookkeeper makes the VAT return, as an administrator does; that it was filed, and opening it again, is for an administrator to say. */
export const mayPrepareVat = (businessId: string, userId: string) =>
  getBusinessAccess(businessId, userId)?.membership.role === "administrator" ? hasActionPermission(businessId, userId, "settings", "edit") : hasActionPermission(businessId, userId, "accounting", "post");
export function assertMayPrepareVat(businessId: string, userId: string) {
  if (getBusinessAccess(businessId, userId)?.membership.role === "administrator") assertBusinessAdministrator(businessId, userId);
  else assertMutationPermission(businessId, userId, "accounting", "post");
}

export function createVatPeriod(businessId: string, userId: string, input: VatPeriodInput) {
  assertMayPrepareVat(businessId, userId);
  const data = vatPeriodInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = randomUUID();
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    assertPeriodFits(sqlite, data);
    sqlite.prepare(`
      INSERT INTO vat_periods (
        id, period_reference, start_date, end_date, filing_due_date, status, notes, created_at, updated_at
      ) VALUES (?, ?, ?, ?, ?, 'open', ?, ?, ?)
    `).run(id, data.periodReference, data.startDate, data.endDate, data.filingDueDate, data.notes || null, now, now);
    audit(businessId, sqlite, id, "created", userId, data.notes || null);
  }).immediate();
  return id;
}

const FINALIZED_ONCE = "This VAT period was finalized before, so its dates stay and it can't be deleted.";

/** Its name, dates and due date, until it is finalized for the first time. Adjustments stay with it. */
export function updateVatPeriod(businessId: string, userId: string, periodId: string, input: VatPeriodInput) {
  assertMayPrepareVat(businessId, userId);
  const data = vatPeriodInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const period = readPeriod(sqlite, periodId);
    if (!period) throw new Error("This VAT period is not there any more.");
    if (wasFinalized(sqlite, period)) throw new Error(FINALIZED_ONCE);
    assertPeriodFits(sqlite, data, periodId);
    const says = (row: { reference: string; start: string; end: string; due: string }) => `${row.reference}, ${formatDate(row.start)} to ${formatDate(row.end)}, due ${formatDate(row.due)}`;
    const before = says({ reference: period.period_reference, start: period.start_date, end: period.end_date, due: period.filing_due_date });
    const after = says({ reference: data.periodReference, start: data.startDate, end: data.endDate, due: data.filingDueDate });
    if (before === after) return;
    // Prepared for other dates is not prepared.
    const sameDates = period.start_date === data.startDate && period.end_date === data.endDate;
    sqlite.prepare("UPDATE vat_periods SET period_reference = ?, start_date = ?, end_date = ?, filing_due_date = ?, status = ?, updated_at = ? WHERE id = ?")
      .run(data.periodReference, data.startDate, data.endDate, data.filingDueDate, sameDates ? period.status : "open", new Date().toISOString(), periodId);
    logStep(businessId, sqlite, { id: periodId, period_reference: data.periodReference }, "changed", userId, `${before} → ${after}`);
  }).immediate();
}

/** Takes away a period that was never finalized, with its adjustments. The documents in it stay as they are. */
export function deleteVatPeriod(businessId: string, userId: string, periodId: string) {
  assertMayPrepareVat(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const period = readPeriod(sqlite, periodId);
    if (!period) throw new Error("This VAT period is not there any more.");
    if (wasFinalized(sqlite, period)) throw new Error(FINALIZED_ONCE);
    const clearing = sqlite.prepare("SELECT journal_number FROM manual_journals WHERE vat_period_id = ? AND document_status <> 'void' LIMIT 1").pluck().get(periodId) as string | undefined;
    if (clearing) throw new Error(`Journal entry ${clearing} clears the VAT of this period. Delete that first.`);
    sqlite.prepare("UPDATE manual_journals SET vat_period_id = NULL WHERE vat_period_id = ?").run(periodId);
    const adjustments = readAdjustments(sqlite, periodId);
    const { code } = getBaseCurrency(sqlite);
    sqlite.prepare("DELETE FROM vat_periods WHERE id = ?").run(periodId);
    recordActivity(businessId, {
      userId, action: "deleted", entityType: "vat_period", entityId: periodId, entityNumber: period.period_reference, summary: `Deleted VAT period ${period.period_reference}`,
      details: { startDate: period.start_date, endDate: period.end_date, filingDueDate: period.filing_due_date, ...(adjustments.length ? { adjustments: adjustments.map((row) => adjustmentText(row, code)) } : {}) }, sqlite,
    });
  }).immediate();
}

type AdjustmentRow = { id: string; report_bucket: string; amount_minor: number; vat_amount_minor: number; reason: string; reference: string | null };
const readAdjustments = (sqlite: Sqlite, periodId: string) => sqlite.prepare("SELECT * FROM vat_adjustments WHERE period_id = ? ORDER BY created_at").all(periodId) as AdjustmentRow[];
const adjustmentText = (row: AdjustmentRow, currency: string) =>
  `${row.reason}${row.reference ? ` (${row.reference})` : ""}: ${row.report_bucket === "output_vat_adjustment" ? "output" : "input"} VAT ${formatMoney(row.vat_amount_minor, currency).replaceAll("\u00a0", " ")}`;

/** Takes back an adjustment while the return is open or reopened. The history keeps that it was there. */
export function removeVatAdjustment(businessId: string, userId: string, periodId: string, adjustmentId: string) {
  assertMayPrepareVat(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const period = readPeriod(sqlite, periodId);
    const adjustment = period && readAdjustments(sqlite, periodId).find((row) => row.id === adjustmentId);
    if (!period || !adjustment) throw new Error("This adjustment is not there any more.");
    if (["finalized", "filed_externally"].includes(period.status)) throw new Error("Reopen the VAT period before taking back an adjustment.");
    sqlite.prepare("DELETE FROM vat_adjustments WHERE id = ?").run(adjustmentId);
    logStep(businessId, sqlite, period, "adjustment_removed", userId, adjustmentText(adjustment, getBaseCurrency(sqlite).code));
  }).immediate();
}

export function markVatPeriodPrepared(businessId: string, userId: string, periodId: string) {
  assertMayPrepareVat(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const period = sqlite.prepare("SELECT status FROM vat_periods WHERE id = ?").get(periodId) as { status: string } | undefined;
    if (!period || !["open", "reopened", "prepared"].includes(period.status)) throw new Error("Only an Open or Reopened VAT period can be prepared.");
    sqlite.prepare("UPDATE vat_periods SET status = 'prepared', updated_at = ? WHERE id = ?").run(new Date().toISOString(), periodId);
    audit(businessId, sqlite, periodId, "prepared", userId);
  }).immediate();
}

export function addVatAdjustment(businessId: string, userId: string, periodId: string, input: VatAdjustmentInput) {
  assertMayPrepareVat(businessId, userId);
  const data = vatAdjustmentInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const period = sqlite.prepare("SELECT status FROM vat_periods WHERE id = ?").get(periodId) as { status: string } | undefined;
    if (!period || ["finalized", "filed_externally"].includes(period.status)) throw new Error("Reopen the VAT period before adding an adjustment.");
    const now = new Date().toISOString();
    sqlite.prepare(`
      INSERT INTO vat_adjustments (
        id, period_id, report_bucket, amount_minor, vat_amount_minor, reason, reference, created_by, created_at
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(randomUUID(), periodId, data.reportBucket, parseSignedMoneyToMinor(data.amount, "Adjustment amount"),
      parseSignedMoneyToMinor(data.vatAmount, "Adjustment VAT"), data.reason, data.reference || null, userId, now);
    audit(businessId, sqlite, periodId, "adjustment_added", userId, `${data.reason}${data.reference ? ` (${data.reference})` : ""}`);
  }).immediate();
}

export function finalizeVatPeriod(businessId: string, userId: string, periodId: string) {
  assertMayPrepareVat(businessId, userId);
  const { sqlite } = getBusinessDb(businessId, userId);
  const snapshot = buildVatSnapshot(businessId, userId, periodId);
  if (snapshot.reviewCount > 0) throw new Error("Resolve the VAT Data Review items in this period before finalizing.");
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const period = sqlite.prepare("SELECT status FROM vat_periods WHERE id = ?").get(periodId) as { status: string } | undefined;
    if (!period || !["open", "prepared", "reopened"].includes(period.status)) throw new Error("This VAT period cannot be finalized from its current status.");
    sqlite.prepare(`
      INSERT INTO vat_period_snapshots (id, period_id, snapshot_kind, snapshot_json, created_by, created_at)
      VALUES (?, ?, 'finalized', ?, ?, ?)
    `).run(randomUUID(), periodId, JSON.stringify(snapshot), userId, now);
    sqlite.prepare(`
      UPDATE vat_periods SET status = 'finalized', finalized_at = ?, finalized_by = ?, updated_at = ? WHERE id = ?
    `).run(now, userId, now, periodId);
    audit(businessId, sqlite, periodId, "finalized", userId);
    recalculateLock(sqlite);
  }).immediate();
}

export function reopenVatPeriod(businessId: string, userId: string, periodId: string, input: ReopenPeriodInput) {
  assertBusinessAdministrator(businessId, userId);
  const data = reopenPeriodInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const period = sqlite.prepare("SELECT status FROM vat_periods WHERE id = ?").get(periodId) as { status: string } | undefined;
    if (!period || !["finalized", "filed_externally"].includes(period.status)) throw new Error("Only a Finalized or Filed Externally period can be reopened.");
    sqlite.prepare(`
      UPDATE vat_periods SET status = 'reopened', reopened_at = ?, reopened_by = ?, reopen_reason = ?, updated_at = ? WHERE id = ?
    `).run(now, userId, data.reason, now, periodId);
    audit(businessId, sqlite, periodId, "reopened", userId, data.reason);
    recalculateLock(sqlite);
  }).immediate();
}

export function markVatPeriodFiledExternally(businessId: string, userId: string, periodId: string, input: FiledExternallyInput) {
  assertBusinessAdministrator(businessId, userId);
  const data = filedExternallyInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const period = sqlite.prepare("SELECT status FROM vat_periods WHERE id = ?").get(periodId) as { status: string } | undefined;
    if (!period || period.status !== "finalized") throw new Error("Finalize the VAT period before marking it Filed Externally.");
    const finalized = sqlite.prepare(`
      SELECT snapshot_json FROM vat_period_snapshots
      WHERE period_id = ? AND snapshot_kind = 'finalized' ORDER BY created_at DESC LIMIT 1
    `).get(periodId) as { snapshot_json: string } | undefined;
    if (!finalized) throw new Error("The finalized VAT snapshot could not be found.");
    const filedSnapshot = {
      ...(JSON.parse(finalized.snapshot_json) as Record<string, unknown>),
      filedExternally: {
        filedAt: data.filedAt,
        filedBy: userId,
        filingReference: data.filingReference || null,
        recordedAt: now,
        submissionPerformedByErp: false,
      },
    };
    sqlite.prepare(`
      INSERT INTO vat_period_snapshots (id, period_id, snapshot_kind, snapshot_json, created_by, created_at)
      VALUES (?, ?, 'filed_externally', ?, ?, ?)
    `).run(randomUUID(), periodId, JSON.stringify(filedSnapshot), userId, now);
    sqlite.prepare(`
      UPDATE vat_periods SET status = 'filed_externally', filed_at = ?, filed_by = ?,
        filing_reference = ?, updated_at = ? WHERE id = ?
    `).run(data.filedAt, userId, data.filingReference || null, now, periodId);
    audit(businessId, sqlite, periodId, "filed_externally", userId, data.filingReference || "Filed outside the ERP");
    recalculateLock(sqlite);
  }).immediate();
}
