import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { actionErrorMessage } from "@/lib/action-result";
import { getEInvoiceXml } from "@/modules/einvoicing/einvoice-service";

export const runtime = "nodejs";

/** Downloads the stored UBL payload of an e-invoice (exactly what is or was sent). */
export async function GET(
  request: Request,
  { params }: { params: Promise<{ businessId: string; documentId: string }> },
) {
  const { businessId, documentId } = await params;
  const { session, error: authError } = await requireApiAuth(request, { businessId, module: "einvoicing", action: "view" });
  if (authError || !session) return authError ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  try {
    const { xml, filename } = getEInvoiceXml(businessId, session.user.id, documentId);
    return new NextResponse(xml, {
      headers: {
        "Content-Type": "application/xml; charset=utf-8",
        "Content-Disposition": `attachment; filename="${filename}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    const raw = error instanceof Error ? error.message : "";
    return NextResponse.json({ error: actionErrorMessage(error, "The XML could not be downloaded.") }, { status: /not found|no XML/i.test(raw) ? 404 : 500 });
  }
}
