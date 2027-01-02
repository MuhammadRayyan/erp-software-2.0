import { getBusinessDateIso } from "@/core/format";
import { assertActiveUser } from "@/core/auth/active-user";
import { assertBackupDownload } from "@/core/permissions/mutation-permissions";
import { createHash, randomUUID } from "node:crypto";
import { createReadStream, existsSync, mkdirSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import JSZip from "jszip";
import { z } from "zod";
import { collectStreamToBuffer, createStreamingZipStream } from "@/lib/streaming-zip";
import { closeBusinessConnection, getBusinessDb, openBusinessDatabase } from "@/core/db/business";
import { sqliteTableExists, validateSqliteSchema } from "@/core/db/migrations/schema-validation";
import { getBusinessPaths, makeScratchDirectory } from "@/core/db/paths";
import { enforceReferenceSchemaObjects } from "@/core/db/schema-objects";
import { businesses, users } from "@/core/db/system-schema";
import { getSystemDb } from "@/core/db/system";
import { runInWorker } from "@/core/workers/run-in-worker";
import { assertBusinessQuota, getBusinessForUser, insertBusinessWithQuota, listBusinessesForUser } from "./business-service";
import { findBusinessTableDrift } from "./backup-schema";
import { recordAuditEvent } from "@/core/admin/audit-service";
import { sanitizeRestoredEInvoicing } from "@/modules/einvoicing/restore-sanitizer";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import {
  BACKUP_ZIP_LIMITS,
  assertZipWithinDeclaredLimits,
  createZipBudget,
  readZipEntryLimited,
} from "./zip-limits";

const legacyManifestSchema = z.object({
  formatVersion: z.literal(1),
  applicationVersion: z.string(),
  originalBusinessName: z.string().min(1).max(100),
  exportedAt: z.iso.datetime(),
  databaseSha256: z.string().regex(/^[a-f0-9]{64}$/),
});

const manifestSchema = z.discriminatedUnion("formatVersion", [
  legacyManifestSchema,
  z.object({
    formatVersion: z.literal(2),
    applicationVersion: z.string(),
    originalBusinessName: z.string().min(1).max(100),
    exportedAt: z.iso.datetime(),
    databaseSha256: z.string().regex(/^[a-f0-9]{64}$/),
    country: z.string().min(2).max(80),
    baseCurrencyCode: z.string().length(3),
    financialYearStartMonth: z.number().int().min(1).max(12),
    currencyConfiguration: z.array(z.object({
      code: z.string().length(3),
      name: z.string(),
      symbol: z.string().nullable(),
      minorUnit: z.number().int().min(0).max(6),
      isBase: z.boolean(),
      isActive: z.boolean(),
    })),
  }),
]);

function checksum(data: Buffer | Uint8Array) {
  return createHash("sha256").update(data).digest("hex");
}

function checksumFile(filePath: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath);
    stream.on("data", (chunk) => hash.update(chunk));
    stream.once("end", () => resolve(hash.digest("hex")));
    stream.once("error", reject);
  });
}

function collectAttachmentFiles(
  root: string,
  current = root,
  entries: Array<{ fullPath: string; archivePath: string }> = [],
) {
  if (!existsSync(current)) return entries;
  for (const entry of readdirSync(current, { withFileTypes: true })) {
    const fullPath = path.join(current, entry.name);
    if (entry.isDirectory()) collectAttachmentFiles(root, fullPath, entries);
    else if (entry.isFile()) {
      entries.push({
        fullPath,
        archivePath: `attachments/${path.relative(root, fullPath).replaceAll("\\", "/")}`,
      });
    }
  }
  return entries;
}

type SnapshotCurrency = {
  code: string;
  name: string;
  symbol: string | null;
  minor_unit: number;
  is_base: number;
  is_active: number;
};

export type DatabaseSnapshot = { databaseSha256: string; currencies: SnapshotCurrency[] };

/**
 * Copies a live business database to `targetPath` through the SQLite online
 * backup API and returns the copy's SHA-256 and currency configuration. Runs
 * inside the migration worker (it opens its own read-only connection).
 */
export async function snapshotBusinessDatabase(databasePath: string, targetPath: string): Promise<DatabaseSnapshot> {
  const source = new Database(databasePath, { readonly: true, fileMustExist: true, timeout: 5000 });
  let currencies: SnapshotCurrency[];
  try {
    await source.backup(targetPath);
    // Read from the source, not the copy: opening the copy (a WAL-mode file)
    // would leave -wal/-shm siblings next to it.
    currencies = source
      .prepare(`SELECT code, name, symbol, minor_unit, is_base, is_active FROM currencies ORDER BY code`)
      .all() as SnapshotCurrency[];
  } finally {
    source.close();
  }
  return { databaseSha256: await checksumFile(targetPath), currencies };
}

/**
 * Build a true streaming backup archive (`Web ReadableStream<Uint8Array>`) using
 * `yazl` so `business.sqlite` and attachment files stream straight from disk
 * rather than buffering duplicate copies in Node heap memory.
 */
export async function createBusinessBackupStream(
  businessId: string,
  userId: string,
  signal?: AbortSignal,
  options?: { ip?: string | null },
): Promise<{ stream: ReadableStream<Uint8Array>; filename: string }> {
  // A download, so a read-only account (trial ended) can still take its data out.
  assertBackupDownload(businessId, userId);
  const access = getBusinessForUser(businessId, userId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");
  const context = getBusinessDb(businessId, userId);
  // A backup is the whole business leaving the system: recorded before any byte
  // is produced, and no record means no download.
  recordAuditEvent({
    action: "business.backup_downloaded",
    actorUserId: userId,
    businessId,
    targetType: "business",
    targetId: businessId,
    ip: options?.ip,
    metadata: { businessName: access.business.name },
  });
  return streamBusinessCopy(access.business, context.paths, signal);
}

/**
 * The platform admin's backup of any business it holds, including one its
 * owner deleted or archived (neither opens through the normal routes), to hand
 * back to the owner.
 */
export async function createBusinessBackupStreamForPlatformAdmin(
  businessId: string,
  superAdminUserId: string,
  signal?: AbortSignal,
  options?: { ip?: string | null },
): Promise<{ stream: ReadableStream<Uint8Array>; filename: string }> {
  const admin = getSystemDb().select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!admin?.isSuperAdmin || admin.status !== "active") throw new Error("PERMISSION_DENIED: Only the platform admin can do this.");
  const business = getSystemDb().select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!business) throw new Error("Business not found.");
  const context = openBusinessDatabase(business.directoryKey);
  recordAuditEvent({
    action: "business.backup_downloaded",
    actorUserId: superAdminUserId,
    actorKind: "platform_admin",
    businessId,
    targetType: "business",
    targetId: businessId,
    ip: options?.ip,
    metadata: { businessName: business.name, ...(business.status === "trash" ? { deleted: true } : {}), ...(business.archived ? { archived: true } : {}) },
  });
  return streamBusinessCopy(business, context.paths, signal);
}

export async function streamBusinessCopy(
  business: { name: string; country: string; currency: string; financialYearStartMonth: number },
  paths: { directory: string; database: string; attachments: string },
  signal?: AbortSignal,
  /** When the copy was made; it is in the file's name. */
  madeAt: string | Date = new Date(),
): Promise<{ stream: ReadableStream<Uint8Array>; filename: string }> {
  const temporaryDatabase = path.join(paths.directory, `.backup-${randomUUID()}.sqlite`);

  try {
    // The page copy and SHA-256 of a multi-megabyte database run on a worker
    // thread (its own read-only connection; WAL gives it a consistent
    // snapshot) so the main event loop keeps serving requests.
    const snapshot = await runInWorker<DatabaseSnapshot>(
      "migration.worker",
      "backup.snapshot",
      { databasePath: paths.database, targetPath: temporaryDatabase },
      { signal, timeoutMs: 10 * 60_000 },
    );
    const { databaseSha256, currencies: currencyConfiguration } = snapshot;
    const attachmentFiles = collectAttachmentFiles(paths.attachments);

    const manifest = {
      formatVersion: 2 as const,
      applicationVersion: "0.1.0",
      originalBusinessName: business.name,
      exportedAt: new Date().toISOString(),
      databaseSha256,
      country: business.country,
      baseCurrencyCode: business.currency,
      financialYearStartMonth: business.financialYearStartMonth,
      currencyConfiguration: currencyConfiguration.map((currency) => ({
        code: currency.code,
        name: currency.name,
        symbol: currency.symbol,
        minorUnit: currency.minor_unit,
        isBase: Boolean(currency.is_base),
        isActive: Boolean(currency.is_active),
      })),
    };
    const manifestBuffer = Buffer.from(JSON.stringify(manifest, null, 2), "utf8");
    const filename = `${business.name.toLowerCase().replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "") || "business"}-${getBusinessDateIso(madeAt)}.erpbackup`;

    const cleanup = () => {
      rmSync(temporaryDatabase, { force: true });
    };

    const stream = createStreamingZipStream({
      signal,
      onCleanup: cleanup,
      populate: (zip) => {
        zip.addBuffer(manifestBuffer, "manifest.json", { compress: true, compressionLevel: 6 });
        zip.addFile(temporaryDatabase, "business.sqlite", { compress: true, compressionLevel: 6 });
        zip.addEmptyDirectory("attachments");
        for (const attachment of attachmentFiles) {
          zip.addFile(attachment.fullPath, attachment.archivePath, { compress: true, compressionLevel: 6 });
        }
      },
    });

    return { stream, filename };
  } catch (err) {
    rmSync(temporaryDatabase, { force: true });
    throw err;
  }
}

export async function exportBusinessBackup(businessId: string, userId: string) {
  const { stream } = await createBusinessBackupStream(businessId, userId);
  return collectStreamToBuffer(stream);
}

/**
 * Reads only the manifest of a native .erpbackup archive (with the same
 * decompression limits as a restore) for the import preview.
 */
export async function inspectBusinessBackupArchive(buffer: ArrayBuffer | Buffer): Promise<unknown> {
  const zip = await JSZip.loadAsync(buffer);
  assertZipWithinDeclaredLimits(zip);
  const manifestFile = zip.file("manifest.json");
  if (!manifestFile) throw new Error("Missing manifest.json in backup.");
  const manifestBuffer = await readZipEntryLimited(manifestFile, BACKUP_ZIP_LIMITS.maxManifestBytes);
  return JSON.parse(manifestBuffer.toString("utf8"));
}

export async function importBusinessBackup(buffer: ArrayBuffer | Buffer, userId: string) {
  assertActiveUser(userId);
  // Fail fast; the authoritative check runs again in the insert transaction.
  assertBusinessQuota(userId);
  // The same limit as what a backup may hold, so every backup that can be downloaded can be restored.
  if (buffer.byteLength > BACKUP_ZIP_LIMITS.maxTotalBytes) throw new Error("This backup is larger than 1 GB and can't be imported here.");

  // Parse only the central directory; entries are inflated below through
  // size-limited, CRC-checked streams so a decompression bomb cannot exhaust
  // memory, disk, or CPU.
  const zip = await JSZip.loadAsync(buffer);
  assertZipWithinDeclaredLimits(zip);
  const budget = createZipBudget();
  const manifestFile = zip.file("manifest.json");
  const databaseFile = zip.file("business.sqlite");
  if (!manifestFile || !databaseFile) throw new Error("Backup must contain manifest.json and business.sqlite");
  const manifestBuffer = await readZipEntryLimited(manifestFile, BACKUP_ZIP_LIMITS.maxManifestBytes);
  budget.consume(manifestBuffer.length);
  const manifest = manifestSchema.parse(JSON.parse(manifestBuffer.toString("utf8")));
  const database = await readZipEntryLimited(databaseFile, BACKUP_ZIP_LIMITS.maxDatabaseBytes);
  budget.consume(database.length);
  if (checksum(database) !== manifest.databaseSha256) throw new Error("Backup database checksum does not match its manifest");

  // Validate SQLite file header: SQLite format 3\0 (first 16 bytes)
  const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");
  if (database.length < 16 || Buffer.compare(database.subarray(0, 16), SQLITE_HEADER) !== 0) {
    throw new Error("Invalid database format: missing SQLite header.");
  }

  // Open uploaded file in read-only mode first and run PRAGMA integrity_check and schema validation
  const tempDir = makeScratchDirectory("erp-backup-validate-");
  const tempDbPath = path.join(tempDir, "validate.sqlite");
  try {
    writeFileSync(tempDbPath, database);
    const tempSqlite = new Database(tempDbPath, { readonly: true, fileMustExist: true });
    try {
      const integrity = tempSqlite.pragma("integrity_check", { simple: true });
      if (integrity !== "ok") {
        throw new Error(`Database integrity check failed: ${integrity}`);
      }
      const issues = validateSqliteSchema(tempSqlite, {
        tables: {
          customers: ["id", "name"],
          accounts: ["id", "name", "type", "subtype"],
          business_accounting_settings: ["id"],
        },
      });
      if (issues.length > 0) {
        throw new Error(`Invalid business backup schema: ${issues.join("; ")}`);
      }
      // Backups from before migration history existed predate the v65 baseline.
      if (!sqliteTableExists(tempSqlite, "schema_migrations")) {
        throw new Error("This backup is from an old release and can no longer be restored. Use a backup made by a newer release.");
      }
    } finally {
      tempSqlite.close();
    }
  } finally {
    rmSync(tempDir, { recursive: true, force: true });
  }

  const id = randomUUID();
  const directoryKey = randomUUID();
  const paths = getBusinessPaths(directoryKey);
  const now = new Date().toISOString();
  mkdirSync(paths.attachments, { recursive: true });
  writeFileSync(paths.database, database);

  try {
    const context = openBusinessDatabase(directoryKey, { create: true });
    enforceReferenceSchemaObjects(context.sqlite);
    // After migrating to this release, every table, column and index must be
    // exactly the application's: nothing extra rides in with an upload.
    const drift = findBusinessTableDrift(context.sqlite);
    if (drift.length > 0) {
      throw new Error(`This backup's database does not match the application schema (${drift.slice(0, 5).join("; ")}${drift.length > 5 ? `; and ${drift.length - 5} more` : ""}).`);
    }
    context.sqlite.prepare("SELECT 1 FROM customers LIMIT 1").all();
    if (manifest.formatVersion === 2) {
      const restoredBase = context.sqlite.prepare(`
        SELECT base_currency_code FROM business_currency_settings WHERE id = 'default'
      `).get() as { base_currency_code: string } | undefined;
      if (restoredBase?.base_currency_code !== manifest.baseCurrencyCode) {
        throw new Error("Backup base-currency metadata does not match its business database.");
      }
    }
    // The restored copy is a new business: re-key its history so the activity
    // log (which filters by business id) shows what happened before the backup.
    context.sqlite.prepare("UPDATE activity_logs SET business_id = ?").run(id);
    context.sqlite.prepare("UPDATE activity_log_settings SET business_id = ?").run(id);
    const einvoicing = sanitizeRestoredEInvoicing(context.sqlite, id, new Set(listBusinessesForUser(userId, true, { isolateForSuperAdmin: true }).map((entry) => entry.business.id)));
    // A stored mail password never moves to another business: it was sealed for
    // the original one (or, if older, could be another tenant's). Email is
    // switched off until the password is entered again.
    const smtpPasswordRemoved = context.sqlite
      .prepare("UPDATE email_settings SET smtp_pass = NULL, is_active = 0 WHERE smtp_pass IS NOT NULL AND smtp_pass <> ''")
      .run().changes > 0;
    for (const [name, entry] of Object.entries(zip.files)) {
      if (entry.dir) continue;
      if (name === "manifest.json" || name === "business.sqlite") continue;
      if (!name.startsWith("attachments/")) {
        throw new Error(`Backup contains an invalid attachment path: ${name}`);
      }
      const relative = name.slice("attachments/".length).replaceAll("\\", "/");
      const normalizedRelative = path.posix.normalize(relative);
      if (
        !normalizedRelative ||
        normalizedRelative.startsWith("../") ||
        normalizedRelative === ".." ||
        relative.split("/").includes("..") ||
        path.isAbsolute(relative) ||
        relative.includes("\0")
      ) {
        throw new Error("Backup contains an invalid attachment path");
      }
      const resolvedAttachments = path.resolve(paths.attachments);
      const destination = path.resolve(resolvedAttachments, normalizedRelative);
      if (!destination.startsWith(`${resolvedAttachments}${path.sep}`)) {
        throw new Error("Backup attachment escaped its directory");
      }
      mkdirSync(path.dirname(destination), { recursive: true });
      const attachment = await readZipEntryLimited(
        entry,
        Math.min(BACKUP_ZIP_LIMITS.maxAttachmentBytes, Math.max(0, budget.remaining())),
      );
      budget.consume(attachment.length);
      writeFileSync(destination, attachment);
    }
    insertBusinessWithQuota(
      {
        id,
        name: `${manifest.originalBusinessName} (Imported)`,
        country: manifest.formatVersion === 2 ? manifest.country : "United Arab Emirates",
        currency: manifest.formatVersion === 2 ? manifest.baseCurrencyCode : "AED",
        financialYearStartMonth: manifest.formatVersion === 2 ? manifest.financialYearStartMonth : 1,
        directoryKey,
        createdAt: now,
      },
      userId,
      { action: "business.backup_imported", metadata: { originalBusinessName: manifest.originalBusinessName, exportedAt: manifest.exportedAt } },
    );
    if (smtpPasswordRemoved) {
      recordActivity(id, {
        userId,
        action: "settings_changed",
        entityType: "email_settings",
        entityId: "default",
        summary: "Restored from a backup: the saved email password was removed and email switched off. Enter the password again in Settings → Email.",
        sqlite: context.sqlite,
      });
    }
    recordActivity(id, {
      userId,
      action: "settings_changed",
      entityType: "einvoicing",
      entityId: "default",
      summary: `Restored from a backup: e-invoicing disabled and provider credentials removed${einvoicing.heldDocuments ? `; ${einvoicing.heldDocuments} unsent e-invoice(s) held` : ""}${einvoicing.sameTrnBusinesses.length ? `. Warning: the same TRN is used by ${einvoicing.sameTrnBusinesses.join(", ")}` : ""}.`,
      details: einvoicing,
      sqlite: context.sqlite,
    });
    return id;
  } catch (error) {
    closeBusinessConnection(directoryKey);
    getSystemDb().delete(businesses).where(eq(businesses.id, id)).run();
    rmSync(paths.directory, { recursive: true, force: true });
    throw error;
  }
}
