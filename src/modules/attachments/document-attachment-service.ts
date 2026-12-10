import "server-only";

import { randomUUID } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { ATTACHABLE_EXTENSIONS, cleanFileName, fileTypeOf, looksLikePdf, opensInBrowser, readStoredFile, removeStoredFile, writeStoredFile } from "@/core/files/stored-files";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

/** Per file and per document, so a business's storage grows slowly. */
export const ATTACHMENT_LIMITS = { maxBytes: 10 * 1024 * 1024, perDocument: 10 } as const;
export const ATTACHMENT_ACCEPT = ATTACHABLE_EXTENSIONS;

export type DocumentAttachment = {
  id: string;
  /** "bill" is the uploaded bill the invoice was read from. */
  kind: "file" | "bill";
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
};

export function listPurchaseInvoiceAttachments(businessId: string, userId: string, invoiceId: string): DocumentAttachment[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const bills = sqlite
    .prepare("SELECT id, original_name AS name, mime_type AS mimeType, size_bytes AS sizeBytes, created_at AS createdAt FROM bill_scans WHERE purchase_invoice_id = ? ORDER BY created_at")
    .all(invoiceId) as Omit<DocumentAttachment, "kind">[];
  const files = sqlite
    .prepare("SELECT id, original_name AS name, mime_type AS mimeType, size_bytes AS sizeBytes, created_at AS createdAt FROM document_attachments WHERE document_type = 'purchase_invoice' AND document_id = ? ORDER BY created_at")
    .all(invoiceId) as Omit<DocumentAttachment, "kind">[];
  return [...bills.map((row) => ({ ...row, kind: "bill" as const })), ...files.map((row) => ({ ...row, kind: "file" as const }))];
}

export async function uploadPurchaseInvoiceAttachment(businessId: string, userId: string, invoiceId: string, file: File) {
  assertMutationPermission(businessId, userId, "purchases", "edit");
  const context = getBusinessDb(businessId, userId);
  const invoice = context.sqlite.prepare("SELECT internal_number FROM purchase_invoices WHERE id = ?").get(invoiceId) as { internal_number: string } | undefined;
  if (!invoice) throw new Error("Purchase invoice not found.");
  const name = cleanFileName(file?.name ?? "");
  if (!name || file.size <= 0) throw new Error("Choose a file to upload.");
  if (file.size > ATTACHMENT_LIMITS.maxBytes) throw new Error("Files must be 10 MB or smaller.");
  const type = fileTypeOf(name);
  if (!type) throw new Error("Attach a PDF, a photo, or a Word, Excel, CSV, text or email file.");
  const assertRoom = () => {
    if (listPurchaseInvoiceAttachments(businessId, userId, invoiceId).length >= ATTACHMENT_LIMITS.perDocument) {
      throw new Error(`A purchase invoice can have up to ${ATTACHMENT_LIMITS.perDocument} attachments. Remove one first.`);
    }
  };
  assertRoom();
  const data = Buffer.from(await file.arrayBuffer());
  if (type.mime === "application/pdf" && !looksLikePdf(data)) throw new Error("This file isn't a valid PDF.");

  const id = randomUUID();
  const storagePath = path.posix.join("documents", "purchase-invoices", invoiceId, id);
  writeStoredFile(context.paths.attachments, storagePath, data);
  try {
    // Checked again with the write lock held, so two uploads at once can't pass the limit.
    context.sqlite.transaction(() => {
      assertRoom();
      context.sqlite.prepare(`
        INSERT INTO document_attachments (id, document_type, document_id, original_name, storage_path, mime_type, size_bytes, uploaded_by, created_at)
        VALUES (?, 'purchase_invoice', ?, ?, ?, ?, ?, ?, ?)
      `).run(id, invoiceId, name, storagePath, type.mime, data.length, userId, new Date().toISOString());
    }).immediate();
  } catch (error) {
    removeStoredFile(context.paths.attachments, storagePath);
    throw error;
  }
  recordActivity(businessId, {
    userId, action: "updated", entityType: "purchase_invoice", entityId: invoiceId, entityNumber: invoice.internal_number,
    summary: `Attached ${name} to purchase invoice ${invoice.internal_number}`, sqlite: context.sqlite,
  });
  return id;
}

/** An attachment or uploaded bill of the purchase invoice, for viewing or download. */
export function readPurchaseInvoiceAttachment(businessId: string, userId: string, invoiceId: string, attachmentId: string) {
  const context = getBusinessDb(businessId, userId);
  const row = (context.sqlite.prepare("SELECT original_name AS name, storage_path AS storagePath, mime_type AS mimeType FROM document_attachments WHERE id = ? AND document_type = 'purchase_invoice' AND document_id = ?").get(attachmentId, invoiceId)
    ?? context.sqlite.prepare("SELECT original_name AS name, storage_path AS storagePath, mime_type AS mimeType FROM bill_scans WHERE id = ? AND purchase_invoice_id = ?").get(attachmentId, invoiceId)) as
    | { name: string; storagePath: string; mimeType: string }
    | undefined;
  if (!row) return null;
  const data = readStoredFile(context.paths.attachments, row.storagePath);
  return data ? { name: row.name, mimeType: row.mimeType, inline: opensInBrowser(row.mimeType), data } : null;
}

export function removePurchaseInvoiceAttachment(businessId: string, userId: string, invoiceId: string, attachmentId: string) {
  assertMutationPermission(businessId, userId, "purchases", "edit");
  const context = getBusinessDb(businessId, userId);
  const invoice = context.sqlite.prepare("SELECT internal_number FROM purchase_invoices WHERE id = ?").get(invoiceId) as { internal_number: string } | undefined;
  if (!invoice) throw new Error("Purchase invoice not found.");
  const file = context.sqlite.prepare("SELECT original_name AS name, storage_path AS storagePath FROM document_attachments WHERE id = ? AND document_type = 'purchase_invoice' AND document_id = ?").get(attachmentId, invoiceId) as
    | { name: string; storagePath: string }
    | undefined;
  const bill = file ? undefined : context.sqlite.prepare("SELECT original_name AS name, storage_path AS storagePath FROM bill_scans WHERE id = ? AND purchase_invoice_id = ?").get(attachmentId, invoiceId) as
    | { name: string; storagePath: string }
    | undefined;
  const row = file ?? bill;
  if (!row) throw new Error("Attachment not found.");
  context.sqlite.prepare(file ? "DELETE FROM document_attachments WHERE id = ?" : "DELETE FROM bill_scans WHERE id = ?").run(attachmentId);
  removeStoredFile(context.paths.attachments, row.storagePath);
  recordActivity(businessId, {
    userId, action: "updated", entityType: "purchase_invoice", entityId: invoiceId, entityNumber: invoice.internal_number,
    summary: `Removed ${row.name} from purchase invoice ${invoice.internal_number}`, sqlite: context.sqlite,
  });
}

/**
 * Inside a deleted draft's transaction: its attachments and uploaded bill go
 * with it. Returns the files to remove once the transaction has committed.
 */
export function detachPurchaseInvoiceFilesInTransaction(sqlite: Database.Database, invoiceId: string): string[] {
  const rows = [
    ...(sqlite.prepare("SELECT storage_path AS storagePath FROM document_attachments WHERE document_type = 'purchase_invoice' AND document_id = ?").all(invoiceId) as { storagePath: string }[]),
    ...(sqlite.prepare("SELECT storage_path AS storagePath FROM bill_scans WHERE purchase_invoice_id = ?").all(invoiceId) as { storagePath: string }[]),
  ];
  sqlite.prepare("DELETE FROM document_attachments WHERE document_type = 'purchase_invoice' AND document_id = ?").run(invoiceId);
  sqlite.prepare("DELETE FROM bill_scans WHERE purchase_invoice_id = ?").run(invoiceId);
  return rows.map((row) => row.storagePath);
}

/** After a guarded command's transaction: deletes the files it detached (attachments root of that business). */
export function removeStoredFiles(attachmentsRoot: string, storagePaths: string[]) {
  for (const storagePath of storagePaths) {
    try {
      removeStoredFile(attachmentsRoot, storagePath);
    } catch (error) {
      console.error("[attachments] could not remove", storagePath, error);
    }
  }
}
