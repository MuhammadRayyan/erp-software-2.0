import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { readUploadedFile } from "@/core/files/uploaded-file";
import { actionErrorMessage } from "@/lib/action-result";
import { UUID_PATTERN } from "@/lib/params";
import { ATTACHMENT_LIMITS, uploadPurchaseInvoiceAttachment } from "@/modules/attachments/document-attachment-service";

export const runtime = "nodejs";

/** Attach a file to a purchase invoice. */
export async function POST(request: Request, { params }: { params: Promise<{ businessId: string; invoiceId: string }> }) {
  const { businessId, invoiceId } = await params;
  if (!UUID_PATTERN.test(businessId) || !UUID_PATTERN.test(invoiceId)) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: "purchases", action: "edit" });
  if (authError || !session) return authError;
  const upload = await readUploadedFile(request, ATTACHMENT_LIMITS.maxBytes, "Files must be 10 MB or smaller.");
  if ("response" in upload) return upload.response;
  try {
    const attachmentId = await uploadPurchaseInvoiceAttachment(businessId, session.user.id, invoiceId, upload.file);
    return NextResponse.json({ attachmentId });
  } catch (error) {
    return NextResponse.json({ error: actionErrorMessage(error, "The file couldn't be attached.") }, { status: 422 });
  }
}
