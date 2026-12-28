import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { actionErrorMessage } from "@/lib/action-result";
import { generateWpsSifFile, logWpsFile } from "@/modules/payroll/services/wps-service";

export const runtime = "nodejs";

/** The WPS salary file of a salary payment: `preview=1` checks it, without it the file downloads. */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: "payroll", action: "export" });
  if (authError || !session || !access) return authError;

  const url = new URL(request.url);
  const paymentId = url.searchParams.get("payment") ?? "";
  try {
    const file = generateWpsSifFile(businessId, session.user.id, { paymentId, period: url.searchParams.get("period") ?? undefined, reference: url.searchParams.get("reference") ?? undefined });
    if (url.searchParams.get("preview") === "1") {
      // The file itself, with everyone's pay, only goes out as a download.
      return NextResponse.json({ ...file, content: undefined }, { headers: { "Cache-Control": "no-store" } });
    }
    if (!file.valid) return NextResponse.json({ error: file.errors.map((issue) => issue.message).join(" ") }, { status: 400 });
    logWpsFile(businessId, session.user.id, paymentId, file);
    return new NextResponse(file.content, {
      headers: { "Content-Type": "text/plain; charset=utf-8", "Content-Disposition": `attachment; filename="${file.filename}"`, "Cache-Control": "no-store" },
    });
  } catch (error) {
    return NextResponse.json({ error: actionErrorMessage(error, "The WPS file could not be made.") }, { status: 400 });
  }
}
