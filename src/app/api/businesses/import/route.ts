import { NextResponse } from "next/server";
import { actionErrorMessage } from "@/lib/action-result";
import { requireApiAuth } from "@/core/auth/api-auth";
import { assertBusinessQuota } from "@/core/businesses/business-service";
import { importBusinessBackupInWorker, importManagerBackupInWorker } from "@/core/workers/jobs";
import { isWorkerBusyError } from "@/core/workers/run-in-worker";
import { readStagedBackupUpload, removeStagedBackupUpload } from "@/core/businesses/staged-backup-upload";

export const runtime = "nodejs";

export async function POST(request: Request) {
  const { session, error: authError } = await requireApiAuth(request);
  if (authError) return authError;
  const user = session.user;

  try {
    assertBusinessQuota(user.id);
  } catch (error) {
    return NextResponse.json(
      { error: actionErrorMessage(error, "Business limit reached.") },
      { status: 403 },
    );
  }

  const formData = await request.formData();
  const file = formData.get("backup");
  const businessNameOverride = formData.get("businessName")?.toString().trim();
  const rawStatus = formData.get("documentStatus")?.toString().trim();
  const documentStatus: "posted" | "draft" = rawStatus === "draft" ? "draft" : "posted";

  // The dialog sends the id of the file it already uploaded for inspection.
  const uploadId = formData.get("uploadId")?.toString().trim() || null;

  let buf: Buffer;
  if (uploadId && !(file instanceof File && file.size > 0)) {
    const staged = readStagedBackupUpload(user.id, uploadId);
    if (!staged) {
      return NextResponse.json({ error: "The uploaded file has expired. Choose the file again." }, { status: 400 });
    }
    buf = staged;
  } else if (file instanceof File && file.size > 0) {
    buf = Buffer.from(await file.arrayBuffer());
  } else {
    return NextResponse.json({ error: "Choose an .erpbackup or .manager file." }, { status: 400 });
  }
  const SQLITE_HEADER = Buffer.from("SQLite format 3\0", "utf8");
  const isManager = buf.length >= 16 && Buffer.compare(buf.subarray(0, 16), SQLITE_HEADER) === 0;

  // Parsing, integrity checks and the bulk SQLite writes run on a worker
  // thread; the upload's memory is moved (not copied) into it. Imports are not
  // tied to request.signal: they commit in one transaction and an abort half
  // way would leave an empty workspace behind.
  try {
    if (isManager) {
      const result = await importManagerBackupInWorker(buf, user.id, {
        overrideBusinessName: businessNameOverride || undefined,
        documentStatus,
      }, { transfer: true });
      if (uploadId) removeStagedBackupUpload(uploadId);
      return NextResponse.json({
        businessId: result.businessId,
        businessName: result.businessName,
        otherCurrency: result.otherCurrency,
        source: "manager.io",
        summary: result.summary,
      });
    }

    const businessId = await importBusinessBackupInWorker(buf, user.id, { transfer: true });
    if (uploadId) removeStagedBackupUpload(uploadId);
    return NextResponse.json({ businessId, source: "uaemanager" });
  } catch (error) {
    if (isWorkerBusyError(error)) {
      return NextResponse.json({ error: error.message }, { status: 503, headers: { "Retry-After": "30" } });
    }
    return NextResponse.json(
      { error: actionErrorMessage(error, "Could not import this backup. Try again.") },
      { status: 400 },
    );
  }
}
