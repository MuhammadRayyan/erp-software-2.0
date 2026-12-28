import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { readUploadedFile } from "@/core/files/uploaded-file";
import { actionErrorMessage } from "@/lib/action-result";
import { UUID_PATTERN } from "@/lib/params";
import { uploadDocumentImage } from "@/modules/document-images/document-image-service";
import { IMAGE_LIMITS } from "@/modules/document-sections/section-images";

export const runtime = "nodejs";

/** Stores a picture for a document's sections and answers with its id and size. */
export async function POST(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  if (!UUID_PATTERN.test(businessId)) return NextResponse.json({ error: "Invalid business ID" }, { status: 400 });
  // Creating or editing a document: the service checks which of the two the person can do.
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: "documents", write: true });
  if (authError || !session) return authError;
  const upload = await readUploadedFile(request, IMAGE_LIMITS.bytes, "The image must be 2 MB or smaller.");
  if ("response" in upload) return upload.response;
  try {
    return NextResponse.json(await uploadDocumentImage(businessId, session.user.id, upload.file));
  } catch (error) {
    return NextResponse.json({ error: actionErrorMessage(error, "The image could not be uploaded. Try again.") }, { status: 422 });
  }
}
