import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { contentDisposition } from "@/core/files/stored-files";
import { UUID_PATTERN } from "@/lib/params";
import { readPurchaseInvoiceAttachment } from "@/modules/attachments/document-attachment-service";

export const runtime = "nodejs";

/** A purchase invoice's attachment: PDFs and images open in the browser, other files download. */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string; invoiceId: string; attachmentId: string }> }) {
  const { businessId, invoiceId, attachmentId } = await params;
  if (![businessId, invoiceId, attachmentId].every((id) => UUID_PATTERN.test(id))) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: "purchases" });
  if (authError || !session) return authError;
  const file = readPurchaseInvoiceAttachment(businessId, session.user.id, invoiceId, attachmentId);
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
