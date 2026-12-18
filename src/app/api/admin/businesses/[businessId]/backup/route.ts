import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { assertActiveUser } from "@/core/auth/active-user";
import { createBusinessBackupStreamForPlatformAdmin } from "@/core/businesses/backup-service";
import { clientIpFromHeaders } from "@/core/auth/client-ip";
import { logger } from "@/core/logger";

export const runtime = "nodejs";

/** The platform admin's backup of any business, including a deleted or archived one. */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { session, error: authError } = await requireApiAuth(request);
  if (authError || !session) return authError;
  try {
    if (!assertActiveUser(session.user.id).isSuperAdmin) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    const { stream, filename } = await createBusinessBackupStreamForPlatformAdmin(businessId, session.user.id, request.signal, {
      ip: clientIpFromHeaders(request.headers),
    });
    return new Response(stream, {
      headers: {
        "Content-Type": "application/zip",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const message = error instanceof Error ? error.message : "";
    if (message.startsWith("PERMISSION_DENIED") || message.startsWith("ACCOUNT_ACCESS_DENIED")) {
      return NextResponse.json({ error: "Forbidden" }, { status: 403 });
    }
    if (message !== "Business not found.") logger.error("[admin backup] failed", { businessId, userId: session.user.id, error });
    return NextResponse.json({ error: message === "Business not found." ? message : "Could not create the backup." }, { status: message === "Business not found." ? 404 : 500 });
  }
}
