import "server-only";

import { randomUUID } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { ATTACHABLE_EXTENSIONS, cleanFileName, fileTypeOf, looksLikePdf, opensInBrowser, readStoredFile, removeStoredFile, writeStoredFile } from "@/core/files/stored-files";
import { logger } from "@/core/logger";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { hasAccountFeature } from "@/core/permissions/permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { ATTACHMENT_LIMITS, attachmentDocument, type AttachmentDocumentType } from "./attachment-documents";
import { assertAttachmentsFeature } from "./attachment-feature";

export { ATTACHMENT_LIMITS };
export const ATTACHMENT_ACCEPT = ATTACHABLE_EXTENSIONS;

export type DocumentAttachment = {
  id: string;
  /** "bill" is the uploaded bill a purchase invoice was read from (bill scanning); it is listed with the files. */
  kind: "file" | "bill";
  name: string;
  mimeType: string;
  sizeBytes: number;
  createdAt: string;
};

type StoredRow = { name: string; storagePath: string; mimeType: string };

const FILE_COLUMNS = "id, original_name AS name, mime_type AS mimeType, size_bytes AS sizeBytes, created_at AS createdAt";

/** The document's number for messages and the activity log; null when there is no such document of that type. */
function findDocument(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string) {
  const target = attachmentDocument(documentType);
  const row = sqlite.prepare(`SELECT ${target.numberColumn} AS number FROM ${target.table} WHERE id = ?`).get(documentId) as { number: string | null } | undefined;
  return row ? { number: row.number ?? "" } : null;
}

function requireDocument(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string) {
  const document = findDocument(sqlite, documentType, documentId);
  if (!document) throw new Error(`${capitalize(attachmentDocument(documentType).label)} not found.`);
  return document;
}

const capitalize = (value: string) => value.charAt(0).toUpperCase() + value.slice(1);

function billRows(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string) {
  if (documentType !== "purchase_invoice") return [];
  return sqlite.prepare(`SELECT ${FILE_COLUMNS} FROM bill_scans WHERE purchase_invoice_id = ? ORDER BY created_at`).all(documentId) as Omit<DocumentAttachment, "kind">[];
}

function fileRows(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string) {
  return sqlite
    .prepare(`SELECT ${FILE_COLUMNS} FROM document_attachments WHERE document_type = ? AND document_id = ? ORDER BY created_at`)
    .all(documentType, documentId) as Omit<DocumentAttachment, "kind">[];
}

/** Every file of the document, whatever the feature says (the per-document limit counts them all). */
function allAttachments(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string): DocumentAttachment[] {
  return [
    ...billRows(sqlite, documentType, documentId).map((row) => ({ ...row, kind: "bill" as const })),
    ...fileRows(sqlite, documentType, documentId).map((row) => ({ ...row, kind: "file" as const })),
  ];
}

/** Whether the account has the document's Attachments feature. */
export function documentAttachmentsEnabled(businessId: string, userId: string, documentType: AttachmentDocumentType) {
  return hasAccountFeature(businessId, userId, attachmentDocument(documentType).feature);
}

/**
 * The document's files, oldest first (a purchase invoice's uploaded bill
 * before the rest). With the Attachments feature off only the uploaded bill is
 * listed: the other files are kept and come back when it is switched on.
 * Needs view on the document's module; a document of another type is empty.
 */
export function listDocumentAttachments(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string): DocumentAttachment[] {
  assertMutationPermission(businessId, userId, attachmentDocument(documentType).module, "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  if (!findDocument(sqlite, documentType, documentId)) return [];
  const all = allAttachments(sqlite, documentType, documentId);
  return documentAttachmentsEnabled(businessId, userId, documentType) ? all : all.filter((attachment) => attachment.kind === "bill");
}

/** Attaches a file to a document (any status). Needs edit on its module and the Attachments feature. */
export async function uploadDocumentAttachment(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string, file: File) {
  const target = attachmentDocument(documentType);
  assertMutationPermission(businessId, userId, target.module, "edit");
  assertAttachmentsFeature(businessId, userId, target.feature);
  const context = getBusinessDb(businessId, userId);
  const document = requireDocument(context.sqlite, documentType, documentId);
  const name = cleanFileName(file?.name ?? "");
  if (!name || file.size <= 0) throw new Error("Choose a file to upload.");
  if (file.size > ATTACHMENT_LIMITS.maxBytes) throw new Error("Files must be 10 MB or smaller.");
  const type = fileTypeOf(name);
  if (!type) throw new Error("Attach a PDF, a photo, or a Word, Excel, CSV, text or email file.");
  const article = /^[aeiou]/i.test(target.label) ? "An" : "A";
  const assertRoom = () => {
    if (allAttachments(context.sqlite, documentType, documentId).length >= ATTACHMENT_LIMITS.perDocument) {
      throw new Error(`${article} ${target.label} can have up to ${ATTACHMENT_LIMITS.perDocument} attachments. Remove one first.`);
    }
  };
  assertRoom();
  const data = Buffer.from(await file.arrayBuffer());
  if (type.mime === "application/pdf" && !looksLikePdf(data)) throw new Error("This file isn't a valid PDF.");

  const id = randomUUID();
  const storagePath = path.posix.join("documents", target.folder, documentId, id);
  writeStoredFile(context.paths.attachments, storagePath, data);
  try {
    // Checked again with the write lock held, so two uploads at once can't pass the limit
    // (and a document deleted meanwhile takes no new file).
    context.sqlite.transaction(() => {
      requireDocument(context.sqlite, documentType, documentId);
      assertRoom();
      context.sqlite.prepare(`
        INSERT INTO document_attachments (id, document_type, document_id, original_name, storage_path, mime_type, size_bytes, uploaded_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)
      `).run(id, documentType, documentId, name, storagePath, type.mime, data.length, userId, new Date().toISOString());
    }).immediate();
  } catch (error) {
    removeStoredFile(context.paths.attachments, storagePath);
    throw error;
  }
  recordActivity(businessId, {
    userId, action: "updated", entityType: documentType, entityId: documentId, entityNumber: document.number || null,
    summary: `Attached ${name} to ${target.label} ${document.number}`.trimEnd(), details: { attachmentId: id }, sqlite: context.sqlite,
  });
  return id;
}

/**
 * A file of the document, for viewing or download; null when it isn't one of
 * this document's (another document's id never reaches its file) or when the
 * Attachments feature is off (a purchase invoice's uploaded bill stays
 * readable). Needs view on the document's module.
 */
export function readDocumentAttachment(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string, attachmentId: string) {
  assertMutationPermission(businessId, userId, attachmentDocument(documentType).module, "view");
  const context = getBusinessDb(businessId, userId);
  if (!findDocument(context.sqlite, documentType, documentId)) return null;
  const file = documentAttachmentsEnabled(businessId, userId, documentType)
    ? context.sqlite
      .prepare("SELECT original_name AS name, storage_path AS storagePath, mime_type AS mimeType FROM document_attachments WHERE id = ? AND document_type = ? AND document_id = ?")
      .get(attachmentId, documentType, documentId) as StoredRow | undefined
    : undefined;
  const row = file ?? (documentType === "purchase_invoice"
    ? context.sqlite
      .prepare("SELECT original_name AS name, storage_path AS storagePath, mime_type AS mimeType FROM bill_scans WHERE id = ? AND purchase_invoice_id = ?")
      .get(attachmentId, documentId) as StoredRow | undefined
    : undefined);
  if (!row) return null;
  const data = readStoredFile(context.paths.attachments, row.storagePath);
  return data ? { name: row.name, mimeType: row.mimeType, inline: opensInBrowser(row.mimeType), data } : null;
}

/**
 * Removes a file from a document and deletes it. Needs edit on its module and
 * the Attachments feature; a purchase invoice's uploaded bill belongs to bill
 * scanning and can be removed either way.
 */
export function removeDocumentAttachment(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string, attachmentId: string) {
  const target = attachmentDocument(documentType);
  assertMutationPermission(businessId, userId, target.module, "edit");
  const context = getBusinessDb(businessId, userId);
  const document = requireDocument(context.sqlite, documentType, documentId);
  const file = context.sqlite
    .prepare("SELECT original_name AS name, storage_path AS storagePath FROM document_attachments WHERE id = ? AND document_type = ? AND document_id = ?")
    .get(attachmentId, documentType, documentId) as Omit<StoredRow, "mimeType"> | undefined;
  const bill = file || documentType !== "purchase_invoice" ? undefined : context.sqlite
    .prepare("SELECT original_name AS name, storage_path AS storagePath FROM bill_scans WHERE id = ? AND purchase_invoice_id = ?")
    .get(attachmentId, documentId) as Omit<StoredRow, "mimeType"> | undefined;
  const row = file ?? bill;
  if (!row) throw new Error("Attachment not found.");
  if (file) assertAttachmentsFeature(businessId, userId, target.feature);
  context.sqlite.prepare(file ? "DELETE FROM document_attachments WHERE id = ?" : "DELETE FROM bill_scans WHERE id = ?").run(attachmentId);
  removeStoredFile(context.paths.attachments, row.storagePath);
  recordActivity(businessId, {
    userId, action: "updated", entityType: documentType, entityId: documentId, entityNumber: document.number || null,
    summary: `Removed ${row.name} from ${target.label} ${document.number}`.trimEnd(), details: { attachmentId }, sqlite: context.sqlite,
  });
}

/**
 * Inside a hard delete's transaction: the document's attachments (and, for a
 * purchase invoice, its uploaded bill) go with it. Returns the files to remove
 * with {@link removeStoredFiles} once the transaction has committed, so a
 * rolled-back delete keeps them.
 */
export function detachDocumentAttachmentsInTransaction(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string): string[] {
  const rows = sqlite
    .prepare("SELECT storage_path AS storagePath FROM document_attachments WHERE document_type = ? AND document_id = ?")
    .all(documentType, documentId) as { storagePath: string }[];
  sqlite.prepare("DELETE FROM document_attachments WHERE document_type = ? AND document_id = ?").run(documentType, documentId);
  if (documentType === "purchase_invoice") {
    rows.push(...(sqlite.prepare("SELECT storage_path AS storagePath FROM bill_scans WHERE purchase_invoice_id = ?").all(documentId) as { storagePath: string }[]));
    sqlite.prepare("DELETE FROM bill_scans WHERE purchase_invoice_id = ?").run(documentId);
  }
  return rows.map((row) => row.storagePath);
}

/** After a hard delete's transaction: deletes the files it detached (attachments root of that business). */
export function removeStoredFiles(attachmentsRoot: string, storagePaths: string[]) {
  for (const storagePath of storagePaths) {
    try {
      removeStoredFile(attachmentsRoot, storagePath);
    } catch (error) {
      logger.error("A deleted document's attachment could not be removed", { error, metadata: { storagePath } });
    }
  }
}

// Purchase invoices: the names the purchase invoice page, routes and tests use.

export function listPurchaseInvoiceAttachments(businessId: string, userId: string, invoiceId: string): DocumentAttachment[] {
  return listDocumentAttachments(businessId, userId, "purchase_invoice", invoiceId);
}

export function uploadPurchaseInvoiceAttachment(businessId: string, userId: string, invoiceId: string, file: File) {
  assertMutationPermission(businessId, userId, "purchases", "edit");
  return uploadDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, file);
}

export function readPurchaseInvoiceAttachment(businessId: string, userId: string, invoiceId: string, attachmentId: string) {
  return readDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, attachmentId);
}

export function removePurchaseInvoiceAttachment(businessId: string, userId: string, invoiceId: string, attachmentId: string) {
  assertMutationPermission(businessId, userId, "purchases", "edit");
  removeDocumentAttachment(businessId, userId, "purchase_invoice", invoiceId, attachmentId);
}
