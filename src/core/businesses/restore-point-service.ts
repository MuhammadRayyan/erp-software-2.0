import "server-only";

import { randomUUID } from "node:crypto";
import { copyFileSync, existsSync, linkSync, mkdirSync, readdirSync, renameSync, rmSync, statSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { and, desc, eq } from "drizzle-orm";
import { recordAuditEvent } from "@/core/admin/audit-service";
import { DAMAGED, isDamagedDatabase } from "@/core/db/maintenance";
import { getBusinessPaths, makeScratchDirectory, RESTORE_POINTS_DIRECTORY } from "@/core/db/paths";
import { businesses, businessRestorePoints, users } from "@/core/db/system-schema";
import { formatDateTime } from "@/core/format";
import { getSystemDb } from "@/core/db/system";
import { businessMigrations, migrateBusinessDatabase } from "@/core/db/business-migrations";
import { closeBusinessConnection, openBusinessDatabase } from "@/core/db/business";
import { readMigrationState } from "@/core/db/migrations/runner";
import { logger } from "@/core/logger";
import { assertBackupDownload, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { runInWorker } from "@/core/workers/run-in-worker";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { returnWaitingDocumentsToDraft } from "@/modules/approvals/approvals-switch";
import { holdWaitingEInvoices } from "@/modules/einvoicing/outbox/unsent";
import { streamBusinessCopy, type DatabaseSnapshot } from "./backup-service";

/**
 * Restore points: copies of one business kept on the server, to put the
 * business back as it was. Its id, team, address and limits stay; only its
 * own data changes. A restore first makes a point of the present, so it can be
 * undone the same way.
 *
 * The point's data is written into the live database through SQLite's backup
 * API, in one transaction: connections that are already open simply see the
 * restored data, and a failure leaves the business as it was. Attachments are
 * never overwritten (every stored file has its own name): files the point has
 * and the business lost are put back.
 *
 * Who: administrators, people with Settings › "Back up and restore", and the
 * platform admin.
 */

type Kind = "manual" | "daily" | "before_restore";
export type RestorePoint = { id: string; kind: Kind; createdAt: string; createdBy: string | null; sizeBytes: number };

/** Daily points kept: 7 days, then one a week for 4 weeks, then one a month for 3 months. */
const KEEP_DAILY = { days: 7, weeks: 4, months: 3 };
const KEEP = { manual: 20, before_restore: 5 } as const;
const RESTORING = "This business is being restored. It opens again in a moment.";

const pointPaths = (directoryKey: string, id: string) => {
  const directory = path.join(RESTORE_POINTS_DIRECTORY, directoryKey, id);
  return { directory, database: path.join(directory, "business.sqlite"), attachments: path.join(directory, "attachments") };
};

/** The business, for someone allowed to back it up. Looking and downloading also work on a read-only account. */
function authorizedBusiness(businessId: string, userId: string, use: "read" | "change") {
  if (use === "read") assertBackupDownload(businessId, userId);
  else assertMutationPermission(businessId, userId, "settings", "backup");
  const business = getSystemDb().select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!business || business.status === "trash") throw new Error("Business not found.");
  return business;
}

/** Files of one tree linked into another where missing (a link takes no space; copied where links are not possible). */
function linkMissingFiles(from: string, to: string): number {
  if (!existsSync(from)) return 0;
  let bytes = 0;
  mkdirSync(to, { recursive: true });
  for (const entry of readdirSync(from, { withFileTypes: true })) {
    const [source, target] = [path.join(from, entry.name), path.join(to, entry.name)];
    if (entry.isDirectory()) bytes += linkMissingFiles(source, target);
    else if (entry.isFile()) {
      bytes += statSync(source).size;
      if (existsSync(target)) continue;
      try {
        linkSync(source, target);
      } catch {
        copyFileSync(source, target);
      }
    }
  }
  return bytes;
}

/** The database and its write-ahead files. */
const databaseFiles = (database: string) => [database, `${database}-wal`, `${database}-shm`];

async function makePoint(business: typeof businesses.$inferSelect, kind: Kind, userId: string | null, now = new Date()): Promise<string> {
  const id = randomUUID();
  const live = getBusinessPaths(business.directoryKey);
  const point = pointPaths(business.directoryKey, id);
  mkdirSync(point.directory, { recursive: true, mode: 0o700 });
  try {
    let schemaVersion = 0;
    if (business.maintenanceReason === DAMAGED) {
      // It can't be read as a database: its files are kept as they are.
      for (const [index, file] of databaseFiles(live.database).entries()) if (existsSync(file)) copyFileSync(file, databaseFiles(point.database)[index]!);
    } else {
      await runInWorker<DatabaseSnapshot>("migration.worker", "backup.snapshot", { databasePath: live.database, targetPath: point.database }, { timeoutMs: 10 * 60_000 });
      schemaVersion = schemaVersionOf(point.database);
    }
    const attachmentBytes = linkMissingFiles(live.attachments, point.attachments);
    getSystemDb().insert(businessRestorePoints).values({
      id,
      businessId: business.id,
      kind,
      schemaVersion,
      sizeBytes: (statSync(/*turbopackIgnore: true*/ point.database, { throwIfNoEntry: false })?.size ?? 0) + attachmentBytes,
      createdByUserId: userId,
      createdAt: now.toISOString(),
    }).run();
  } catch (error) {
    rmSync(point.directory, { recursive: true, force: true });
    throw error;
  }
  if (kind !== "before_restore") prunePoints(business);
  return id;
}

function schemaVersionOf(file: string): number {
  const sqlite = new Database(file, { readonly: true, fileMustExist: true });
  try {
    return readMigrationState(sqlite, businessMigrations, "restore point").currentVersion;
  } finally {
    sqlite.close();
  }
}

function removePoint(directoryKey: string, id: string) {
  getSystemDb().delete(businessRestorePoints).where(eq(businessRestorePoints.id, id)).run();
  rmSync(pointPaths(directoryKey, id).directory, { recursive: true, force: true });
}

/** Ids of the daily points to keep, newest first: the newest of each of the last days, weeks and months. */
export function dailyPointsToKeep(points: readonly { id: string; createdAt: string }[]): Set<string> {
  const keep = new Set<string>();
  const newest = [...points].sort((a, b) => b.createdAt.localeCompare(a.createdAt));
  const buckets: [number, (iso: string) => string][] = [
    [KEEP_DAILY.days, (iso) => iso.slice(0, 10)],
    [KEEP_DAILY.weeks, (iso) => String(Math.floor(Date.parse(iso) / (7 * 86_400_000)))],
    [KEEP_DAILY.months, (iso) => iso.slice(0, 7)],
  ];
  for (const [count, bucketOf] of buckets) {
    const seen = new Set<string>();
    for (const point of newest) {
      const bucket = bucketOf(point.createdAt);
      if (seen.has(bucket)) continue;
      if (seen.size === count) break;
      seen.add(bucket);
      keep.add(point.id);
    }
  }
  return keep;
}

/** Deletes the points past what is kept, but never `keepId`. */
function prunePoints(business: { id: string; directoryKey: string }, keepId?: string) {
  const rows = getSystemDb().select().from(businessRestorePoints).where(eq(businessRestorePoints.businessId, business.id)).orderBy(desc(businessRestorePoints.createdAt)).all();
  const keepDaily = dailyPointsToKeep(rows.filter((row) => row.kind === "daily"));
  const surplus = [
    ...rows.filter((row) => row.kind === "daily" && !keepDaily.has(row.id)),
    ...rows.filter((row) => row.kind === "manual").slice(KEEP.manual),
    ...rows.filter((row) => row.kind === "before_restore").slice(KEEP.before_restore),
  ];
  for (const row of surplus) if (row.id !== keepId) removePoint(business.directoryKey, row.id);
}

/** A business's restore points, newest first (one whose files are gone is left out). */
export function listRestorePoints(businessId: string, userId: string): RestorePoint[] {
  const business = authorizedBusiness(businessId, userId, "read");
  return getSystemDb()
    .select({ point: businessRestorePoints, createdBy: users.name })
    .from(businessRestorePoints)
    .leftJoin(users, eq(users.id, businessRestorePoints.createdByUserId))
    .where(eq(businessRestorePoints.businessId, businessId))
    .orderBy(desc(businessRestorePoints.createdAt))
    .all()
    .filter(({ point }) => existsSync(/*turbopackIgnore: true*/ pointPaths(business.directoryKey, point.id).database))
    .map(({ point, createdBy }) => ({ id: point.id, kind: point.kind, createdAt: point.createdAt, createdBy, sizeBytes: point.sizeBytes }));
}

function requirePoint(business: { id: string; directoryKey: string }, pointId: string) {
  const row = getSystemDb().select().from(businessRestorePoints).where(and(eq(businessRestorePoints.id, pointId), eq(businessRestorePoints.businessId, business.id))).get();
  const files = row ? pointPaths(business.directoryKey, row.id) : null;
  if (!row || !files || !existsSync(files.database)) throw new Error("This restore point no longer exists.");
  return { row, files };
}

/** "Back up now". */
export async function createRestorePoint(businessId: string, userId: string): Promise<string> {
  const business = authorizedBusiness(businessId, userId, "change");
  const id = await makePoint(business, "manual", userId);
  recordAuditEvent({ action: "business.restore_point_created", actorUserId: userId, businessId, targetType: "business", targetId: businessId, metadata: { businessName: business.name, restorePointId: id } });
  return id;
}

export function deleteRestorePoint(businessId: string, userId: string, pointId: string) {
  const business = authorizedBusiness(businessId, userId, "change");
  const { row } = requirePoint(business, pointId);
  removePoint(business.directoryKey, row.id);
  recordAuditEvent({ action: "business.restore_point_deleted", actorUserId: userId, businessId, targetType: "business", targetId: businessId, metadata: { businessName: business.name, restorePointId: row.id, createdAt: row.createdAt } });
}

/** A restore point as a backup file (.erpbackup), which My businesses › Import opens as a separate copy. */
export async function downloadRestorePoint(businessId: string, userId: string, pointId: string, signal?: AbortSignal) {
  const business = authorizedBusiness(businessId, userId, "read");
  const { row, files } = requirePoint(business, pointId);
  recordAuditEvent({ action: "business.backup_downloaded", actorUserId: userId, businessId, targetType: "business", targetId: businessId, metadata: { businessName: business.name, restorePointId: row.id } });
  return streamBusinessCopy(business, files, signal);
}

/**
 * E-invoices that reached (or may have reached) a real provider and are not
 * sent in the restore point: their numbers would be used again. Only a
 * refusal by the provider itself means it never went out.
 */
function assertNoEInvoiceSentSince(live: Database.Database, restored: Database.Database) {
  const sent = live.prepare(`
    SELECT d.id, d.status FROM einvoice_documents d
    WHERE d.environment NOT IN ('mock', 'disabled') AND NOT (d.status = 'Rejected' AND d.rejection_stage = 'provider')
      AND (d.status IN ('Submitting', 'Submitted', 'Accepted')
        OR EXISTS (SELECT 1 FROM einvoice_submissions s WHERE s.document_id = d.id AND COALESCE(s.provider_environment, d.environment) NOT IN ('mock', 'disabled')))
  `).all() as { id: string; status: string }[];
  const known = restored.prepare("SELECT 1 FROM einvoice_documents WHERE id = ? AND (status IN ('Submitted', 'Accepted') OR (status = ? AND attempt_count > 0))");
  const count = sent.filter((row) => !known.get(row.id, row.status)).length;
  if (count) throw new Error(`${count} e-invoice${count === 1 ? " was" : "s were"} sent after this restore point. Restoring would use ${count === 1 ? "its number" : "their numbers"} again. Download the restore point and import it as a copy instead.`);
}

/**
 * The point of the present made before a restore. A request that was already
 * open may still write while it is copied: then it is copied again, so what it
 * wrote is in the undo point.
 */
async function makeUndoPoint(business: typeof businesses.$inferSelect, userId: string, live: Database.Database | null): Promise<string> {
  const version = () => live?.pragma("data_version", { simple: true });
  for (let attempt = 1; ; attempt += 1) {
    const before = version();
    const id = await makePoint(business, "before_restore", userId);
    if (version() === before) return id;
    removePoint(business.directoryKey, id);
    if (attempt === 5) throw new Error("This business is being changed right now. Try again in a moment.");
  }
}

/**
 * Puts a business back as it was at a restore point. The point is prepared and
 * checked first; then a point of the present is made (returned, to undo this),
 * and only then the business changes. It is closed to everyone meanwhile;
 * background work waits too.
 */
export async function restoreBusinessToPoint(businessId: string, userId: string, pointId: string): Promise<{ undoPointId: string; eInvoicesHeld: number }> {
  const business = authorizedBusiness(businessId, userId, "change");
  if (business.maintenanceReason === RESTORING) throw new Error("This business is already being restored.");
  const { row, files } = requirePoint(business, pointId);
  const damaged = business.maintenanceReason === DAMAGED;
  const { database, attachments } = getBusinessPaths(business.directoryKey);
  const setMaintenance = (reason: string | null) => getSystemDb().update(businesses).set({ maintenanceReason: reason }).where(eq(businesses.id, businessId)).run();
  const scratch = makeScratchDirectory("restore-");
  let restored: Database.Database | null = null;
  let live: Database.Database | null = null;
  let undoPointId: string | null = null;
  let replaced = false;
  setMaintenance(RESTORING);
  try {
    const prepared = path.join(scratch, "business.sqlite");
    copyFileSync(files.database, prepared);
    restored = new Database(prepared);
    migrateBusinessDatabase(restored, `restore point ${row.id}`);
    if (restored.pragma("integrity_check", { simple: true }) !== "ok") throw new Error("This restore point is damaged and can't be used.");
    returnWaitingDocumentsToDraft(restored);
    const eInvoicesHeld = holdWaitingEInvoices(restored, { reason: "Business restored: not sent. Review before sending.", jobReason: "Cancelled: business restored to an earlier point", jobs: "sending" }).heldDocuments;
    const currency = (restored.prepare("SELECT base_currency_code AS code FROM business_currency_settings WHERE id = 'default'").get() as { code: string } | undefined)?.code ?? business.currency;
    if (!damaged) {
      live = new Database(database, { readonly: true, fileMustExist: true });
      assertNoEInvoiceSentSince(live, restored);
    }

    undoPointId = await makeUndoPoint(business, userId, live);
    if (live) assertNoEInvoiceSentSince(live, restored);
    linkMissingFiles(files.attachments, attachments);
    if (damaged) {
      // SQLite can't write into a damaged file: a new one takes its place.
      const replacement = `${database}.restored`;
      await restored.backup(replacement);
      closeBusinessConnection(business.directoryKey);
      for (const file of databaseFiles(database)) rmSync(file, { force: true });
      renameSync(replacement, database);
    } else {
      live?.close();
      await restored.backup(database);
    }
    replaced = true;

    const now = new Date().toISOString();
    const restorePointId = row.id;
    getSystemDb().transaction(() => {
      getSystemDb().update(businesses).set({ maintenanceReason: null, currency, updatedAt: now }).where(eq(businesses.id, businessId)).run();
      recordAuditEvent({ action: "business.restored_to_point", actorUserId: userId, businessId, targetType: "business", targetId: businessId, at: now, metadata: { businessName: business.name, restorePointId, pointCreatedAt: row.createdAt, undoPointId, eInvoicesHeld } });
    });
    recordActivity(businessId, {
      userId,
      action: "restored",
      entityType: "business",
      entityId: businessId,
      summary: `Restored to the restore point of ${formatDateTime(row.createdAt)}`,
      details: { restorePointId, undoPointId, eInvoicesHeld },
      sqlite: openBusinessDatabase(business.directoryKey).sqlite,
    });
    prunePoints(business, restorePointId);
    return { undoPointId, eInvoicesHeld };
  } catch (error) {
    setMaintenance(replaced ? null : business.maintenanceReason);
    // Nothing changed: the undo point is of no use, and must not push out an earlier one.
    if (!replaced && undoPointId) removePoint(business.directoryKey, undoPointId);
    throw error;
  } finally {
    if (restored?.open) restored.close();
    if (live?.open) live.close();
    rmSync(scratch, { recursive: true, force: true });
  }
}

/**
 * A server that stopped during a restore leaves the business marked as being
 * restored. Run at startup, before background work: the file changes in one
 * transaction, so it holds either the old or the restored data and opens again.
 */
export function finishInterruptedRestores() {
  for (const business of getSystemDb().select().from(businesses).where(eq(businesses.maintenanceReason, RESTORING)).all()) {
    const maintenanceReason = isDamagedDatabase(getBusinessPaths(business.directoryKey).database) ? DAMAGED : null;
    getSystemDb().update(businesses).set({ maintenanceReason }).where(eq(businesses.id, business.id)).run();
    logger.warn("A restore was interrupted by a restart", { businessId: business.id, metadata: { damaged: Boolean(maintenanceReason) } });
  }
}

/** Daily points for the businesses that changed since their last one. Runs from the background runner; one failure never stops the rest. */
export async function makeDailyRestorePoints(now = new Date()) {
  const newestDaily = new Map<string, string>();
  for (const row of getSystemDb().select().from(businessRestorePoints).where(eq(businessRestorePoints.kind, "daily")).all()) {
    if (row.createdAt > (newestDaily.get(row.businessId) ?? "")) newestDaily.set(row.businessId, row.createdAt);
  }
  for (const business of getSystemDb().select().from(businesses).all()) {
    if (business.status === "trash" || business.archived || business.maintenanceReason) continue;
    const last = newestDaily.get(business.id);
    if (last && now.getTime() - Date.parse(last) < 24 * 60 * 60_000) continue;
    const { database } = getBusinessPaths(business.directoryKey);
    const changedAt = Math.max(...[database, `${database}-wal`].map((file) => statSync(/*turbopackIgnore: true*/ file, { throwIfNoEntry: false })?.mtimeMs ?? 0));
    if (last && changedAt <= Date.parse(last)) continue;
    try {
      await makePoint(business, "daily", null, now);
    } catch (error) {
      logger.error("Daily restore point failed", { businessId: business.id, error });
    }
  }
}

/** Removes the files of a business that is permanently deleted (its rows go with it). */
export function removeRestorePointFiles(directoryKey: string) {
  rmSync(path.join(RESTORE_POINTS_DIRECTORY, directoryKey), { recursive: true, force: true });
}

/** Daily points, looked for every hour (a business is due 24 hours after its last one). Started with the server. */
export function startDailyRestorePoints() {
  if (process.env.ERP_BACKGROUND_JOBS === "off") return;
  let running = false;
  const run = async () => {
    if (running) return;
    running = true;
    try {
      await makeDailyRestorePoints();
    } catch (error) {
      logger.error("Daily restore points failed", { error });
    } finally {
      running = false;
    }
  };
  setTimeout(() => void run(), 2 * 60_000).unref();
  setInterval(() => void run(), 60 * 60_000).unref();
}
