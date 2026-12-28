import "server-only";

import { copyFileSync, existsSync, mkdirSync, readFileSync, unlinkSync, writeFileSync } from "node:fs";
import path from "node:path";

/**
 * Files a business keeps under its attachments folder (project attachments,
 * uploaded bills, purchase invoice attachments). Every path is resolved
 * inside that folder, so a stored path can never reach outside it.
 */
export function storedFilePath(root: string, storagePath: string) {
  const resolvedRoot = path.resolve(root);
  const fullPath = path.resolve(resolvedRoot, storagePath);
  if (!fullPath.startsWith(`${resolvedRoot}${path.sep}`)) throw new Error("File path is invalid.");
  return fullPath;
}

export function writeStoredFile(root: string, storagePath: string, data: Buffer) {
  const fullPath = storedFilePath(root, storagePath);
  mkdirSync(path.dirname(fullPath), { recursive: true });
  writeFileSync(fullPath, data);
  return fullPath;
}

export function readStoredFile(root: string, storagePath: string): Buffer | null {
  const fullPath = storedFilePath(root, storagePath);
  return existsSync(fullPath) ? readFileSync(fullPath) : null;
}

/** Copies a stored file; false when it is gone from the disk. */
export function copyStoredFile(root: string, fromPath: string, toPath: string): boolean {
  const from = storedFilePath(root, fromPath);
  if (!existsSync(from)) return false;
  const to = storedFilePath(root, toPath);
  mkdirSync(path.dirname(to), { recursive: true });
  copyFileSync(from, to);
  return true;
}

/** Deletes a stored file; a file already gone is not an error. */
export function removeStoredFile(root: string, storagePath: string) {
  const fullPath = storedFilePath(root, storagePath);
  if (existsSync(fullPath)) unlinkSync(fullPath);
}

/** File types the app accepts, by extension. Only PDFs and browser images open in a tab; the rest download. */
const FILE_TYPES: Record<string, { mime: string; inline: boolean; image: boolean }> = {
  pdf: { mime: "application/pdf", inline: true, image: false },
  png: { mime: "image/png", inline: true, image: true },
  jpg: { mime: "image/jpeg", inline: true, image: true },
  jpeg: { mime: "image/jpeg", inline: true, image: true },
  webp: { mime: "image/webp", inline: true, image: true },
  heic: { mime: "image/heic", inline: false, image: true },
  heif: { mime: "image/heif", inline: false, image: true },
  doc: { mime: "application/msword", inline: false, image: false },
  docx: { mime: "application/vnd.openxmlformats-officedocument.wordprocessingml.document", inline: false, image: false },
  xls: { mime: "application/vnd.ms-excel", inline: false, image: false },
  xlsx: { mime: "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet", inline: false, image: false },
  csv: { mime: "text/csv", inline: false, image: false },
  txt: { mime: "text/plain", inline: false, image: false },
  eml: { mime: "message/rfc822", inline: false, image: false },
};

export function fileTypeOf(fileName: string) {
  const extension = fileName.toLowerCase().split(".").pop() ?? "";
  return FILE_TYPES[extension] ?? null;
}

export const ATTACHABLE_EXTENSIONS = Object.keys(FILE_TYPES).map((extension) => `.${extension}`).join(",");

export function opensInBrowser(mimeType: string) {
  return Object.values(FILE_TYPES).some((type) => type.mime === mimeType && type.inline);
}

/** A file named .pdf must start like one. */
export function looksLikePdf(data: Buffer) {
  return data.subarray(0, 5).toString("latin1") === "%PDF-";
}

/** A user's file name made safe to store and show (no path parts or line breaks). */
export function cleanFileName(name: string) {
  return name.trim().replace(/[\r\n\\/]/g, "_").slice(0, 240);
}

/**
 * Content-Disposition for a stored file. The plain `filename` must be ASCII
 * (HTTP headers can't carry Arabic, dashes or emoji); `filename*` keeps the
 * real name for browsers.
 */
export function contentDisposition(name: string, disposition: "inline" | "attachment") {
  const baseName = path.basename(name) || "file";
  const asciiName = baseName.replace(/[^\x20-\x7e]/g, "_").replace(/["\\]/g, "_");
  return `${disposition}; filename="${asciiName}"; filename*=UTF-8''${encodeURIComponent(baseName)}`;
}
