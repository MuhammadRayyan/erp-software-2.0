import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { sendDocumentEmail, type ExtraAttachment } from "@/modules/email/document-email-send";
import { ATTACHMENT_HARD_CAP_BYTES, MAX_EXTRA_ATTACHMENTS, archiveRejection, attachmentRejection, isZipName } from "@/modules/email/attachment-rules";

export const runtime = "nodejs";

/** Room for the message and form fields on top of the files. */
const FORM_OVERHEAD_BYTES = 2 * 1024 * 1024;

/**
 * Sends a document email with files added in the compose window (multipart:
 * `payload` = the compose fields as JSON, `attachments` = the files). The
 * files go to the mail server only; they are not stored.
 */
export async function POST(
  request: Request,
  { params }: { params: Promise<{ businessId: string; documentType: string; documentId: string }> },
) {
  const { businessId, documentType, documentId } = await params;
  const requiredModule = getDocumentPdfModule(documentType);
  if (!requiredModule) return NextResponse.json({ ok: false, error: "Unsupported document type" }, { status: 404 });

  // Only the app's own pages may post here.
  const origin = request.headers.get("origin");
  const host = request.headers.get("x-forwarded-host") ?? request.headers.get("host");
  if (origin && host && new URL(origin).host !== host) return NextResponse.json({ ok: false, error: "Forbidden" }, { status: 403 });

  const { session, access, error } = await requireApiAuth(request, { businessId, module: requiredModule });
  if (error || !session || !access) return error ?? NextResponse.json({ ok: false, error: "Unauthorized" }, { status: 401 });

  const length = Number(request.headers.get("content-length") ?? 0);
  if (length > ATTACHMENT_HARD_CAP_BYTES + FORM_OVERHEAD_BYTES) {
    return NextResponse.json({ ok: false, error: "The attachments are too large to send." }, { status: 413 });
  }

  let form: FormData;
  try {
    form = await request.formData();
  } catch {
    return NextResponse.json({ ok: false, error: "The email could not be read. Try again." }, { status: 400 });
  }
  let input: { documentNumber?: unknown } & Record<string, unknown>;
  try {
    input = JSON.parse(String(form.get("payload") ?? "{}"));
  } catch {
    return NextResponse.json({ ok: false, error: "The email could not be read. Try again." }, { status: 400 });
  }

  const files = form.getAll("attachments").filter((entry): entry is File => typeof entry !== "string");
  if (files.length > MAX_EXTRA_ATTACHMENTS) {
    return NextResponse.json({ ok: false, error: `Attach up to ${MAX_EXTRA_ATTACHMENTS} files.` }, { status: 400 });
  }
  const extra: ExtraAttachment[] = [];
  let total = 0;
  for (const file of files) {
    const rejection = attachmentRejection(file.name, file.size);
    if (rejection) return NextResponse.json({ ok: false, error: rejection }, { status: 400 });
    total += file.size;
    if (total > ATTACHMENT_HARD_CAP_BYTES) return NextResponse.json({ ok: false, error: "The attachments are too large to send." }, { status: 413 });
    const data = Buffer.from(await file.arrayBuffer());
    const archive = isZipName(file.name) ? archiveRejection(file.name, data) : null;
    if (archive) return NextResponse.json({ ok: false, error: archive }, { status: 400 });
    extra.push({ filename: file.name, data, contentType: file.type || "application/octet-stream" });
  }

  const result = await sendDocumentEmail(
    { userId: session.user.id, userEmail: session.user.email, businessName: access.business.name, businessCurrency: access.business.currency },
    businessId, documentType, documentId, String(input.documentNumber ?? ""), input, extra,
  );
  return NextResponse.json(result);
}
