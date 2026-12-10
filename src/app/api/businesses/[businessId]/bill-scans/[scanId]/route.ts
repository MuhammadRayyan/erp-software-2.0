import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { contentDisposition } from "@/core/files/stored-files";
import { UUID_PATTERN } from "@/lib/params";
import { readBillScanFile } from "@/modules/bill-scans/bill-scan-service";

export const runtime = "nodejs";

/** The uploaded bill itself, shown beside the purchase invoice. */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string; scanId: string }> }) {
  const { businessId, scanId } = await params;
  if (!UUID_PATTERN.test(businessId) || !UUID_PATTERN.test(scanId)) return NextResponse.json({ error: "Invalid ID" }, { status: 400 });
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: "purchases" });
  if (authError || !session) return authError;
  const scan = readBillScanFile(businessId, session.user.id, scanId);
  if (!scan) return NextResponse.json({ error: "File not found" }, { status: 404 });
  const download = new URL(request.url).searchParams.get("download") === "1";
  return new NextResponse(new Uint8Array(scan.data), {
    headers: {
      "Content-Type": scan.mimeType,
      "Content-Length": String(scan.data.length),
      "Content-Disposition": contentDisposition(scan.originalName, download ? "attachment" : "inline"),
      "Cache-Control": "private, no-store",
      "X-Content-Type-Options": "nosniff",
    },
  });
}
