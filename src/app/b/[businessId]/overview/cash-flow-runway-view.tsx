"use client";

import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";
import { AlertTriangle, ArrowRight, TrendingDown, TrendingUp, Wallet } from "lucide-react";
import { countLabel, formatMoney } from "@/core/format";
import type { CashFlowForecastOverview } from "@/modules/reports/cash-flow-forecast-service";

/** Client-safe view of the 30-day cash runway summary rendered in Overview Charts. */
export function CashFlowRunwayView({
  businessId,
  currency,
  forecast,
}: {
  businessId: string;
  currency: string;
  forecast: CashFlowForecastOverview | null;
}) {
  if (!forecast) return null;

  const { summary, inflowCount, outflowCount } = forecast;
  const netIsPositive = summary.netCashFlowMinor >= 0;
  const hasDeficitRisk = summary.deficitDaysCount > 0 || summary.minimumProjectedCashMinor < 0;

  return (
    <section
      aria-label="Cash forecast, next 30 days"
      className="rounded-xl border border-border bg-surface p-5 shadow-sm mt-6"
    >
      <div className="flex flex-wrap items-center justify-between gap-3 border-b border-border pb-3.5">
        <div className="flex items-center gap-2">
          <span className="grid size-7 place-items-center rounded-lg bg-primary/10 text-primary">
            <Wallet className="size-4" />
          </span>
          <h2 className="text-base font-semibold">Cash forecast, next 30 days</h2>
        </div>
        <Link
          href={`/b/${businessId}/reports/cash-flow-forecast`}
          className="flex items-center gap-1 text-xs font-medium text-primary hover:underline"
        >
          Full 90-day forecast <ArrowRight className="size-3.5" />
        </Link>
      </div>

      {hasDeficitRisk && (
        <Callout tone="danger" icon={AlertTriangle} className="mt-3">
          <strong>Cash runs short:</strong> your cash is expected to drop to{" "}
          {formatMoney(summary.minimumProjectedCashMinor, currency)} within the next 30 days.
        </Callout>
      )}

      <div className="mt-4 grid gap-3 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-border/70 bg-surface-raised p-3.5">
          <span className="text-xs text-muted-foreground">Cash now</span>
          <p className="money mt-1 text-lg font-semibold">
            {formatMoney(summary.startingCashMinor, currency)}
          </p>
          <span className="text-[11px] text-muted-foreground">Cash &amp; bank accounts</span>
        </div>

        <div className="rounded-lg border border-border/70 bg-surface-raised p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Expected inflows (30d)</span>
            <TrendingUp className="size-3.5 text-success" />
          </div>
          <p className="money mt-1 text-lg font-semibold text-success">
            +{formatMoney(summary.totalInflowsMinor, currency)}
          </p>
          <span className="text-[11px] text-muted-foreground">
            {countLabel(inflowCount, "receipt")} due
          </span>
        </div>

        <div className="rounded-lg border border-border/70 bg-surface-raised p-3.5">
          <div className="flex items-center justify-between">
            <span className="text-xs text-muted-foreground">Expected outflows (30d)</span>
            <TrendingDown className="size-3.5 text-warning" />
          </div>
          <p className="money mt-1 text-lg font-semibold text-warning">
            {formatMoney(-summary.totalOutflowsMinor, currency)}
          </p>
          <span className="text-[11px] text-muted-foreground">
            {countLabel(outflowCount, "payment")} due
          </span>
        </div>

        <div className="rounded-lg border border-border/70 bg-surface-raised p-3.5">
          <span className="text-xs text-muted-foreground">Projected position (day 30)</span>
          <p
            className={`money mt-1 text-lg font-semibold ${
              summary.projectedClosingCashMinor < 0
                ? "text-danger"
                : "text-foreground"
            }`}
          >
            {formatMoney(summary.projectedClosingCashMinor, currency)}
          </p>
          <span
            className={`text-[11px] font-medium ${
              netIsPositive
                ? "text-success"
                : "text-warning"
            }`}
          >
            {netIsPositive ? "Net positive +" : "Net change "}
            {formatMoney(summary.netCashFlowMinor, currency)}
          </span>
        </div>
      </div>
    </section>
  );
}
