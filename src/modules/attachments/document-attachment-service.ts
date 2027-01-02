import type { PermissionScope } from "@/core/permissions/module-access";
import { scopeOfOtherMoney } from "@/modules/banking/other-money-rights";
import "server-only";

import { randomUUID } from "node:crypto";
import path from "node:path";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { ATTACHABLE_EXTENSIONS, cleanFileName, copyStoredFile, fileTypeOf, looksLikePdf, opensInBrowser, readStoredFile, removeStoredFile, writeStoredFile } from "@/core/files/stored-files";
import { logger } from "@/core/logger";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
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

/**
 * The document's number for messages and the activity log, and the id its
 * files are kept under: the document's own, or for a revised quote or order
 * its family's first revision (every revision shares the files). Null when
 * there is no such document of that type.
 */
function findDocument(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string) {
  const target = attachmentDocument(documentType);
  const owner = target.rootColumn ? `COALESCE(${target.rootColumn}, id)` : "id";
  const row = sqlite
    .prepare(`SELECT ${target.numberColumn} AS number, ${owner} AS ownerId FROM ${target.table} WHERE id = ?`)
    .get(documentId) as { number: string | null; ownerId: string } | undefined;
  return row ? { number: row.number ?? "", ownerId: row.ownerId } : null;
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

function fileRows(sqlite: Database.Database, documentType: AttachmentDocumentType, ownerId: string) {
  return sqlite
    .prepare(`SELECT ${FILE_COLUMNS} FROM document_attachments WHERE document_type = ? AND document_id = ? ORDER BY created_at`)
    .all(documentType, ownerId) as Omit<DocumentAttachment, "kind">[];
}

/** Every file of the document, whatever the feature says (the per-document limit counts them all). */
function allAttachments(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string, ownerId: string): DocumentAttachment[] {
  return [
    ...billRows(sqlite, documentType, documentId).map((row) => ({ ...row, kind: "bill" as const })),
    ...fileRows(sqlite, documentType, ownerId).map((row) => ({ ...row, kind: "file" as const })),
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
  assertMutationPermission(businessId, userId, attachmentScope(businessId, userId, documentType, documentId), "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const document = findDocument(sqlite, documentType, documentId);
  if (!document) return [];
  const all = allAttachments(sqlite, documentType, documentId, document.ownerId);
  return documentAttachmentsEnabled(businessId, userId, documentType) ? all : all.filter((attachment) => attachment.kind === "bill");
}

/**
 * Attaches a file to a document (any status); a quote's or order's file is
 * shared by all its revisions. Needs edit on its module and the Attachments feature.
 */
export async function uploadDocumentAttachment(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string, file: File) {
  const target = attachmentDocument(documentType);
  assertSavePermission(businessId, userId, attachmentScope(businessId, userId, documentType, documentId), documentId);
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
    if (allAttachments(context.sqlite, documentType, documentId, document.ownerId).length >= ATTACHMENT_LIMITS.perDocument) {
      throw new Error(`${article} ${target.label} can have up to ${ATTACHMENT_LIMITS.perDocument} attachments. Remove one first.`);
    }
  };
  assertRoom();
  const data = Buffer.from(await file.arrayBuffer());
  if (type.mime === "application/pdf" && !looksLikePdf(data)) throw new Error("This file isn't a valid PDF.");

  const id = randomUUID();
  const storagePath = path.posix.join("documents", target.folder, document.ownerId, id);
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
      `).run(id, documentType, document.ownerId, name, storagePath, type.mime, data.length, userId, new Date().toISOString());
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
 * this document's or its revisions' (another document's id never reaches its file) or when the
 * Attachments feature is off (a purchase invoice's uploaded bill stays
 * readable). Needs view on the document's module.
 */
export function readDocumentAttachment(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string, attachmentId: string) {
  assertMutationPermission(businessId, userId, attachmentScope(businessId, userId, documentType, documentId), "view");
  const context = getBusinessDb(businessId, userId);
  const document = findDocument(context.sqlite, documentType, documentId);
  if (!document) return null;
  const file = documentAttachmentsEnabled(businessId, userId, documentType)
    ? context.sqlite
      .prepare("SELECT original_name AS name, storage_path AS storagePath, mime_type AS mimeType FROM document_attachments WHERE id = ? AND document_type = ? AND document_id = ?")
      .get(attachmentId, documentType, document.ownerId) as StoredRow | undefined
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

/** One of the document's files (or, for a purchase invoice, its uploaded bill), or a "not found" error. */
function requireAttachment(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string, ownerId: string, attachmentId: string) {
  const file = sqlite
    .prepare("SELECT original_name AS name, storage_path AS storagePath FROM document_attachments WHERE id = ? AND document_type = ? AND document_id = ?")
    .get(attachmentId, documentType, ownerId) as Omit<StoredRow, "mimeType"> | undefined;
  if (file) return { ...file, kind: "file" as const };
  const bill = documentType !== "purchase_invoice" ? undefined : sqlite
    .prepare("SELECT original_name AS name, storage_path AS storagePath FROM bill_scans WHERE id = ? AND purchase_invoice_id = ?")
    .get(attachmentId, documentId) as Omit<StoredRow, "mimeType"> | undefined;
  if (bill) return { ...bill, kind: "bill" as const };
  throw new Error("Attachment not found.");
}

/**
 * Removes a file from a document (and so from all its revisions) and deletes
 * it. Needs edit on its module and the Attachments feature; a purchase
 * invoice's uploaded bill belongs to bill scanning and can be removed either way.
 */
export function removeDocumentAttachment(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string, attachmentId: string) {
  const target = attachmentDocument(documentType);
  assertSavePermission(businessId, userId, attachmentScope(businessId, userId, documentType, documentId), documentId);
  const context = getBusinessDb(businessId, userId);
  const document = requireDocument(context.sqlite, documentType, documentId);
  const row = requireAttachment(context.sqlite, documentType, documentId, document.ownerId, attachmentId);
  if (row.kind === "file") assertAttachmentsFeature(businessId, userId, target.feature);
  context.sqlite.prepare(row.kind === "file" ? "DELETE FROM document_attachments WHERE id = ?" : "DELETE FROM bill_scans WHERE id = ?").run(attachmentId);
  removeStoredFile(context.paths.attachments, row.storagePath);
  recordActivity(businessId, {
    userId, action: "updated", entityType: documentType, entityId: documentId, entityNumber: document.number || null,
    summary: `Removed ${row.name} from ${target.label} ${document.number}`.trimEnd(), details: { attachmentId }, sqlite: context.sqlite,
  });
}

/**
 * The name a file is shown and downloaded with, after a rename: the typed
 * name, keeping the file's own extension (added when left out). Refuses an
 * empty name or one longer than {@link ATTACHMENT_LIMITS.nameLength}.
 */
export function attachmentDisplayName(typed: string, currentName: string) {
  const name = cleanFileName(typed ?? "");
  if (!name) throw new Error("Enter a name.");
  if (name.length > ATTACHMENT_LIMITS.nameLength) throw new Error(`Names can be up to ${ATTACHMENT_LIMITS.nameLength} characters.`);
  const dot = currentName.lastIndexOf(".");
  const extension = dot > 0 ? currentName.slice(dot) : "";
  return extension && !name.toLowerCase().endsWith(extension.toLowerCase()) ? `${name}${extension}` : name;
}

/**
 * Renames a file of a document (the name only; the stored file stays as it
 * is). Needs what removing it needs: edit on the module, and the Attachments
 * feature unless it is a purchase invoice's uploaded bill.
 */
export function renameDocumentAttachment(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string, attachmentId: string, newName: string) {
  const target = attachmentDocument(documentType);
  assertSavePermission(businessId, userId, attachmentScope(businessId, userId, documentType, documentId), documentId);
  const context = getBusinessDb(businessId, userId);
  const document = requireDocument(context.sqlite, documentType, documentId);
  const row = requireAttachment(context.sqlite, documentType, documentId, document.ownerId, attachmentId);
  if (row.kind === "file") assertAttachmentsFeature(businessId, userId, target.feature);
  const name = attachmentDisplayName(newName, row.name);
  if (name === row.name) return name;
  context.sqlite.prepare(row.kind === "file" ? "UPDATE document_attachments SET original_name = ? WHERE id = ?" : "UPDATE bill_scans SET original_name = ? WHERE id = ?").run(name, attachmentId);
  recordActivity(businessId, {
    userId, action: "updated", entityType: documentType, entityId: documentId, entityNumber: document.number || null,
    summary: `Renamed ${row.name} to ${name} on ${target.label} ${document.number}`.trimEnd(), details: { attachmentId, previousName: row.name, name }, sqlite: context.sqlite,
  });
  return name;
}

/**
 * Inside a hard delete's transaction, before the document's row is deleted:
 * the document's attachments (and, for a purchase invoice, its uploaded bill)
 * go with it. A quote's or order's files stay while another revision of it is
 * left; they go with the last one. Returns the files to remove with
 * {@link removeStoredFiles} once the transaction has committed, so a
 * rolled-back delete keeps them.
 */
export function detachDocumentAttachmentsInTransaction(sqlite: Database.Database, documentType: AttachmentDocumentType, documentId: string): string[] {
  const target = attachmentDocument(documentType);
  const ownerId = findDocument(sqlite, documentType, documentId)?.ownerId ?? documentId;
  const otherRevision = target.rootColumn
    ? sqlite.prepare(`SELECT 1 FROM ${target.table} WHERE (${target.rootColumn} = ? OR id = ?) AND id <> ? LIMIT 1`).get(ownerId, ownerId, documentId)
    : undefined;
  const rows = otherRevision ? [] : sqlite
    .prepare("SELECT storage_path AS storagePath FROM document_attachments WHERE document_type = ? AND document_id = ?")
    .all(documentType, ownerId) as { storagePath: string }[];
  if (!otherRevision) sqlite.prepare("DELETE FROM document_attachments WHERE document_type = ? AND document_id = ?").run(documentType, ownerId);
  if (documentType === "purchase_invoice") {
    rows.push(...(sqlite.prepare("SELECT storage_path AS storagePath FROM bill_scans WHERE purchase_invoice_id = ?").all(documentId) as { storagePath: string }[]));
    sqlite.prepare("DELETE FROM bill_scans WHERE purchase_invoice_id = ?").run(documentId);
  }
  return rows.map((row) => row.storagePath);
}

/**
 * Inside the transaction that makes a corrected copy of a document: the copy
 * gets its own copies of the files (and of a purchase invoice's uploaded bill),
 * so removing one never touches the other. `copied` collects the new files:
 * remove them with {@link removeStoredFiles} when the transaction fails.
 */
export function copyDocumentAttachmentsInTransaction(sqlite: Database.Database, attachmentsRoot: string, documentType: AttachmentDocumentType, fromId: string, toId: string, copied: string[]) {
  const target = attachmentDocument(documentType);
  const copyFile = (from: string, to: string) => {
    if (!copyStoredFile(attachmentsRoot, from, to)) return false;
    copied.push(to);
    return true;
  };
  const files = sqlite.prepare("SELECT id, storage_path AS storagePath FROM document_attachments WHERE document_type = ? AND document_id = ? ORDER BY created_at").all(documentType, fromId) as { id: string; storagePath: string }[];
  const addFile = sqlite.prepare(`INSERT INTO document_attachments (id, document_type, document_id, original_name, storage_path, mime_type, size_bytes, uploaded_by, created_at)
    SELECT ?, document_type, ?, original_name, ?, mime_type, size_bytes, uploaded_by, created_at FROM document_attachments WHERE id = ?`);
  for (const file of files) {
    const id = randomUUID();
    const storagePath = path.posix.join("documents", target.folder, toId, id);
    if (copyFile(file.storagePath, storagePath)) addFile.run(id, toId, storagePath, file.id);
  }
  if (documentType !== "purchase_invoice") return;
  const bills = sqlite.prepare("SELECT id, storage_path AS storagePath FROM bill_scans WHERE purchase_invoice_id = ? ORDER BY created_at").all(fromId) as { id: string; storagePath: string }[];
  const addBill = sqlite.prepare(`INSERT INTO bill_scans (id, original_name, storage_path, mime_type, size_bytes, status, extracted_json, error, model, purchase_invoice_id, uploaded_by, created_at, updated_at)
    SELECT ?, original_name, ?, mime_type, size_bytes, status, extracted_json, error, model, ?, uploaded_by, created_at, ? FROM bill_scans WHERE id = ?`);
  for (const bill of bills) {
    const id = randomUUID();
    const storagePath = path.posix.join("bill-scans", id);
    if (copyFile(bill.storagePath, storagePath)) addBill.run(id, storagePath, toId, new Date().toISOString(), bill.id);
  }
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

/** Whose right the files of a document take: its module's; on an expense, of who entered it. */
export function attachmentScope(businessId: string, userId: string, documentType: AttachmentDocumentType, documentId: string): PermissionScope {
  return documentType === "bank_transaction" ? scopeOfOtherMoney(businessId, userId, documentId) : attachmentDocument(documentType).module;
}
