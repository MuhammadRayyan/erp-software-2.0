"use client";

import { useOtherCurrencies } from "@/components/other-currencies-provider";
import { useState } from "react";
import { TabNav } from "@/components/ui/tab-indicator";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { OpenableLink } from "@/components/reports/openable-link";
import { useRouter, useSearchParams } from "next/navigation";
import {
  AlertTriangle,
  ArrowDownRight,
  ArrowUpRight,
  Calendar,
  CheckCircle2,
  Landmark,
  LineChart,
  ShieldAlert,
  Wallet,
} from "lucide-react";
import { countLabel, formatMoney, formatDate } from "@/core/format";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { useRowsPage } from "@/hooks/use-rows-page";
import { forecastDaysToShow, FORECAST_WORDS } from "./cash-flow-forecast-words";
import { Badge } from "@/components/ui/badge";
import type {
  CashFlowForecastData,
  CashFlowHorizon,
} from "./cash-flow-forecast-service";

type Props = {
  businessId: string;
  data: CashFlowForecastData;
  currency: string;
  /** Whether this person may open sales and purchases. */
  open: { sales: boolean; purchases: boolean };
};

export function CashFlowForecastView({ businessId, data, currency, open }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState<"timeline" | "inflows" | "outflows" | "accounts">("timeline");

  const { summary, accounts, dailyLedger, inflows, outflows } = data;
  // All in the business's own currency: one amount says it.
  const otherCurrencies = useOtherCurrencies();
  const twoAmounts = otherCurrencies || [...inflows, ...outflows].some((item) => item.currencyCode !== currency) || accounts.some((account) => account.currency_code !== currency);
  const inflowsPage = useRowsPage(inflows);
  const outflowsPage = useRowsPage(outflows);

  const handleHorizonChange = (h: CashFlowHorizon) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("horizon", h.toString());
    router.push(`/b/${businessId}/reports/cash-flow-forecast?${params.toString()}`);
  };

  const days = forecastDaysToShow(dailyLedger);
  const due = (item: { isOverdue: boolean; daysFromAsOf: number }) => (item.isOverdue
    ? <span className="font-medium text-danger">{countLabel(-item.daysFromAsOf, "day")} overdue</span>
    : item.daysFromAsOf === 0 ? "Today" : `In ${countLabel(item.daysFromAsOf, "day")}`);

  // Visual trend calculation: find min and max closing balances to normalize chart
  const balances = dailyLedger.map((d) => d.closingBalanceMinor);
  const minBal = Math.min(...balances, 0);
  const maxBal = Math.max(...balances, 1000);
  const range = maxBal - minBal || 1;

  return (
    <div className="space-y-6">
      {/* Horizon Controls & Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4">
          <SegmentedControl
            ariaLabel="Days ahead"
            value={String(summary.horizonDays)}
            onValueChange={(value) => handleHorizonChange(Number(value) as CashFlowHorizon)}
            options={[
              { value: "30", label: FORECAST_WORDS.next(30) },
              { value: "60", label: FORECAST_WORDS.next(60) },
              { value: "90", label: FORECAST_WORDS.next(90) },
            ]}
          />

        <div className="flex flex-wrap items-center gap-3">
          <span className="text-xs text-muted-foreground">
            As of <span className="font-semibold text-foreground">{formatDate(summary.asOfDate)}</span>
          </span>
          <ReportExportButtons businessId={businessId} report="cash-flow-forecast" />
        </div>
      </div>

      {inflows.length + outflows.length === 0 ? (
        <EmptyState title={FORECAST_WORDS.nothingOpen} description={summary.startingCashMinor ? `Cash now: ${formatMoney(summary.startingCashMinor, currency)}` : undefined} />
      ) : (
      <>
      {/* KPI Cards Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-3">
        {/* Card 1: Starting Cash */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Cash now</span>
            <Wallet className="size-4 text-success" />
          </div>
          <div className="mt-2 money text-xl font-bold tracking-tight text-foreground">
            {formatMoney(summary.startingCashMinor, currency)}
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Landmark className="size-3.5" />
            <span>In {countLabel(accounts.length, "account")}</span>
          </div>
        </div>

        {/* Card 2: Projected Inflows */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Money coming in</span>
            <ArrowDownRight className="size-4 text-success" />
          </div>
          <div className="mt-2 money text-xl font-bold tracking-tight text-success">
            +{formatMoney(summary.totalInflowsMinor, currency)}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {summary.overdueInflowsMinor > 0 ? (
              <span className="text-warning font-medium">
                {formatMoney(summary.overdueInflowsMinor, currency)} overdue
              </span>
            ) : (
              <span>{FORECAST_WORDS.nothingOverdue}</span>
            )}
          </div>
        </div>

        {/* Card 3: Projected Outflows */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Money going out</span>
            <ArrowUpRight className="size-4 text-danger" />
          </div>
          <div className="mt-2 money text-xl font-bold tracking-tight text-danger">
            {formatMoney(-summary.totalOutflowsMinor, currency)}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {summary.overdueOutflowsMinor > 0 ? (
              <span className="text-danger font-medium">
                {formatMoney(summary.overdueOutflowsMinor, currency)} overdue
              </span>
            ) : (
              <span>{FORECAST_WORDS.nothingOverdue}</span>
            )}
          </div>
        </div>

        {/* Card 4: Projected Closing Cash */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Cash in {summary.horizonDays} days</span>
            <LineChart className="size-4 text-primary" />
          </div>
          <div className={`mt-2 money text-xl font-bold tracking-tight ${
            summary.projectedClosingCashMinor < 0 ? "text-danger" : "text-foreground"
          }`}>
            {formatMoney(summary.projectedClosingCashMinor, currency)}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            Change:{" "}
            <span className={summary.netCashFlowMinor >= 0 ? "text-success font-semibold" : "text-danger font-semibold"}>
              {summary.netCashFlowMinor > 0 ? "+" : ""}{formatMoney(summary.netCashFlowMinor, currency)}
            </span>
          </div>
        </div>

        {/* Card 5: Runway Status & Trough */}
        <div className={`rounded-xl border border-border p-4 ${
          summary.runwayStatus === "deficit"
            ? "bg-danger/10 shadow-[inset_3px_0_0_var(--danger)]"
            : summary.runwayStatus === "caution"
            ? "bg-warning/10 shadow-[inset_3px_0_0_var(--warning)]"
            : "bg-surface shadow-2xs"
        }`}>
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Outlook</span>
            {summary.runwayStatus === "deficit" ? (
              <ShieldAlert className="size-4 text-danger" />
            ) : summary.runwayStatus === "caution" ? (
              <AlertTriangle className="size-4 text-warning" />
            ) : (
              <CheckCircle2 className="size-4 text-success" />
            )}
          </div>
          <div className="mt-2 text-lg font-bold">
            {summary.runwayStatus === "deficit" ? (
              <span className="text-danger">Cash runs short</span>
            ) : summary.runwayStatus === "caution" ? (
              <span className="text-warning">Running low</span>
            ) : (
              <span className="text-success">Enough cash</span>
            )}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            Lowest cash:{" "}
            <span className={`font-semibold ${summary.minimumProjectedCashMinor < 0 ? "text-danger" : "text-foreground"}`}>
              {formatMoney(summary.minimumProjectedCashMinor, currency)}
            </span>{" "}
            on {formatDate(summary.minimumProjectedDate)}
          </div>
        </div>
      </div>

      {/* Runway Timeline Curve / Sparkline Bar */}
      <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
        <div className="mb-3 flex items-center justify-between">
          <div>
            <h3 className="text-sm font-semibold text-foreground">Cash by day</h3>
          </div>
          {summary.deficitDaysCount > 0 && (
            <div className="flex items-center gap-1.5 rounded-full bg-danger/10 px-3 py-1 text-xs font-medium text-danger">
              <AlertTriangle className="size-3.5" />
              <span>{countLabel(summary.deficitDaysCount, "day")} below zero</span>
            </div>
          )}
        </div>

        {/* Visual Mini Chart */}
        <div className="h-28 w-full flex items-end gap-1 pt-4 pb-2 px-1">
          {dailyLedger.map((d) => {
            const heightPercent = Math.max(12, Math.min(100, Math.round(((d.closingBalanceMinor - minBal) / range) * 100)));
            const isNegative = d.closingBalanceMinor < 0;
            const isMin = d.closingBalanceMinor === summary.minimumProjectedCashMinor;

            return (
              <div
                key={d.date}
                className="group relative flex-1 flex flex-col justify-end items-center h-full"
              >
                {/* Tooltip */}
                <div className="pointer-events-none absolute bottom-full mb-2 hidden -translate-x-1/2 left-1/2 z-20 whitespace-nowrap rounded-md bg-foreground px-2 py-1 text-[11px] text-background shadow-lg group-hover:block">
                  <div className="font-semibold">{d.isToday ? "Today" : formatDate(d.date)}</div>
                  <div>{formatMoney(d.closingBalanceMinor, currency)}</div>
                  {d.inflowsMinor > 0 && <div className="text-success">+{formatMoney(d.inflowsMinor, currency)} in</div>}
                  {d.outflowsMinor > 0 && <div className="text-danger">-{formatMoney(d.outflowsMinor, currency)} out</div>}
                </div>

                {/* Bar */}
                <div
                  style={{ height: `${heightPercent}%` }}
                  className={`w-full rounded-t-xs transition-all ${
                    isNegative
                      ? "bg-danger hover:bg-danger"
                      : isMin
                      ? "bg-warning hover:bg-warning"
                      : d.isToday
                      ? "bg-primary hover:bg-primary/90"
                      : "bg-success/70 hover:bg-success"
                  }`}
                />
              </div>
            );
          })}
        </div>
        <div className="flex justify-between border-t border-border pt-1.5 text-[11px] text-muted-foreground">
          <span>{formatDate(summary.asOfDate)}</span>
          <span>{formatDate(dailyLedger[Math.round(summary.horizonDays / 2)]?.date)}</span>
          <span>{formatDate(dailyLedger.at(-1)?.date)}</span>
        </div>
      </div>

      <h2 className="text-base font-semibold">{FORECAST_WORDS.moneyInAndOut}</h2>
      {/* Tabs Navigation */}
      <TabNav
        ariaLabel="Forecast views"
        active={activeTab}
        onSelect={(key) => setActiveTab(key as typeof activeTab)}
        itemClassName="text-sm"
        items={[
          { key: "timeline", label: <><Calendar className="size-4" /><span>By day</span></> },
          { key: "inflows", label: <><ArrowDownRight className="size-4 text-success" /><span>Money in</span><span className="ml-1 rounded-full bg-success/10 px-2 py-0.5 text-xs text-success font-medium">{inflows.length}</span></> },
          { key: "outflows", label: <><ArrowUpRight className="size-4 text-danger" /><span>Money out</span><span className="ml-1 rounded-full bg-danger/10 px-2 py-0.5 text-xs text-danger font-medium">{outflows.length}</span></> },
          { key: "accounts", label: <><Landmark className="size-4 text-primary" /><span>Bank and cash accounts</span><span className="ml-1 rounded-full bg-surface-raised px-2 py-0.5 text-xs font-normal">{accounts.length}</span></> },
        ]}
      />

      {/* By day: the days something moves, and the last one, as it prints */}
      {activeTab === "timeline" && (
        <div className="data-panel overflow-x-auto">
          <table className="data-table min-w-table-md">
            <thead>
              <tr>
                <th>Date</th>
                <th className="text-right! max-sm:hidden">Opening</th>
                <th className="text-right! max-sm:hidden">Money in</th>
                <th className="text-right! max-sm:hidden">Money out</th>
                <th className="text-right! sm:hidden">Change</th>
                <th className="text-right!">Closing</th>
              </tr>
            </thead>
            <tbody>
              {days.map((day) => (
                <tr key={day.date} className={day.isDeficit ? "bg-danger/10" : undefined}>
                  <td className="whitespace-nowrap max-sm:whitespace-normal">
                    {formatDate(day.date)}
                    {day.isToday && <span className="ml-2 text-xs text-muted-foreground">Today and overdue</span>}
                    {day.isDeficit && <Badge tone="danger" className="ml-2">Below zero</Badge>}
                  </td>
                  <td className="money text-right max-sm:hidden">{formatMoney(day.openingBalanceMinor, currency)}</td>
                  <td className="money text-right text-success max-sm:hidden">{day.inflowsMinor ? formatMoney(day.inflowsMinor, currency) : "—"}</td>
                  <td className="money text-right text-danger max-sm:hidden">{day.outflowsMinor ? formatMoney(-day.outflowsMinor, currency) : "—"}</td>
                  <td className="money text-right sm:hidden">{formatMoney(day.netChangeMinor, currency)}</td>
                  <td className="money text-right font-medium">{formatMoney(day.closingBalanceMinor, currency)}</td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Money in */}
      {activeTab === "inflows" && (
        <div className="data-panel">
          {inflows.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No open invoices.
            </div>
          ) : (
            <div className="overflow-x-auto">
            <table className="data-table min-w-table-lg">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Invoice</th>
                  <th>Invoice date</th>
                  <th>Due</th>
                  <th />
                  {twoAmounts && <th className="text-right!">Balance due</th>}
                  <th className="text-right!">{twoAmounts ? `In ${currency}` : "Balance due"}</th>
                </tr>
              </thead>
              <tbody>
                {inflowsPage.rows.map((item) => (
                  <tr key={item.documentId}>
                    <td>
                      <OpenableLink href={item.href !== undefined ? item.href : open.sales ? `/b/${businessId}/customers/${item.customerId}` : null} className="font-medium">
                        {item.customerName}
                      </OpenableLink>
                    </td>
                    <td>
                      <OpenableLink href={open.sales && item.documentNumber ? `/b/${businessId}/sales/invoices/${item.documentId}` : null} className="tabular font-medium">
                        {item.documentNumber}
                      </OpenableLink>
                    </td>
                    <td className="whitespace-nowrap">{formatDate(item.invoiceDate)}</td>
                    <td className="whitespace-nowrap">{formatDate(item.dueDate)}</td>
                    <td className="whitespace-nowrap text-muted-foreground">{due(item)}</td>
                    {twoAmounts && <td className="money text-right">{formatMoney(item.foreignOpenMinor, item.currencyCode)}</td>}
                    <td className="money text-right font-semibold text-success">
                      {formatMoney(item.baseCarryingMinor, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
          {inflowsPage.pager}
        </div>
      )}

      {/* Money out */}
      {activeTab === "outflows" && (
        <div className="data-panel">
          {outflows.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Nothing to pay.
            </div>
          ) : (
            <div className="overflow-x-auto">
            <table className="data-table min-w-table-lg">
              <thead>
                <tr>
                  <th>Paid to</th>
                  <th>Invoice</th>
                  <th>Due</th>
                  <th />
                  {twoAmounts && <th className="text-right!">Balance due</th>}
                  <th className="text-right!">{twoAmounts ? `In ${currency}` : "Balance due"}</th>
                </tr>
              </thead>
              <tbody>
                {outflowsPage.rows.map((item) => (
                  <tr key={item.documentId}>
                    <td>
                      <OpenableLink href={item.href !== undefined ? item.href : open.purchases ? `/b/${businessId}/suppliers/${item.supplierId}` : null} className="font-medium">
                        {item.supplierName}
                      </OpenableLink>
                    </td>
                    <td>
                      <OpenableLink href={open.purchases && item.documentNumber ? `/b/${businessId}/purchases/invoices/${item.documentId}` : null} className="tabular font-medium">
                        {item.supplierInvoiceNumber || item.documentNumber}
                      </OpenableLink>
                      {item.supplierInvoiceNumber && <span className="ml-2 text-xs text-muted-foreground">{item.documentNumber}</span>}
                    </td>
                    <td className="whitespace-nowrap">{formatDate(item.dueDate)}</td>
                    <td className="whitespace-nowrap text-muted-foreground">{due(item)}</td>
                    {twoAmounts && <td className="money text-right">{formatMoney(item.foreignOpenMinor, item.currencyCode)}</td>}
                    <td className="money text-right font-semibold text-danger">
                      {formatMoney(item.baseCarryingMinor, currency)}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
            </div>
          )}
          {outflowsPage.pager}
        </div>
      )}

      {/* Bank and cash accounts */}
      {activeTab === "accounts" && (
        <div className="data-panel overflow-x-auto">
          <table className="data-table min-w-table-lg">
            <thead>
              <tr>
                <th>Account</th>
                <th>Type</th>
                <th>Bank</th>
                <th>Account number</th>
                {twoAmounts && <th>Currency</th>}
                <th className="text-right!">{twoAmounts ? `Balance in ${currency}` : "Balance"}</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((acc) => (
                <tr key={acc.id}>
                  <td className="font-medium">{acc.name}</td>
                  <td className="capitalize">{acc.subtype}</td>
                  <td>{acc.bank_name || "—"}</td>
                  <td className="tabular">{acc.account_number_masked || "—"}</td>
                  {twoAmounts && <td>{acc.currency_code}</td>}
                  <td className="money text-right">{formatMoney(acc.balance_minor, currency)}</td>
                </tr>
              ))}
            </tbody>
            <tfoot>
              <tr className="border-t border-border-strong bg-surface font-semibold">
                <td colSpan={twoAmounts ? 5 : 4} className="h-11 px-3">
                  Total
                </td>
                <td className="money h-11 px-3 text-right font-bold text-foreground">
                  {formatMoney(summary.startingCashMinor, currency)}
                </td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
      </>
      )}
    </div>
  );
}
