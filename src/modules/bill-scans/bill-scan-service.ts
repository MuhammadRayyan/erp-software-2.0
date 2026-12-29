import "server-only";

import { randomUUID } from "node:crypto";
import path from "node:path";
import { getBusinessDb } from "@/core/db/business";
import { cleanFileName, fileTypeOf, looksLikePdf, readStoredFile, removeStoredFile, storedFilePath, writeStoredFile } from "@/core/files/stored-files";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { assertAccountFeature, hasAccountFeature } from "@/core/permissions/permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { billExtractionSchema, type BillExtraction } from "./bill-extraction";
import { billReaderConfigured } from "./bill-reader-key";
import { readBillWithGemini } from "./gemini-reader";

/** Gemini takes inline files up to 20 MB per request; base64 adds a third. */
export const MAX_BILL_BYTES = 10 * 1024 * 1024;

/**
 * Whether Upload bill is offered: the account has bill scanning (the platform
 * admin can switch it off), the business turned it on and the server has a reader key.
 */
export function getBillReadingSettings(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare("SELECT ai_bill_reading_enabled AS enabled FROM business_accounting_settings WHERE id = 'default'").get() as
    | { enabled: number }
    | undefined;
  const configured = billReaderConfigured();
  const featureOn = hasAccountFeature(businessId, userId, "purchases.bill_scanning");
  return { enabled: Boolean(row?.enabled), configured, available: featureOn && Boolean(row?.enabled) && configured };
}

export function setBillReadingEnabled(businessId: string, userId: string, enabled: boolean) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  // Turning it on needs bill scanning on the account; turning it off is always allowed.
  if (enabled) assertAccountFeature(businessId, userId, "purchases.bill_scanning");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite
    .prepare("UPDATE business_accounting_settings SET ai_bill_reading_enabled = ?, updated_at = ? WHERE id = 'default'")
    .run(enabled ? 1 : 0, new Date().toISOString());
  recordActivity(businessId, {
    userId,
    action: "updated",
    entityType: "settings",
    entityId: "bill-reading",
    summary: enabled ? "Turned on reading bills with AI" : "Turned off reading bills with AI",
    sqlite,
  });
}

/**
 * Stores an uploaded supplier document and reads it. The file is kept only
 * when reading succeeds; it becomes the purchase invoice's source document.
 */
export async function uploadAndReadBill(businessId: string, userId: string, file: File) {
  assertMutationPermission(businessId, userId, "purchases", "create");
  assertAccountFeature(businessId, userId, "purchases.bill_scanning");
  const settings = getBillReadingSettings(businessId, userId);
  if (!settings.configured) throw new Error("Bill reading isn't set up on this server.");
  if (!settings.enabled) throw new Error("Reading bills with AI is turned off in Settings → Document defaults.");
  const name = cleanFileName(file?.name ?? "");
  if (!name || file.size <= 0) throw new Error("Choose a file to upload.");
  if (file.size > MAX_BILL_BYTES) throw new Error("The file must be 10 MB or smaller.");
  // The reader takes PDFs and photos.
  const type = fileTypeOf(name);
  if (!type || (type.mime !== "application/pdf" && !type.image)) throw new Error("Upload a PDF or a photo (JPG, PNG, WEBP or HEIC).");
  const mimeType = type.mime;

  const data = Buffer.from(await file.arrayBuffer());
  if (mimeType === "application/pdf" && !looksLikePdf(data)) throw new Error("This file isn't a valid PDF.");
  const extraction = await readBillWithGemini({ data, mimeType });

  const context = getBusinessDb(businessId, userId);
  removeStaleBillScans(context.sqlite, context.paths.attachments);
  const id = randomUUID();
  const storagePath = path.posix.join("bill-scans", id);
  writeStoredFile(context.paths.attachments, storagePath, data);
  const now = new Date().toISOString();
  const { model, ...result } = extraction;
  try {
    context.sqlite.prepare(`
      INSERT INTO bill_scans (id, original_name, storage_path, mime_type, size_bytes, status, extracted_json, model, uploaded_by, created_at, updated_at)
      VALUES (?, ?, ?, ?, ?, 'read', ?, ?, ?, ?, ?)
    `).run(id, name, storagePath, mimeType, data.length, JSON.stringify(result), model, userId, now, now);
  } catch (error) {
    removeStoredFile(context.paths.attachments, storagePath);
    throw error;
  }
  recordActivity(businessId, {
    userId,
    action: "created",
    entityType: "bill_scan",
    entityId: id,
    summary: `Read uploaded bill ${name.slice(0, 120)}`,
    details: { model, lines: result.lines.length },
    sqlite: context.sqlite,
  });
  return id;
}

/** Uploads read but never saved as a purchase invoice are kept for this long, then deleted. */
const UNUSED_BILL_SCAN_DAYS = 7;

function removeStaleBillScans(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], root: string) {
  const cutoff = new Date(Date.now() - UNUSED_BILL_SCAN_DAYS * 86_400_000).toISOString();
  const stale = sqlite.prepare("SELECT id, storage_path FROM bill_scans WHERE purchase_invoice_id IS NULL AND created_at < ?").all(cutoff) as { id: string; storage_path: string }[];
  for (const row of stale) {
    sqlite.prepare("DELETE FROM bill_scans WHERE id = ?").run(row.id);
    try {
      removeStoredFile(root, row.storage_path);
    } catch (error) {
      console.error("[bill-scans] could not remove", row.storage_path, error);
    }
  }
}

type ScanRow = {
  id: string;
  original_name: string;
  storage_path: string;
  mime_type: string;
  size_bytes: number;
  status: "read" | "used";
  extracted_json: string | null;
  purchase_invoice_id: string | null;
  created_at: string;
};

function toScan(root: string, row: ScanRow) {
  let extraction: BillExtraction | null = null;
  if (row.extracted_json) {
    try {
      const parsed = billExtractionSchema.safeParse(JSON.parse(row.extracted_json));
      if (parsed.success) extraction = parsed.data;
    } catch {
      extraction = null;
    }
  }
  return {
    id: row.id,
    originalName: row.original_name,
    mimeType: row.mime_type,
    sizeBytes: row.size_bytes,
    status: row.status,
    purchaseInvoiceId: row.purchase_invoice_id,
    createdAt: row.created_at,
    extraction,
    storagePath: row.storage_path,
    fullPath: storedFilePath(root, row.storage_path),
  };
}

export function getBillScan(businessId: string, userId: string, scanId: string) {
  const context = getBusinessDb(businessId, userId);
  const row = context.sqlite.prepare("SELECT * FROM bill_scans WHERE id = ?").get(scanId) as ScanRow | undefined;
  return row ? toScan(context.paths.attachments, row) : null;
}

/** The uploaded bill a purchase invoice was read from, if any. */
export function getBillScanForPurchaseInvoice(businessId: string, userId: string, purchaseInvoiceId: string) {
  const context = getBusinessDb(businessId, userId);
  const row = context.sqlite.prepare("SELECT * FROM bill_scans WHERE purchase_invoice_id = ? ORDER BY created_at DESC LIMIT 1").get(purchaseInvoiceId) as ScanRow | undefined;
  return row ? toScan(context.paths.attachments, row) : null;
}

export function readBillScanFile(businessId: string, userId: string, scanId: string) {
  const context = getBusinessDb(businessId, userId);
  const row = context.sqlite.prepare("SELECT * FROM bill_scans WHERE id = ?").get(scanId) as ScanRow | undefined;
  const data = row ? readStoredFile(context.paths.attachments, row.storage_path) : null;
  return row && data ? { ...toScan(context.paths.attachments, row), data } : null;
}

/** Drops an uploaded bill that was not saved as a purchase invoice. */
export function discardBillScan(businessId: string, userId: string, scanId: string) {
  assertMutationPermission(businessId, userId, "purchases", "create");
  const context = getBusinessDb(businessId, userId);
  const row = context.sqlite.prepare("SELECT * FROM bill_scans WHERE id = ?").get(scanId) as ScanRow | undefined;
  if (!row) return;
  if (row.purchase_invoice_id) throw new Error("This bill is already saved as a purchase invoice.");
  context.sqlite.prepare("DELETE FROM bill_scans WHERE id = ?").run(scanId);
  removeStoredFile(context.paths.attachments, row.storage_path);
}
