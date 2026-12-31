import { NextResponse } from "next/server";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getVatTransactionDetail, getVatWorkingPaper, vatDetailTotals } from "@/modules/tax/vat-report-service";
import { emirateLabels, vatReportBuckets, type Emirate, type VatReportBucket } from "@/modules/tax/uae-vat-config";
import { formatDate, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { vatPeriodStatusText } from "@/modules/tax/vat-period-words";
import { formatCsv } from "@/lib/csv-utils";

export const runtime = "nodejs";

export async function GET(request: Request, { params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { session, access, error: authError } = await requireApiAuth(request, { businessId, module: "financials", action: "export" });
  if (authError || !session || !access) return authError;
  const amount = (minor: number) => minorToDecimalString(minor, access.business.currency);
  const url = new URL(request.url);
  const type = url.searchParams.get("type") ?? "detail";
  const periodId = url.searchParams.get("periodId") ?? undefined;
  let body: string;
  let filename: string;
  if (type === "summary") {
    if (!periodId) return NextResponse.json({ error: "periodId is required" }, { status: 400 });
    const report = getVatWorkingPaper(businessId, session.user.id, periodId);
    const rows: (string | number)[][] = [
      ["VAT Return Working Paper", report.period.period_reference],
      ["Period", `${formatDate(report.period.start_date)} to ${formatDate(report.period.end_date)}`],
      ["Due", formatDate(report.period.filing_due_date)],
      ["Status", vatPeriodStatusText(report.period, getBusinessTodayIso())],
      [],
      ["Bucket", "Net", "VAT", "Output VAT", "Recoverable VAT", "Documents"],
      ...vatReportBuckets.map((bucket) => {
        const value = report.buckets[bucket.id as VatReportBucket];
        return [bucket.label, amount(value.netMinor), amount(value.vatMinor), amount(value.outputVatMinor), amount(value.recoverableVatMinor), value.count];
      }),
      [],
      ["VAT201 Box", "Description", "Amount", "VAT"],
      ...[...report.vat201.outputs, ...report.vat201.inputs].map((box) => [box.box, box.label, amount(box.amountMinor), amount(box.vatMinor)]),
      ["12", "Total value of due tax for the period", "", amount(report.vat201.box12TotalDueMinor)],
      ["13", "Total value of recoverable tax for the period", "", amount(report.vat201.box13RecoverableMinor)],
      ["14", "Payable tax for the period", "", amount(report.vat201.box14PayableMinor)],
      [],
      ["Standard-rated Sales by Emirate", "Net", "Output VAT", "Documents"],
      ...report.emirateBreakdown.map((row) => [emirateLabels[row.emirate as Emirate], amount(row.netMinor), amount(row.vatMinor), row.count]),
      ...(report.noEmirate ? [["No emirate", amount(report.noEmirate.netMinor), amount(report.noEmirate.vatMinor), report.noEmirate.count]] : []),
      [],
      ["Calculated Output VAT", amount(report.calculatedOutputVatMinor)],
      ["Output adjustments", amount(report.outputAdjustmentMinor)],
      ["Return Total Output VAT", amount(report.totalOutputVatMinor)],
      ["Calculated Recoverable Input VAT", amount(report.calculatedRecoverableVatMinor)],
      ["Input adjustments", amount(report.inputAdjustmentMinor)],
      ["Return Total Recoverable Input VAT", amount(report.totalRecoverableVatMinor)],
      ["Net VAT", amount(report.netVatMinor)],
      ["Needs Review count", report.reviewCount],
      [],
      ["Preparation working paper only", "No FTA or EmaraTax submission is performed or claimed."],
    ];
    body = formatCsv(rows);
    filename = `vat-working-paper-${report.period.period_reference.replace(/[^a-z0-9]+/gi, "-").toLowerCase()}.csv`;
  } else {
    const filters = Object.fromEntries(url.searchParams.entries());
    const rows = getVatTransactionDetail(businessId, session.user.id, filters);
    body = formatCsv([
      ["Tax Date", "Document", "Supplier Number", "Source Type", "Party", "Tax Code", "Category", "Direction", "Emirate", "Net", "VAT", "Output VAT", "Recoverable VAT"],
      ...rows.map((row) => [formatDate(row.tax_date), row.source_number, row.supplier_number ?? "", row.source_type, row.party_name, row.tax_code_name, row.vat_category, row.direction, row.supply_emirate ? emirateLabels[row.supply_emirate] : "", amount(row.net_amount_minor), amount(row.vat_amount_minor), amount(row.output_vat_minor), amount(row.recoverable_vat_minor)]),
      ...vatDetailTotals(rows).map((total) => [total.label, "", "", "", "", "", "", "", "", amount(total.netMinor), amount(total.vatMinor), amount(total.outputMinor), amount(total.recoverableMinor)]),
    ]);
    filename = "vat-transaction-detail.csv";
  }
  return new NextResponse(body, { headers: { "Content-Type": "text/csv; charset=utf-8", "Content-Disposition": `attachment; filename="${filename}"`, "Cache-Control": "no-store" } });
}
