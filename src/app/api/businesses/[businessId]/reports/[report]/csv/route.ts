import { reportCsv, reportFile } from "@/modules/reports/report-export";

export const runtime = "nodejs";

export async function GET(request: Request, context: { params: Promise<{ businessId: string; report: string }> }) {
  return reportFile(request, context, { extension: "csv", type: "text/csv; charset=utf-8", make: ({ report }) => reportCsv(report) });
}
