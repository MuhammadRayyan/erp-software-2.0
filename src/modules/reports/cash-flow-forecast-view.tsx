"use client";

import { useState } from "react";
import { TabNav } from "@/components/ui/tab-indicator";
import { SegmentedControl } from "@/components/ui/segmented-control";
import Link from "@/components/ui/link";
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
import { formatMoney, formatDate, minorToDecimalString } from "@/core/format";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { pageRows } from "@/lib/page-rows";
import { Badge } from "@/components/ui/badge";
import type {
  CashFlowForecastData,
  CashFlowHorizon,
} from "./cash-flow-forecast-service";

type Props = {
  businessId: string;
  data: CashFlowForecastData;
  currency: string;
};

/** One page of a list that is already in the browser, and its pager when there is more than one. */
function useRowsPage<T>(all: readonly T[]) {
  const [state, setState] = useState<{ page: number; pageSize?: number }>({ page: 1 });
  const { rows, info } = pageRows(all, { page: String(state.page), pageSize: state.pageSize?.toString() });
  const pager = info.total > info.pageSize || state.pageSize
    ? <ClientListPagination info={info} onPageChange={(page) => setState({ ...state, page })} onPageSizeChange={(pageSize) => setState({ page: 1, pageSize })} />
    : null;
  return { rows, pager };
}

export function CashFlowForecastView({ businessId, data, currency }: Props) {
  const router = useRouter();
  const searchParams = useSearchParams();
  const [activeTab, setActiveTab] = useState<"timeline" | "inflows" | "outflows" | "accounts">("timeline");

  const { summary, accounts, dailyLedger, inflows, outflows } = data;
  const inflowsPage = useRowsPage(inflows);
  const outflowsPage = useRowsPage(outflows);

  const handleHorizonChange = (h: CashFlowHorizon) => {
    const params = new URLSearchParams(searchParams.toString());
    params.set("horizon", h.toString());
    router.push(`/b/${businessId}/reports/cash-flow-forecast?${params.toString()}`);
  };

  const csvRows = dailyLedger.map((d) => ({
    date: d.date,
    day: d.isToday ? "Today / overdue" : `Day +${d.dayOffset}`,
    opening_balance: minorToDecimalString(d.openingBalanceMinor, currency),
    inflows: minorToDecimalString(d.inflowsMinor, currency),
    inflows_count: d.inflowCount,
    outflows: minorToDecimalString(d.outflowsMinor, currency),
    outflows_count: d.outflowCount,
    net_change: minorToDecimalString(d.netChangeMinor, currency),
    closing_balance: minorToDecimalString(d.closingBalanceMinor, currency),
    status: d.isDeficit ? "DEFICIT" : "HEALTHY",
  }));

  const csvColumns = [
    { header: "Date", accessorKey: "date" },
    { header: "Timeline Offset", accessorKey: "day" },
    { header: "Opening Balance", accessorKey: "opening_balance" },
    { header: "Inflows", accessorKey: "inflows" },
    { header: "Inflow Count", accessorKey: "inflows_count" },
    { header: "Outflows", accessorKey: "outflows" },
    { header: "Outflow Count", accessorKey: "outflows_count" },
    { header: "Net Movement", accessorKey: "net_change" },
    { header: "Closing Balance", accessorKey: "closing_balance" },
    { header: "Status", accessorKey: "status" },
  ];

  // Visual trend calculation: find min and max closing balances to normalize chart
  const balances = dailyLedger.map((d) => d.closingBalanceMinor);
  const minBal = Math.min(...balances, 0);
  const maxBal = Math.max(...balances, 1000);
  const range = maxBal - minBal || 1;

  return (
    <div className="space-y-6">
      {/* Horizon Controls & Summary Bar */}
      <div className="flex flex-wrap items-center justify-between gap-4 border-b border-border pb-4">
        <div className="flex items-center gap-2">
          <span className="text-xs font-medium text-muted-foreground">Horizon</span>
          <SegmentedControl
            ariaLabel="Forecast horizon"
            value={String(summary.horizonDays)}
            onValueChange={(value) => handleHorizonChange(Number(value) as CashFlowHorizon)}
            options={[
              { value: "30", label: "30 days" },
              { value: "60", label: "60 days" },
              { value: "90", label: "90 days" },
            ]}
          />
        </div>

        <div className="flex items-center gap-3">
          <span className="text-xs text-muted-foreground">
            As of: <span className="font-semibold text-foreground">{formatDate(summary.asOfDate)}</span>
          </span>
          <ExportCsvButton
            filename={`cash-flow-forecast-${summary.horizonDays}d-${summary.asOfDate}.csv`}
            columns={csvColumns}
            data={csvRows}
            variant="secondary"
          />
          <ReportExportButtons businessId={businessId} report="cash-flow-forecast" csv={false} />
        </div>
      </div>

      {/* KPI Cards Grid */}
      <div className="grid grid-cols-1 gap-4 sm:grid-cols-2 lg:grid-cols-5">
        {/* Card 1: Starting Cash */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Cash now</span>
            <Wallet className="size-4 text-success" />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-foreground">
            {formatMoney(summary.startingCashMinor, currency)}
          </div>
          <div className="mt-1 flex items-center gap-1.5 text-xs text-muted-foreground">
            <Landmark className="size-3.5" />
            <span>Across {accounts.length} active account{accounts.length === 1 ? "" : "s"}</span>
          </div>
        </div>

        {/* Card 2: Projected Inflows */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Money coming in</span>
            <ArrowDownRight className="size-4 text-success" />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-success">
            +{formatMoney(summary.totalInflowsMinor, currency)}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {summary.overdueInflowsMinor > 0 ? (
              <span className="text-warning font-medium">
                {formatMoney(summary.overdueInflowsMinor, currency)} overdue
              </span>
            ) : (
              <span>All invoices current</span>
            )}
          </div>
        </div>

        {/* Card 3: Projected Outflows */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Money going out</span>
            <ArrowUpRight className="size-4 text-danger" />
          </div>
          <div className="mt-2 text-2xl font-bold tracking-tight text-danger">
            {formatMoney(-summary.totalOutflowsMinor, currency)}
          </div>
          <div className="mt-1 text-xs text-muted-foreground">
            {summary.overdueOutflowsMinor > 0 ? (
              <span className="text-danger font-medium">
                {formatMoney(summary.overdueOutflowsMinor, currency)} overdue purchase invoices
              </span>
            ) : (
              <span>No overdue purchase invoices</span>
            )}
          </div>
        </div>

        {/* Card 4: Projected Closing Cash */}
        <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
          <div className="flex items-center justify-between">
            <span className="text-xs font-semibold text-muted-foreground uppercase">Cash in {summary.horizonDays} days</span>
            <LineChart className="size-4 text-primary" />
          </div>
          <div className={`mt-2 text-2xl font-bold tracking-tight ${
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
            <h3 className="text-sm font-semibold text-foreground">Cash by day, next {summary.horizonDays} days</h3>
          </div>
          {summary.deficitDaysCount > 0 && (
            <div className="flex items-center gap-1.5 rounded-full bg-danger/10 px-3 py-1 text-xs font-medium text-danger">
              <AlertTriangle className="size-3.5" />
              <span>{summary.deficitDaysCount} day{summary.deficitDaysCount === 1 ? "" : "s"} below zero</span>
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
                  <div>Closing: {formatMoney(d.closingBalanceMinor, currency)}</div>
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
          <span>Today ({formatDate(summary.asOfDate)})</span>
          <span>Day +{Math.round(summary.horizonDays / 2)}</span>
          <span>Day +{summary.horizonDays} ({formatDate(dailyLedger[dailyLedger.length - 1]?.date || summary.asOfDate)})</span>
        </div>
      </div>

      {/* Horizon Bucket Distribution Matrix */}
      <div className="rounded-xl border border-border bg-surface p-4 shadow-2xs">
        <h3 className="mb-3 text-xs font-semibold tracking-wider text-muted-foreground uppercase">
          Liquidity inflows vs outflows by aging bucket
        </h3>
        <div className="grid grid-cols-2 gap-3 sm:grid-cols-5">
          {[
            { label: "Overdue / immediate", data: summary.bucketSummaries.overdue, isOverdue: true },
            { label: "Next 1–7 days", data: summary.bucketSummaries.days1To7 },
            { label: "8–30 days", data: summary.bucketSummaries.days8To30 },
            { label: "31–60 days", data: summary.bucketSummaries.days31To60 },
            { label: "61–90 days", data: summary.bucketSummaries.days61To90 },
          ].map((b) => (
            <div
              key={b.label}
              className={`rounded-lg border p-3 ${
                b.isOverdue && (b.data.inflowsMinor > 0 || b.data.outflowsMinor > 0)
                  ? "border-border bg-warning/10 shadow-[inset_3px_0_0_var(--warning)]"
                  : "border-border bg-surface-raised"
              }`}
            >
              <div className="text-[11px] font-semibold text-muted-foreground uppercase">{b.label}</div>
              <div className="mt-1 text-xs text-success font-medium">
                +{formatMoney(b.data.inflowsMinor, currency)}
              </div>
              <div className="text-xs text-danger font-medium">
                {formatMoney(-b.data.outflowsMinor, currency)}
              </div>
              <div className="mt-1 border-t border-border pt-1 text-xs font-bold">
                Net:{" "}
                <span className={b.data.netMinor >= 0 ? "text-success" : "text-danger"}>
                  {b.data.netMinor > 0 ? "+" : ""}{formatMoney(b.data.netMinor, currency)}
                </span>
              </div>
            </div>
          ))}
        </div>
      </div>

      {/* Tabs Navigation */}
      <TabNav
        ariaLabel="Forecast views"
        active={activeTab}
        onSelect={(key) => setActiveTab(key as typeof activeTab)}
        itemClassName="text-sm"
        items={[
          { key: "timeline", label: <><Calendar className="size-4" /><span>By day</span><span className="ml-1 rounded-full bg-surface-raised px-2 py-0.5 text-xs font-normal">{dailyLedger.length} days</span></> },
          { key: "inflows", label: <><ArrowDownRight className="size-4 text-success" /><span>Money in</span><span className="ml-1 rounded-full bg-success/10 px-2 py-0.5 text-xs text-success font-medium">{inflows.length}</span></> },
          { key: "outflows", label: <><ArrowUpRight className="size-4 text-danger" /><span>Money out</span><span className="ml-1 rounded-full bg-danger/10 px-2 py-0.5 text-xs text-danger font-medium">{outflows.length}</span></> },
          { key: "accounts", label: <><Landmark className="size-4 text-primary" /><span>Bank and cash accounts</span><span className="ml-1 rounded-full bg-surface-raised px-2 py-0.5 text-xs font-normal">{accounts.length}</span></> },
        ]}
      />

      {/* Tab 1: Daily Forecast Ledger */}
      {activeTab === "timeline" && (
        <div className="data-panel overflow-x-auto">
          <table className="data-table min-w-table-xl">
            <thead>
              <tr>
                <th>Date</th>
                <th>Timeline</th>
                <th className="text-right!">Opening cash</th>
                <th className="text-right!">Inflows</th>
                <th className="text-right!">Outflows</th>
                <th className="text-right!">Net change</th>
                <th className="text-right!">Closing cash</th>
                <th className="text-center!">Status</th>
              </tr>
            </thead>
            <tbody>
              {dailyLedger.map((d) => (
                <tr
                  key={d.date}
                  className={
                    d.isDeficit
                      ? "bg-danger/10 font-medium"
                      : d.isToday
                      ? "bg-primary/5 font-medium"
                      : undefined
                  }
                >
                  <td className="font-medium">
                    {formatDate(d.date)}
                    {d.isToday && (
                      <Badge tone="info" className="ml-2">
                        Today
                      </Badge>
                    )}
                  </td>
                  <td className="text-xs text-muted-foreground">
                    {d.isToday ? "Immediate / overdue" : `+${d.dayOffset} day${d.dayOffset === 1 ? "" : "s"}`}
                  </td>
                  <td className="money text-right">
                    {formatMoney(d.openingBalanceMinor, currency)}
                  </td>
                  <td className="money text-right text-success">
                    {d.inflowsMinor > 0 ? (
                      <span>+{formatMoney(d.inflowsMinor, currency)} <span className="text-[10px] text-muted-foreground">({d.inflowCount})</span></span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="money text-right text-danger">
                    {d.outflowsMinor > 0 ? (
                      <span>-{formatMoney(d.outflowsMinor, currency)} <span className="text-[10px] text-muted-foreground">({d.outflowCount})</span></span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className="money text-right font-medium">
                    {d.netChangeMinor !== 0 ? (
                      <span className={d.netChangeMinor > 0 ? "text-success" : "text-danger"}>
                        {d.netChangeMinor > 0 ? "+" : ""}{formatMoney(d.netChangeMinor, currency)}
                      </span>
                    ) : (
                      "-"
                    )}
                  </td>
                  <td className={`money text-right font-bold ${
                    d.closingBalanceMinor < 0 ? "text-danger" : "text-foreground"
                  }`}>
                    {formatMoney(d.closingBalanceMinor, currency)}
                  </td>
                  <td className="text-center">
                    {d.isDeficit ? (
                      <Badge tone="danger" className="gap-1">
                        <AlertTriangle className="size-3" /> Deficit
                      </Badge>
                    ) : (
                      <Badge tone="success" className="gap-1">
                        <CheckCircle2 className="size-3" /> Safe
                      </Badge>
                    )}
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      )}

      {/* Tab 2: Expected Inflows */}
      {activeTab === "inflows" && (
        <div className="data-panel">
          {inflows.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              No outstanding receivables invoices found.
            </div>
          ) : (
            <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl">
              <thead>
                <tr>
                  <th>Customer</th>
                  <th>Invoice #</th>
                  <th>Invoice date</th>
                  <th>Due date</th>
                  <th>Bucket / days</th>
                  <th className="text-right!">Open amount</th>
                  <th className="text-right!">Base open ({currency})</th>
                </tr>
              </thead>
              <tbody>
                {inflowsPage.rows.map((item) => (
                  <tr key={item.documentId}>
                    <td>
                      <Link
                        href={item.href ?? `/b/${businessId}/customers/${item.customerId}`}
                        className="font-medium text-primary hover:underline"
                      >
                        {item.customerName}
                      </Link>
                    </td>
                    <td>
                      <Link
                        href={`/b/${businessId}/sales/invoices/${item.documentId}`}
                        className="tabular font-medium text-primary hover:underline"
                      >
                        {item.documentNumber}
                      </Link>
                    </td>
                    <td className="text-xs text-muted-foreground">{formatDate(item.invoiceDate)}</td>
                    <td className="text-xs font-medium">{formatDate(item.dueDate)}</td>
                    <td>
                      {item.isOverdue ? (
                        <Badge tone="warning">
                          Overdue ({Math.abs(item.daysFromAsOf)}d)
                        </Badge>
                      ) : (
                        <span className="inline-flex items-center rounded-md bg-surface-raised px-2 py-0.5 text-xs text-muted-foreground">
                          In {item.daysFromAsOf}d ({item.ageBucket})
                        </span>
                      )}
                    </td>
                    <td className="money text-right">
                      {formatMoney(item.foreignOpenMinor, item.currencyCode)}
                    </td>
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

      {/* Tab 3: Expected Outflows */}
      {activeTab === "outflows" && (
        <div className="data-panel">
          {outflows.length === 0 ? (
            <div className="py-12 text-center text-sm text-muted-foreground">
              Nothing to pay.
            </div>
          ) : (
            <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl">
              <thead>
                <tr>
                  <th>Paid to</th>
                  <th>Internal #</th>
                  <th>Supplier invoice no.</th>
                  <th>Due date</th>
                  <th>Bucket / days</th>
                  <th className="text-right!">Open amount</th>
                  <th className="text-right!">Base open ({currency})</th>
                </tr>
              </thead>
              <tbody>
                {outflowsPage.rows.map((item) => (
                  <tr key={item.documentId}>
                    <td>
                      <Link
                        href={item.href ?? `/b/${businessId}/suppliers/${item.supplierId}`}
                        className="font-medium text-primary hover:underline"
                      >
                        {item.supplierName}
                      </Link>
                    </td>
                    <td>
                      <Link
                        href={`/b/${businessId}/purchases/invoices/${item.documentId}`}
                        className="tabular font-medium text-primary hover:underline"
                      >
                        {item.documentNumber}
                      </Link>
                    </td>
                    <td className="text-xs text-muted-foreground">{item.supplierInvoiceNumber || "-"}</td>
                    <td className="text-xs font-medium">{formatDate(item.dueDate)}</td>
                    <td>
                      {item.isOverdue ? (
                        <Badge tone="danger">
                          Overdue ({Math.abs(item.daysFromAsOf)}d)
                        </Badge>
                      ) : (
                        <span className="inline-flex items-center rounded-md bg-surface-raised px-2 py-0.5 text-xs text-muted-foreground">
                          In {item.daysFromAsOf}d ({item.ageBucket})
                        </span>
                      )}
                    </td>
                    <td className="money text-right">
                      {formatMoney(item.foreignOpenMinor, item.currencyCode)}
                    </td>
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

      {/* Tab 4: Liquid Accounts */}
      {activeTab === "accounts" && (
        <div className="data-panel overflow-x-auto">
          <table className="data-table min-w-table-lg">
            <thead>
              <tr>
                <th>Account name</th>
                <th>Type</th>
                <th>Bank</th>
                <th>Account number</th>
                <th>Currency</th>
                <th className="text-right!">Current liquid balance ({currency})</th>
                <th className="text-right!">Share of cash</th>
              </tr>
            </thead>
            <tbody>
              {accounts.map((acc) => {
                const sharePercent =
                  summary.startingCashMinor > 0
                    ? Math.max(0, Math.round((acc.balance_minor / summary.startingCashMinor) * 100))
                    : 0;

                return (
                  <tr key={acc.id}>
                    <td className="font-semibold text-foreground">{acc.name}</td>
                    <td>
                      <span className="inline-flex items-center rounded-md bg-surface-raised px-2 py-0.5 text-xs font-medium capitalize text-muted-foreground">
                        {acc.subtype}
                      </span>
                    </td>
                    <td className="text-xs text-muted-foreground">{acc.bank_name || "-"}</td>
                    <td className="font-mono text-xs text-muted-foreground">{acc.account_number_masked || "-"}</td>
                    <td className="text-xs">{acc.currency_code}</td>
                    <td className="money text-right font-bold">
                      {formatMoney(acc.balance_minor, currency)}
                    </td>
                    <td className="text-right text-xs text-muted-foreground">
                      {sharePercent}%
                    </td>
                  </tr>
                );
              })}
            </tbody>
            <tfoot>
              <tr className="border-t border-border-strong bg-surface font-semibold">
                <td colSpan={5} className="h-11 px-3">
                  Total liquid cash reserves
                </td>
                <td className="money h-11 px-3 text-right font-bold text-foreground">
                  {formatMoney(summary.startingCashMinor, currency)}
                </td>
                <td className="h-11 px-3 text-right text-xs">100%</td>
              </tr>
            </tfoot>
          </table>
        </div>
      )}
    </div>
  );
}
