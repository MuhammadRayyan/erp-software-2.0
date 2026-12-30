import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { Fragment, type ReactNode } from "react";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import {
  computeVariance,
  getComparativeBalanceSheet,
  type ComparativeBalanceSheetRow,
} from "@/modules/reports/report-service";
import { countLaterEntries } from "@/modules/reports/later-entries";
import { arrangeBalanceSheet, type ReportGroup } from "@/modules/reports/report-groups";
import { COMPARE_WORDS, resolveComparativeBalanceDates } from "@/modules/reports/report-periods";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { getChartLayout } from "@/modules/accounting/services/account-group-service";
import { BackLink } from "@/components/back-link";
import { BalanceSheetFilterForm } from "@/components/reports/comparative-report-filters";
import { ReportDrilldownButton } from "@/components/reports/report-drilldown-button";
import { LaterEntries } from "@/components/reports/report-notes";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";

export const metadata = { title: "Balance sheet" };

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
  const { user, access } = await requireModule(businessId, "financials");

  const dates = resolveComparativeBalanceDates({
    throughDate: filters.throughDate,
    compareMode,
    compareThroughDate: filters.compareThroughDate,
  });

  const { accounts: rows, retainedEarningsMinor, profit } = getComparativeBalanceSheet(
    businessId,
    user.id,
    dates,
  );
  const savedViews = listSavedReports(businessId, user.id, "balance_sheet");
  const showVariance = dates.length === 2;
  const totalCols = 1 + dates.length + (showVariance ? 2 : 0);

  // The chart's groups (presentation only): totals are those of the rows.
  const sheet = arrangeBalanceSheet(rows, retainedEarningsMinor, getChartLayout(businessId, user.id), dates.length);
  const totalAssets = sheet.totalAssetsMinor;
  const totalLiabilitiesAndEquity = sheet.totalLiabilitiesAndEquityMinor;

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

  const amountCell = (key: string, idx: number, minor: number, content: (label: string) => ReactNode) => (
    <td key={`${key}-${idx}`} className="money py-2 text-right">
      {minor !== 0 ? content(formatMoney(minor, access.business.currency)) : <span className="text-muted-foreground">—</span>}
    </td>
  );

  function renderRow(row: ComparativeBalanceSheetRow, indent: string) {
    // Receivables, payables and what stands on their other side open the ageing: it has the same totals.
    const ageing = (day: string) => `/b/${businessId}/reports/${row.ageing}?asOf=${day}`;
    return (
      <tr key={row.id} className="hover:bg-surface-muted/40">
        <td className={`${indent} py-2`}>
          <Link
            href={row.ageing ? ageing(dates[0].throughDate) : `/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(row.id)}&dateTo=${dates[0].throughDate}`}
            className="hover:underline"
          >
            {row.name}
          </Link>
        </td>
        {dates.map((d, idx) => amountCell(row.id, idx, row.amountsMinor[idx], (label) => row.ageing ? (
          <Link href={ageing(d.throughDate)} className="tabular font-medium text-primary hover:underline">{label}</Link>
        ) : (
          <ReportDrilldownButton
            businessId={businessId}
            currency={access.business.currency}
            label={label}
            query={{ kind: "account", accountId: row.id, dateTo: d.throughDate }}
            title={`${row.name}, ${d.label}`}
          />
        )))}
        {renderVarianceCells(row.amountsMinor)}
      </tr>
    );
  }

  /** The profit to date, on the lines that have any. */
  const profitRows = profit.filter((line) => line.amountsMinor.some((minor) => minor !== 0)).map((line) => (
    <tr key={line.key} className="hover:bg-surface-muted/40">
      <td className="pl-6 py-2">
        <Link href={`/b/${businessId}/reports/profit-loss?${new URLSearchParams({ ...line.periods[0] })}`} className="hover:underline">{line.name}</Link>
      </td>
      {dates.map((d, idx) => amountCell(line.key, idx, line.amountsMinor[idx], (label) => (
        <ReportDrilldownButton
          businessId={businessId}
          currency={access.business.currency}
          label={label}
          query={{ kind: "profit", ...line.periods[idx] }}
          title={`${line.name}, ${d.label}`}
        />
      )))}
      {renderVarianceCells(line.amountsMinor)}
    </tr>
  ));

  // Group sub-headings and subtotals where a section has more than one group;
  // a section whose lines all sit in one group lists them plainly.
  function renderSection(title: string, groups: ReportGroup<ComparativeBalanceSheetRow>[], totals: number[]) {
    if (groups.length === 0 && title !== "Equity") return null;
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
        {title === "Equity" && profitRows}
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
          <ReportExportButtons businessId={businessId} report="balance-sheet" />
        </div>
      </PageHeader>

      <BalanceSheetFilterForm
        key={`${dates[0].throughDate}|${compareMode}|${filters.compareThroughDate ?? ""}|${filters.viewId ?? ""}`}
        throughDate={dates[0].throughDate}
        compareMode={compareMode}
        compareThroughDate={filters.compareThroughDate}
      />

      <div className="data-panel overflow-x-auto p-3 sm:p-6">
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
                  <th className="pb-3 text-right font-semibold">{COMPARE_WORDS.change}</th>
                  <th className="pb-3 text-right font-semibold">{COMPARE_WORDS.changePercent}</th>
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
      <LaterEntries count={countLaterEntries(businessId, user.id, "all", { dateTo: dates[0].throughDate })} />
    </div>
  );
}
