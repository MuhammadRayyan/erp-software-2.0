import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { UUID_PATTERN } from "@/lib/params";
import { readDocumentImage } from "@/modules/document-images/document-image-service";

export const runtime = "nodejs";

/** A picture in a document's sections. Its content never changes, so the browser keeps it. */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string; imageId: string }> }) {
  const { businessId, imageId } = await params;
  if (!UUID_PATTERN.test(businessId) || !UUID_PATTERN.test(imageId)) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  const { session, error: authError } = await requireApiAuth(request, { businessId });
  if (authError || !session) return authError;
  const image = readDocumentImage(businessId, session.user.id, imageId);
  if (!image) return NextResponse.json({ error: "Image not found" }, { status: 404 });
  return new NextResponse(new Uint8Array(image.data), {
    headers: {
      "Content-Type": image.mimeType,
      "Content-Length": String(image.data.length),
      "Content-Disposition": "inline",
      "Cache-Control": "private, max-age=604800, immutable",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
