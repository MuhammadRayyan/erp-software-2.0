import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { Fragment } from "react";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { formatMoney, minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import {
  computeVariance,
  getComparativeProfitAndLoss,
  resolveComparativePnlPeriods,
  type ComparativePnlRow,
} from "@/modules/reports/report-service";
import { arrangeProfitAndLoss, groupNameByRow, type ReportGroup } from "@/modules/reports/report-groups";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { getChartLayout } from "@/modules/accounting/services/account-group-service";
import { BackLink } from "@/components/back-link";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ProfitLossFilterForm } from "@/components/reports/comparative-report-filters";
import { ReportDrilldownButton } from "@/components/reports/report-drilldown-button";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";

export const metadata = { title: "Profit & loss report" };

export default async function ProfitAndLossReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    dateFrom?: string;
    dateTo?: string;
    basis?: "accrual" | "cash";
    compareMode?: string;
    compareDateFrom?: string;
    compareDateTo?: string;
    viewId?: string;
  }>;
}) {
  const { businessId } = await params;
  const filters = await searchParams;
  const basis = filters.basis === "cash" ? "cash" : "accrual";
  const compareMode = filters.compareMode || "none";
  const { user, access } = await requireModule(businessId, "reports");

  const periods = resolveComparativePnlPeriods({
    dateFrom: filters.dateFrom,
    dateTo: filters.dateTo,
    compareMode,
    compareDateFrom: filters.compareDateFrom,
    compareDateTo: filters.compareDateTo,
  });

  const rows = getComparativeProfitAndLoss(businessId, user.id, periods, basis);
  const savedViews = listSavedReports(businessId, user.id, "profit_loss");
  const showVariance = periods.length === 2;
  const totalCols = 1 + periods.length + (showVariance ? 2 : 0);

  // The chart's groups (presentation only): every income and expense account
  // falls in exactly one section, so the totals are those of the rows.
  const pnl = arrangeProfitAndLoss(rows, getChartLayout(businessId, user.id), periods.length);
  const listed = [...pnl.income, ...pnl.costOfSales, ...pnl.expenses];
  const groupOf = groupNameByRow(listed);

  const csvData = listed.flatMap((group) => group.rows).map((r) => {
    const obj: Record<string, string> = {
      name: r.name,
      type: r.type,
      group: groupOf.get(r.id) ?? "",
    };
    periods.forEach((p, idx) => {
      obj[`period_${idx}`] = minorToDecimalString(r.amountsMinor[idx], access.business.currency);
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
    ...periods.map((p, idx) => ({ header: p.label, accessorKey: `period_${idx}` })),
    ...(showVariance
      ? [
          { header: "Variance", accessorKey: "variance" },
          { header: "Variance %", accessorKey: "variance_pct" },
        ]
      : []),
  ];

  function renderVarianceCells(amounts: number[]) {
    if (!showVariance) return null;
    const { varianceMinor, variancePercent } = computeVariance(amounts[0], amounts[1]);
    return (
      <>
        <td
          className={`money text-right ${
            varianceMinor !== null && varianceMinor < 0 ? "text-danger" : "text-muted-foreground"
          }`}
        >
          {varianceMinor !== null ? formatMoney(varianceMinor, access.business.currency) : "—"}
        </td>
        <td className="money text-right text-muted-foreground">
          {variancePercent !== null ? `${variancePercent > 0 ? "+" : ""}${variancePercent}%` : "—"}
        </td>
      </>
    );
  }

  function renderGroup(group: ReportGroup<ComparativePnlRow>) {
    const { name: title, rows: data, totalsMinor: totals } = group;
    return (
      <Fragment key={group.id ?? `other-${group.section}`}>
        <tr>
          <td colSpan={totalCols} className="bg-surface-muted py-2 px-3 font-semibold text-foreground">
            {title}
          </td>
        </tr>
        {data.map((row) => (
          <tr key={row.id} className="hover:bg-surface-muted/40">
            <td className="pl-6 py-2">
              <Link
                href={`/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(row.id)}${periods[0]?.dateFrom ? `&dateFrom=${encodeURIComponent(periods[0].dateFrom)}` : ""}${periods[0]?.dateTo ? `&dateTo=${encodeURIComponent(periods[0].dateTo)}` : ""}`}
                className="hover:underline"
              >
                {row.name}
              </Link>
            </td>
            {periods.map((p, idx) => (
              <td key={`${row.id}-${idx}`} className="money py-2 text-right">
                {row.amountsMinor[idx] !== 0 ? (
                  <ReportDrilldownButton
                    businessId={businessId}
                    currency={access.business.currency}
                    label={formatMoney(row.amountsMinor[idx], access.business.currency)}
                    query={{
                      kind: basis === "cash" ? "cash_pnl" : "account",
                      accountId: row.id,
                      dateFrom: p.dateFrom,
                      dateTo: p.dateTo,
                    }}
                    title={`Drill down into ${row.name} (${p.label})`}
                  />
                ) : (
                  <span className="text-muted-foreground">—</span>
                )}
              </td>
            ))}
            {renderVarianceCells(row.amountsMinor)}
          </tr>
        ))}
        <tr>
          <td className="pl-6 pt-2 pb-2 font-medium">Total {title}</td>
          {totals.map((val, idx) => (
            <td key={idx} className="money border-t border-border pt-2 pb-2 text-right font-medium">
              {formatMoney(val, access.business.currency)}
            </td>
          ))}
          {showVariance && renderVarianceCells(totals)}
        </tr>
        <tr>
          <td colSpan={totalCols} className="h-3"></td>
        </tr>
      </Fragment>
    );
  }

  const totalIncome = pnl.totalIncomeMinor;
  const grossProfit = pnl.grossProfitMinor;
  const netProfit = pnl.netProfitMinor;
  const hasIncome = totalIncome.some((v) => v !== 0);
  const hasCogs = pnl.costOfSales.length > 0;

  return (
    <div className="page-container max-w-6xl">
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>

      <PageHeader title="Profit & loss">
        <div className="flex flex-wrap items-center gap-2">
          <SavedReportToolbar
            businessId={businessId}
            reportType="profit_loss"
            currentConfig={{
              dateFrom: filters.dateFrom ?? "",
              dateTo: filters.dateTo ?? "",
              basis,
              compareMode,
              compareDateFrom: filters.compareDateFrom ?? "",
              compareDateTo: filters.compareDateTo ?? "",
            }}
            savedViews={savedViews}
            activeViewId={filters.viewId}
            basePath={`/b/${businessId}/reports/profit-loss`}
          />
          <ReportExportButtons businessId={businessId} report="profit-loss" csv={false} />
          <ExportCsvButton
            filename={`profit-loss-${getBusinessTodayIso()}.csv`}
            columns={csvColumns}
            data={csvData}
          />
        </div>
      </PageHeader>

      <ProfitLossFilterForm
        key={`${filters.dateFrom ?? ""}|${filters.dateTo ?? ""}|${basis}|${compareMode}|${filters.compareDateFrom ?? ""}|${filters.compareDateTo ?? ""}|${filters.viewId ?? ""}`}
        dateFrom={filters.dateFrom}
        dateTo={filters.dateTo}
        basis={basis}
        compareMode={compareMode}
        compareDateFrom={filters.compareDateFrom}
        compareDateTo={filters.compareDateTo}
      />

      <div className="data-panel overflow-x-auto p-6">
        <table className="w-full min-w-table-md text-sm">
          <thead>
            <tr className="border-b border-border text-xs uppercase tracking-wider text-muted-foreground">
              <th className="pb-3 text-left font-semibold">Account</th>
              {periods.map((p, idx) => (
                <th key={idx} className="pb-3 text-right font-semibold">
                  {p.label}
                </th>
              ))}
              {showVariance && (
                <>
                  <th className="pb-3 text-right font-semibold">Variance</th>
                  <th className="pb-3 text-right font-semibold">Var %</th>
                </>
              )}
            </tr>
          </thead>
          <tbody>
            {pnl.income.map(renderGroup)}

            {hasIncome && (
              <tr>
                <td className="pb-4 pt-2 text-base font-semibold">Total income</td>
                {totalIncome.map((val, idx) => (
                  <td key={idx} className="money border-b-2 border-border pb-4 pt-2 text-right text-base font-semibold">
                    {formatMoney(val, access.business.currency)}
                  </td>
                ))}
                {showVariance && renderVarianceCells(totalIncome)}
              </tr>
            )}

            {pnl.costOfSales.map(renderGroup)}

            {hasCogs && (
              <tr>
                <td className="pb-4 pt-2 text-base font-semibold">Gross profit</td>
                {grossProfit.map((val, idx) => (
                  <td key={idx} className="money border-b border-border pb-4 pt-2 text-right text-base font-semibold">
                    {formatMoney(val, access.business.currency)}
                  </td>
                ))}
                {showVariance && renderVarianceCells(grossProfit)}
              </tr>
            )}

            {pnl.expenses.map(renderGroup)}

            <tr>
              <td className="pt-6 text-lg font-bold">Net profit / (loss)</td>
              {netProfit.map((val, idx) => (
                <td key={idx} className="money border-t-2 border-border pt-6 text-right text-lg font-bold">
                  {formatMoney(val, access.business.currency)}
                </td>
              ))}
              {showVariance && renderVarianceCells(netProfit)}
            </tr>
          </tbody>
        </table>
      </div>
    </div>
  );
}
