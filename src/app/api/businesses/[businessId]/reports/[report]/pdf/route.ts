import { renderReportPdf } from "@/modules/document-templates/template-registry";
import { reportFile, reportRefusal } from "@/modules/reports/report-export";
import { REPORT_PDF_MAX_ROWS } from "@/modules/reports/report-prints";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ businessId: string; report: string }> }) {
  return reportFile(request, context, {
    extension: "pdf",
    type: "application/pdf",
    make: async ({ businessId, userId, businessName, report }) => {
      const rows = report.tables.reduce((total, table) => total + table.rows.length, 0);
      if (rows > REPORT_PDF_MAX_ROWS) return reportRefusal(`This report has ${rows.toLocaleString("en")} lines, too many for a PDF. Choose a shorter period or fewer accounts, or use CSV.`, 422);
      return new Uint8Array(await renderReportPdf(businessId, userId, businessName, report));
    },
  });
}
