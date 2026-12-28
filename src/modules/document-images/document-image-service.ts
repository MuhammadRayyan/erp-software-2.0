import "server-only";

import { randomUUID } from "node:crypto";
import { getBusinessDb, getBusinessDbForSystem } from "@/core/db/business";
import { cleanFileName, readStoredFile, removeStoredFile, writeStoredFile } from "@/core/files/stored-files";
import { assertAccountWritable, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { hasActionPermission } from "@/core/permissions/permissions";
import { IMAGE_LIMITS } from "@/modules/document-sections/section-images";
import { imageBytesSize } from "@/modules/document-templates/layout/image-size";

/**
 * Pictures shown in the sections of documents. The section holds the
 * picture's id, name and size (section-images.ts); the file is on disk under
 * the business's attachments folder, so backups and restore points have it.
 *
 * A stored picture never changes and belongs to no document: a copy, a
 * revision or an order made from a quote names the same file. One that no
 * document names any more is removed after a while.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

/** A tiny file can claim a huge picture, which would take the PDF printer's memory. */
const MAX_SIDE = 3_000;

const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/g;
const filePath = (imageId: string) => `document-images/${imageId}`;

/** Every table whose documents have sections (a test compares this with the schema). */
export const TABLES_WITH_SECTIONS = [
  "sales_quotes", "sales_orders", "sales_invoices", "sales_proformas", "sales_credit_notes", "delivery_notes",
  "purchase_quotes", "purchase_orders", "purchase_invoices", "purchase_proformas", "debit_notes", "goods_receipts",
] as const;

/** Stores a picture for a document that may not be saved yet. */
export async function uploadDocumentImage(businessId: string, userId: string, file: File) {
  assertAccountWritable(businessId, userId);
  // Whoever can make a document, or change one.
  assertMutationPermission(businessId, userId, "documents", hasActionPermission(businessId, userId, "documents", "create") ? "create" : "edit");
  if (file.size > IMAGE_LIMITS.bytes) throw new Error("The image must be 2 MB or smaller.");
  const data = Buffer.from(await file.arrayBuffer());
  const size = imageBytesSize(data);
  if (!size || (size.type !== "image/jpeg" && size.type !== "image/png")) throw new Error("This file isn't a JPG or PNG image.");
  if (size.width > MAX_SIDE || size.height > MAX_SIDE) throw new Error("The image is too large.");

  const { sqlite, paths } = getBusinessDb(businessId, userId);
  removeUnusedDocumentImages(sqlite, paths.attachments);
  const id = randomUUID();
  writeStoredFile(paths.attachments, filePath(id), data);
  try {
    sqlite.prepare("INSERT INTO document_images (id, original_name, mime_type, size_bytes, width, height, uploaded_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)")
      .run(id, cleanFileName(file.name), size.type, data.length, size.width, size.height, userId, new Date().toISOString());
  } catch (error) {
    removeStoredFile(paths.attachments, filePath(id));
    throw error;
  }
  return { id, width: size.width, height: size.height };
}

/** A picture's file for the screen: for anyone who can see a kind of document that can carry it. */
export function readDocumentImage(businessId: string, userId: string, imageId: string) {
  if (!hasActionPermission(businessId, userId, "documents", "view")) return null;
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  const row = sqlite.prepare("SELECT mime_type AS mimeType FROM document_images WHERE id = ?").get(imageId) as { mimeType: string } | undefined;
  const data = row && readStoredFile(paths.attachments, filePath(imageId));
  return data ? { data, mimeType: row.mimeType } : null;
}

const NO_PICTURE = "data:image/gif;base64,R0lGODlhAQABAIAAAAAAAP///yH5BAEAAAAALAAAAAABAAEAAAIBRAA7";

/**
 * A page as it is printed: the printer has no network, so each picture's
 * address gives way to the file. Only this business's own files are read,
 * whatever the page says. A file that is missing leaves its place empty,
 * with the name under it.
 */
export function embedDocumentImages(html: string, businessId: string): string {
  if (!html.includes("/document-images/")) return html;
  const root = getBusinessDbForSystem(businessId).paths.attachments;
  return html.replace(/src="\/api\/businesses\/[0-9a-f-]{36}\/document-images\/([0-9a-f-]{36})"/g, (_whole, imageId: string) => {
    const data = readStoredFile(root, filePath(imageId));
    const type = data && imageBytesSize(data)?.type;
    return `src="${type ? `data:${type};base64,${data.toString("base64")}` : NO_PICTURE}"`;
  });
}

/** A document is saved: the pictures it names are in use, whatever was noted while it was not saved yet. */
export function markDocumentImagesUsed(sqlite: Sqlite, contentSections: string | null) {
  if (!contentSections?.includes('"images":[{')) return;
  const ids = JSON.stringify(Array.from(contentSections.matchAll(UUID), ([id]) => id));
  sqlite.prepare("UPDATE document_images SET unused_since = NULL WHERE unused_since IS NOT NULL AND id IN (SELECT value FROM json_each(?))").run(ids);
}

/** How long a picture no document names is kept: a document may still be open in a tab, or come back from an unsaved draft. */
const KEEP_UNUSED_DAYS = 7;
const CLEAN_EVERY_MS = 60 * 60 * 1000;
const cleanedAt = new Map<string, number>();

/** Notes the pictures no document names since now, and removes those not named for a week. Once an hour at most. */
export function removeUnusedDocumentImages(sqlite: Sqlite, root: string, now = Date.now()) {
  if (now - (cleanedAt.get(root) ?? 0) < CLEAN_EVERY_MS) return;
  cleanedAt.set(root, now);
  const stored = sqlite.prepare("SELECT id, unused_since AS unusedSince FROM document_images").all() as { id: string; unusedSince: string | null }[];
  if (!stored.length) return;
  const named = new Set<string>();
  for (const table of TABLES_WITH_SECTIONS) {
    const sections = sqlite.prepare(`SELECT content_sections FROM ${table} WHERE content_sections LIKE '%"images":[{%'`).pluck().all() as string[];
    for (const json of sections) for (const [id] of json.matchAll(UUID)) named.add(id);
  }
  const mark = sqlite.prepare("UPDATE document_images SET unused_since = ? WHERE id = ?");
  const remove = sqlite.prepare("DELETE FROM document_images WHERE id = ?");
  const cutoff = new Date(now - KEEP_UNUSED_DAYS * 86_400_000).toISOString();
  for (const { id, unusedSince } of stored) {
    if (named.has(id)) {
      if (unusedSince) mark.run(null, id);
    } else if (!unusedSince) mark.run(new Date(now).toISOString(), id);
    else if (unusedSince < cutoff) {
      remove.run(id);
      removeStoredFile(root, filePath(id));
    }
  }
}
