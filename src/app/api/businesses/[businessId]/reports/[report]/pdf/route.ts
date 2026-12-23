import { NextResponse } from "next/server";
import { actionErrorMessage } from "@/lib/action-result";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getBusinessTodayIso } from "@/core/format";
import { renderReportPdf } from "@/modules/document-templates/template-registry";
import { isReportPrint, REPORT_PDF_MAX_ROWS, REPORT_PRINTS } from "@/modules/reports/report-prints";

export const runtime = "nodejs";

/** Opened in a tab of its own, so what went wrong is said in words. */
const refusal = (message: string, status: number) => new NextResponse(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/** A report as a PDF, for the filters in its page's address. */
export async function GET(request: Request, { params }: { params: Promise<{ businessId: string; report: string }> }) {
  const { businessId, report: key } = await params;
  const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: "reports", action: "export" });
  if (authError || !session || !access) return authError ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isReportPrint(key)) return refusal("This report has no PDF.", 404);
  const entry = REPORT_PRINTS[key];
  if ("module" in entry && !access.modules.includes(entry.module)) return refusal("You can't open this report.", 403);

  try {
    const query = Object.fromEntries(new URL(request.url).searchParams);
    const report = entry.build({ businessId, userId: session.user.id, currency: access.business.currency, query });
    const rows = report.tables.reduce((total, table) => total + table.rows.length, 0);
    if (rows > REPORT_PDF_MAX_ROWS) {
      return refusal(`This report has ${rows.toLocaleString("en")} lines, too many for a PDF. Choose a shorter period or fewer accounts.`, 422);
    }
    const pdf = await renderReportPdf(businessId, session.user.id, access.business.name, report);
    return new NextResponse(new Uint8Array(pdf), {
      headers: {
        "Content-Type": "application/pdf",
        "Content-Disposition": `inline; filename="${key}-${getBusinessTodayIso()}.pdf"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return refusal(actionErrorMessage(error, "The PDF could not be created."), error instanceof Error && error.message.includes("not found") ? 404 : 500);
  }
}
