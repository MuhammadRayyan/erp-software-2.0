import "server-only";

import { randomUUID } from "node:crypto";
import { mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import path from "node:path";
import { SCRATCH_DIRECTORY, cleanStaleScratch } from "@/core/db/paths";

/**
 * Keeps a backup uploaded for inspection on disk so the import that follows
 * reuses it instead of uploading the same file again. A large Manager.io
 * backup can take many minutes to upload, so sending it twice doubled the wait.
 *
 * Each upload lives in its own scratch directory, bound to the user who sent
 * it. Directories are removed after the import; uploads never imported are
 * removed after an hour, when the next upload is staged or at startup.
 */

const UPLOAD_PREFIX = "staged-upload-";
const UPLOAD_ID_PATTERN = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/;

type StagedUploadMeta = { userId: string };

function uploadDirectory(uploadId: string) {
  return path.join(SCRATCH_DIRECTORY, `${UPLOAD_PREFIX}${uploadId}`);
}

/** Writes the upload to scratch and returns its id. */
export function stageBackupUpload(userId: string, bytes: Uint8Array) {
  cleanStaleScratch();
  const uploadId = randomUUID();
  const directory = uploadDirectory(uploadId);
  mkdirSync(directory, { recursive: true, mode: 0o700 });
  writeFileSync(path.join(directory, "backup.bin"), bytes, { mode: 0o600 });
  writeFileSync(path.join(directory, "meta.json"), JSON.stringify({ userId } satisfies StagedUploadMeta), { mode: 0o600 });
  return uploadId;
}

/** Reads a staged upload sent by this user, or returns null when it is missing, expired or someone else's. */
export function readStagedBackupUpload(userId: string, uploadId: string): Buffer | null {
  if (!UPLOAD_ID_PATTERN.test(uploadId)) return null;
  const directory = uploadDirectory(uploadId);
  try {
    const meta = JSON.parse(readFileSync(path.join(directory, "meta.json"), "utf8")) as StagedUploadMeta;
    if (meta.userId !== userId) return null;
    return readFileSync(path.join(directory, "backup.bin"));
  } catch {
    return null;
  }
}

export function removeStagedBackupUpload(uploadId: string) {
  if (!UPLOAD_ID_PATTERN.test(uploadId)) return;
  rmSync(uploadDirectory(uploadId), { recursive: true, force: true });
}
