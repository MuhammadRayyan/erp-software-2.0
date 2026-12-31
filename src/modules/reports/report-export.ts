import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getBusinessDb } from "@/core/db/business";
import { permissionRefusal, reportFileScope, reportScope, type PermissionScope } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { actionErrorMessage } from "@/lib/action-result";
import { formatCsv } from "@/lib/csv-utils";
import { documentDates } from "@/modules/business-profile/document-dates";
import { datesReversed, FROM_AFTER_TO } from "./report-periods";
import { isReportPrint, REPORT_PRINTS, type ReportPrint } from "./report-prints";

type RouteParams = { params: Promise<{ businessId: string; report: string }> };
type Asked = { businessId: string; userId: string; businessName: string; report: ReportPrint };

/** Opened in a tab of its own, so what went wrong is said in words. */
export const reportRefusal = (message: string, status: number) =>
  new NextResponse(message, { status, headers: { "Content-Type": "text/plain; charset=utf-8", "Cache-Control": "no-store" } });

/** A report's file, for the filters in its page's address: who may have it, its tables, and `make` for the file itself. */
export async function reportFile(request: Request, { params }: RouteParams, file: { extension: "pdf" | "csv"; type: string; make: (asked: Asked) => Promise<BodyInit | NextResponse> | BodyInit | NextResponse }) {
  const { businessId, report: key } = await params;
  const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: "any-report", action: "export" });
  if (authError || !session || !access) return authError ?? NextResponse.json({ error: "Unauthorized" }, { status: 401 });
  if (!isReportPrint(key)) return reportRefusal("This report does not exist.", 404);
  const may = (scope: PermissionScope, action: "view" | "export") => hasActionPermission(businessId, session.user.id, scope, action);
  if (!may(reportScope(key), "view") || !may(reportFileScope(key), "export")) return reportRefusal(permissionRefusal(reportFileScope(key), "export"), 403);
  try {
    const query: Record<string, string> = Object.fromEntries(new URL(request.url).searchParams);
    if (datesReversed(query)) return reportRefusal(`${FROM_AFTER_TO}.`, 422);
    // A spreadsheet could read 05/01/2026 as May, so only the PDF follows the business's date format.
    const written = file.extension === "pdf" ? documentDates(getBusinessDb(businessId, session.user.id).sqlite) : formatDate;
    const day = (iso: string) => written(iso).replaceAll(" ", "\u00a0");
    const report = REPORT_PRINTS[key].build({ businessId, userId: session.user.id, currency: access.business.currency, query, day, startMonth: access.business.financialYearStartMonth });
    const body = await file.make({ businessId, userId: session.user.id, businessName: access.business.name, report });
    if (body instanceof NextResponse) return body;
    return new NextResponse(body, {
      headers: {
        "Content-Type": file.type,
        "Content-Disposition": `${file.extension === "pdf" ? "inline" : "attachment"}; filename="${key}-${getBusinessTodayIso()}.${file.extension}"`,
        "Cache-Control": "no-store",
      },
    });
  } catch (error) {
    return reportRefusal(actionErrorMessage(error, "The file could not be created."), error instanceof Error && error.message.includes("not found") ? 404 : 500);
  }
}

/** The report's tables as a CSV: the printed cells, with amounts as plain numbers a spreadsheet can add up. */
export function reportCsv({ title, details, tables }: ReportPrint): string {
  const plain = (value: string, right?: boolean) => {
    const text = value.replaceAll("\u00a0", " ").replaceAll("\n", " · ");
    if (text === "–") return "";
    if (!right) return text;
    // "1,234.50" and "+12.5%" as numbers; "-USD 1,234.50" keeps its currency in front of one.
    const [, sign, currency, digits] = /^([-+]?)([A-Z]{3} )?([\d,]+(?:\.\d+)?)%?$/.exec(text) ?? [];
    return digits ? `${currency ?? ""}${sign === "-" ? "-" : ""}${digits.replaceAll(",", "")}` : text;
  };
  return "\uFEFF" + formatCsv([
    [title.charAt(0) + title.slice(1).toLowerCase().replace(/^at /, "AT ")],
    ...details.filter((detail) => detail.value).map((detail) => [detail.label, plain(detail.value!)]),
    ...tables.flatMap((table) => [
      [],
      ...(table.title ? [[table.title]] : []),
      table.columns.map((column) => column.label),
      ...table.rows.map((row) => row.cells.map((cell, index) => plain(cell, table.columns[index]?.right))),
    ]),
  ]);
}
