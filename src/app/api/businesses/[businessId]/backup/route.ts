import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { createBusinessBackupStream } from "@/core/businesses/backup-service";
import { canBackUp } from "@/core/permissions/mutation-permissions";
import { clientIpFromHeaders } from "@/core/auth/client-ip";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { session, access, error: authError } = await requireApiAuth(request, { businessId });
  if (authError || !access || !session) return authError;
  if (!canBackUp(access)) return NextResponse.json({ error: "Forbidden" }, { status: 403 });
  const { stream, filename } = await createBusinessBackupStream(businessId, session.user.id, request.signal, { ip: clientIpFromHeaders(request.headers) });
  return new Response(stream, {
    headers: {
      "Content-Type": "application/zip",
      "Content-Disposition": `attachment; filename="${filename}"`,
      "Cache-Control": "no-store",
    },
  });
}
