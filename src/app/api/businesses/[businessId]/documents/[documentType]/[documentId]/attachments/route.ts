import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { readUploadedFile } from "@/core/files/uploaded-file";
import { actionErrorMessage } from "@/lib/action-result";
import { UUID_PATTERN } from "@/lib/params";
import { attachmentDocument, attachmentDocumentTypeFromUrl } from "@/modules/attachments/attachment-documents";
import { ATTACHMENT_LIMITS, uploadDocumentAttachment } from "@/modules/attachments/document-attachment-service";

export const runtime = "nodejs";

/** Attach a file to a document (`documentType` as in the URL, e.g. "sales-quote"). */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string; documentType: string; documentId: string }> },
) {
  const { businessId, documentType: urlType, documentId } = await params;
  if (!UUID_PATTERN.test(businessId) || !UUID_PATTERN.test(documentId)) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  const documentType = attachmentDocumentTypeFromUrl(urlType);
  if (!documentType) return NextResponse.json({ error: "Unsupported document type" }, { status: 404 });
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: attachmentDocument(documentType).module, action: "edit" });
  if (authError || !session) return authError;
  const upload = await readUploadedFile(request, ATTACHMENT_LIMITS.maxBytes, "Files must be 10 MB or smaller.");
  if ("response" in upload) return upload.response;
  try {
    const attachmentId = await uploadDocumentAttachment(businessId, session.user.id, documentType, documentId, upload.file);
    return NextResponse.json({ attachmentId });
  } catch (error) {
    return NextResponse.json({ error: actionErrorMessage(error, "The file couldn't be attached.") }, { status: 422 });
  }
}
