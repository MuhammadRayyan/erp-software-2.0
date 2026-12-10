import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { readUploadedFile } from "@/core/files/uploaded-file";
import { actionErrorMessage } from "@/lib/action-result";
import { UUID_PATTERN } from "@/lib/params";
import { MAX_BILL_BYTES, uploadAndReadBill } from "@/modules/bill-scans/bill-scan-service";

export const runtime = "nodejs";
// Reading a long bill can take a minute.
export const maxDuration = 300;

/** Upload bill: stores the file, reads it with AI, and answers with the scan id to open. */
export async function POST(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  if (!UUID_PATTERN.test(businessId)) return NextResponse.json({ error: "Invalid business ID" }, { status: 400 });
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: "purchases", action: "create" });
  if (authError || !session) return authError;
  const upload = await readUploadedFile(request, MAX_BILL_BYTES, "The file must be 10 MB or smaller.");
  if ("response" in upload) return upload.response;
  try {
    const scanId = await uploadAndReadBill(businessId, session.user.id, upload.file);
    return NextResponse.json({ scanId });
  } catch (error) {
    return NextResponse.json({ error: actionErrorMessage(error, "The bill couldn't be read. Try again.") }, { status: 422 });
  }
}
