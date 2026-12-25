import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { Fragment } from "react";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { formatMoney, minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import {
  computeVariance,
  getComparativeBalanceSheet,
  resolveComparativeBalanceDates,
  type ComparativeBalanceSheetRow,
} from "@/modules/reports/report-service";
import { arrangeBalanceSheet, groupNameByRow, type ReportGroup } from "@/modules/reports/report-groups";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { getChartLayout } from "@/modules/accounting/services/account-group-service";
import { BackLink } from "@/components/back-link";
import { ExportCsvButton } from "@/components/export-csv-button";
import { BalanceSheetFilterForm } from "@/components/reports/comparative-report-filters";
import { ReportDrilldownButton } from "@/components/reports/report-drilldown-button";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";

export const metadata = { title: "Balance sheet report" };

export default async function BalanceSheetReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    throughDate?: string;
    compareMode?: string;
    compareThroughDate?: string;
    viewId?: string;
  }>;
}) {
  const { businessId } = await params;
  const filters = await searchParams;
  const compareMode = filters.compareMode || "none";
  const { user, access } = await requireModule(businessId, "reports");

  const dates = resolveComparativeBalanceDates({
    throughDate: filters.throughDate,
    compareMode,
    compareThroughDate: filters.compareThroughDate,
  });

  const { accounts: rows, retainedEarningsMinor } = getComparativeBalanceSheet(
    businessId,
    user.id,
    dates,
  );
  const savedViews = listSavedReports(businessId, user.id, "balance_sheet");
  const showVariance = dates.length === 2;
  const totalCols = 1 + dates.length + (showVariance ? 2 : 0);

  // The chart's groups (presentation only): totals are those of the rows.
  const sheet = arrangeBalanceSheet(rows, retainedEarningsMinor, getChartLayout(businessId, user.id), dates.length);
  const listed = [...sheet.assets, ...sheet.liabilities, ...sheet.equity];
  const groupOf = groupNameByRow(listed);
  const totalAssets = sheet.totalAssetsMinor;
  const totalLiabilitiesAndEquity = sheet.totalLiabilitiesAndEquityMinor;

  const csvData = listed.flatMap((group) => group.rows).map((r) => {
    const obj: Record<string, string> = {
      name: r.name,
      type: r.type,
      group: groupOf.get(r.id) ?? "",
    };
    dates.forEach((_, idx) => {
      obj[`date_${idx}`] = minorToDecimalString(r.amountsMinor[idx], access.business.currency);
    });
    if (showVariance) {
      obj.variance = r.varianceMinor !== null ? minorToDecimalString(r.varianceMinor, access.business.currency) : "";
      obj.variance_pct = r.variancePercent !== null ? `${r.variancePercent}%` : "";
    }
    return obj;
  });

  const csvColumns = [
    { header: "Account", accessorKey: "name" },
    { header: "Type", accessorKey: "type" },
    { header: "Group", accessorKey: "group" },
    ...dates.map((d, idx) => ({ header: d.label, accessorKey: `date_${idx}` })),
    ...(showVariance
      ? [
          { header: "Change", accessorKey: "variance" },
          { header: "Change %", accessorKey: "variance_pct" },
        ]
      : []),
  ];

  function renderVarianceCells(amounts: number[]) {
    if (!showVariance) return null;
    const { varianceMinor, variancePercent } = computeVariance(amounts[0], amounts[1]);
    return (
      <>
        <td className="money text-right text-muted-foreground">
          {varianceMinor !== null ? formatMoney(varianceMinor, access.business.currency) : "—"}
        </td>
        <td className="money text-right text-muted-foreground">
          {variancePercent !== null ? `${variancePercent > 0 ? "+" : ""}${variancePercent}%` : "—"}
        </td>
      </>
    );
  }

  function renderRow(row: ComparativeBalanceSheetRow, indent: string) {
    return (
      <tr key={row.id} className="hover:bg-surface-muted/40">
        <td className={`${indent} py-2`}>
          <Link
            href={row.reclassifiedFrom
              ? `/b/${businessId}/reports/${row.reclassifiedFrom === "customer" ? "accounts-receivable" : "accounts-payable"}${dates[0]?.throughDate ? `?asOf=${encodeURIComponent(dates[0].throughDate)}` : ""}`
              : `/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(row.id)}${dates[0]?.throughDate ? `&dateTo=${encodeURIComponent(dates[0].throughDate)}` : ""}`}
            className="hover:underline"
          >
            {row.name}
          </Link>
        </td>
        {dates.map((d, idx) => (
          <td key={`${row.id}-${idx}`} className="money py-2 text-right">
            {row.amountsMinor[idx] !== 0 && row.reclassifiedFrom ? (
              formatMoney(row.amountsMinor[idx], access.business.currency)
            ) : row.amountsMinor[idx] !== 0 ? (
              <ReportDrilldownButton
                businessId={businessId}
                currency={access.business.currency}
                label={formatMoney(row.amountsMinor[idx], access.business.currency)}
                query={{
                  kind: "account",
                  accountId: row.id,
                  dateTo: d.throughDate,
                }}
                title={`Drill down into ${row.name} (${d.label})`}
              />
            ) : (
              <span className="text-muted-foreground">—</span>
            )}
          </td>
        ))}
        {renderVarianceCells(row.amountsMinor)}
      </tr>
    );
  }

  // Group sub-headings and subtotals where a section has more than one group;
  // a section whose lines all sit in one group lists them plainly.
  function renderSection(title: string, groups: ReportGroup<ComparativeBalanceSheetRow>[], totals: number[]) {
    if (groups.length === 0 && title !== "Equity") return null;
    const hasRetained = title === "Equity" && retainedEarningsMinor.some((v) => v !== 0);
    const flat = groups.length <= 1;
    return (
      <>
        <tr>
          <td colSpan={totalCols} className="bg-surface-muted py-2 px-3 font-semibold text-foreground">
            {title}
          </td>
        </tr>
        {groups.map((group) => flat ? group.rows.map((row) => renderRow(row, "pl-6")) : (
          <Fragment key={group.id ?? `other-${group.section}`}>
            <tr>
              <td colSpan={totalCols} className="pl-6 pt-3 pb-1 font-medium text-foreground">{group.name}</td>
            </tr>
            {group.rows.map((row) => renderRow(row, "pl-10"))}
            <tr>
              <td className="pl-10 pt-1 pb-2 text-muted-foreground">Total {group.name}</td>
              {group.totalsMinor.map((val, idx) => (
                <td key={idx} className="money border-t border-border pt-1 pb-2 text-right text-muted-foreground">
                  {formatMoney(val, access.business.currency)}
                </td>
              ))}
              {renderVarianceCells(group.totalsMinor)}
            </tr>
          </Fragment>
        ))}
        {hasRetained && (
          <tr className="hover:bg-surface-muted/40">
            <td className="pl-6 py-2">
              <span className="text-muted-foreground">Retained earnings (current period)</span>
            </td>
            {dates.map((d, idx) => (
              <td key={`re-${idx}`} className="money py-2 text-right">
                {retainedEarningsMinor[idx] !== 0 ? (
                  <ReportDrilldownButton
                    businessId={businessId}
                    currency={access.business.currency}
                    label={formatMoney(retainedEarningsMinor[idx], access.business.currency)}
                    query={{
                      kind: "retained_earnings",
                      dateTo: d.throughDate,
                    }}
                    title={`Inspect retained earnings (${d.label})`}
                  />
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </td>
            ))}
            {renderVarianceCells(retainedEarningsMinor)}
          </tr>
        )}
        <tr>
          <td className="pl-6 pt-2 pb-2 font-medium">Total {title}</td>
          {totals.map((val, idx) => (
            <td key={idx} className="money border-t border-border pt-2 pb-2 text-right font-medium">
              {formatMoney(val, access.business.currency)}
            </td>
          ))}
          {renderVarianceCells(totals)}
        </tr>
        <tr>
          <td colSpan={totalCols} className="h-3"></td>
        </tr>
      </>
    );
  }

  return (
    <div className="page-container max-w-6xl">
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>

      <PageHeader title="Balance sheet">
        <div className="flex flex-wrap items-center gap-2">
          <SavedReportToolbar
            businessId={businessId}
            reportType="balance_sheet"
            currentConfig={{
              throughDate: filters.throughDate ?? "",
              compareMode,
              compareThroughDate: filters.compareThroughDate ?? "",
            }}
            savedViews={savedViews}
            activeViewId={filters.viewId}
            basePath={`/b/${businessId}/reports/balance-sheet`}
          />
          <ReportExportButtons businessId={businessId} report="balance-sheet" csv={false} />
          <ExportCsvButton
            filename={`balance-sheet-${getBusinessTodayIso()}.csv`}
            columns={csvColumns}
            data={csvData}
          />
        </div>
      </PageHeader>

      <BalanceSheetFilterForm
        key={`${filters.throughDate ?? ""}|${compareMode}|${filters.compareThroughDate ?? ""}|${filters.viewId ?? ""}`}
        throughDate={filters.throughDate}
        compareMode={compareMode}
        compareThroughDate={filters.compareThroughDate}
      />

      <div className="data-panel overflow-x-auto p-6">
        <table className="w-full min-w-table-md text-sm">
          <thead>
            <tr className="border-b border-border text-xs uppercase tracking-wider text-muted-foreground">
              <th className="pb-3 text-left font-semibold">Account</th>
              {dates.map((d, idx) => (
                <th key={idx} className="pb-3 text-right font-semibold">
                  {d.label}
                </th>
              ))}
              {showVariance && (
                <>
                  <th className="pb-3 text-right font-semibold">Change</th>
                  <th className="pb-3 text-right font-semibold">Chg %</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {renderSection("Assets", sheet.assets, totalAssets)}
            {renderSection("Liabilities", sheet.liabilities, sheet.totalLiabilitiesMinor)}
            {renderSection("Equity", sheet.equity, sheet.totalEquityMinor)}

            <tr>
              <td className="pt-6 text-lg font-bold">Total assets</td>
              {totalAssets.map((val, idx) => (
                <td key={idx} className="money border-t-2 border-border pt-6 text-right text-lg font-bold">
                  {formatMoney(val, access.business.currency)}
                </td>
              ))}
              {renderVarianceCells(totalAssets)}
            </tr>
            <tr>
              <td className="pt-2 text-lg font-bold">Total liabilities &amp; equity</td>
              {totalLiabilitiesAndEquity.map((val, idx) => (
                <td key={idx} className="money pt-2 text-right text-lg font-bold">
                  {formatMoney(val, access.business.currency)}
                </td>
              ))}
              {renderVarianceCells(totalLiabilitiesAndEquity)}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
