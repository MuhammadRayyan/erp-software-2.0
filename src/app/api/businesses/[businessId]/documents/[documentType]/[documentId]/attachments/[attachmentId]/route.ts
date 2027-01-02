import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { contentDisposition } from "@/core/files/stored-files";
import { UUID_PATTERN } from "@/lib/params";
import { attachmentDocument, attachmentDocumentTypeFromUrl } from "@/modules/attachments/attachment-documents";
import { readDocumentAttachment } from "@/modules/attachments/document-attachment-service";

export const runtime = "nodejs";

/** A document's attachment: PDFs and images open in the browser, other files download (`?download=1` always downloads). */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string; documentType: string; documentId: string; attachmentId: string }> },
) {
  const { businessId, documentType: urlType, documentId, attachmentId } = await params;
  if (![businessId, documentId, attachmentId].every((id) => UUID_PATTERN.test(id))) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  const documentType = attachmentDocumentTypeFromUrl(urlType);
  if (!documentType) return NextResponse.json({ error: "Unsupported document type" }, { status: 404 });
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: documentType === "bank_transaction" ? "expenses" : attachmentDocument(documentType).module });
  if (authError || !session) return authError;
  const file = readDocumentAttachment(businessId, session.user.id, documentType, documentId, attachmentId);
  if (!file) return NextResponse.json({ error: "File not found" }, { status: 404 });
  const inline = file.inline && new URL(request.url).searchParams.get("download") !== "1";
  return new NextResponse(new Uint8Array(file.data), {
    headers: {
      "Content-Type": file.mimeType,
      "Content-Length": String(file.data.length),
      "Content-Disposition": contentDisposition(file.name, inline ? "inline" : "attachment"),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
