import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { downloadRestorePoint } from "@/core/businesses/restore-point-service";
import { logger } from "@/core/logger";

export const runtime = "nodejs";

/** Downloads a restore point. The service checks who may (also for a business that is closed because its file is damaged). */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string; pointId: string }> }) {
  const { businessId, pointId } = await params;
  const { session, error: authError } = await requireApiAuth(request);
  if (authError || !session) return authError;
  try {
    const { stream, filename } = await downloadRestorePoint(businessId, session.user.id, pointId, request.signal);
    return new Response(stream, {
      headers: { "Content-Type": "application/zip", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("PERMISSION_DENIED")) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    if (message === "Business not found." || message === "This restore point no longer exists.") return NextResponse.json({ error: message }, { status: 404 });
    logger.error("Restore point download failed", { businessId, userId: session.user.id, error });
    return NextResponse.json({ error: "Could not download the backup." }, { status: 500 });
  }
}
