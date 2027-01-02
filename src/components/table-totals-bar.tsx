"use client";

import type { ReactNode } from "react";
import { cn } from "@/lib/cn";
import { countLabel, formatMoney } from "@/core/format";
import { SMALLEST_PAGE } from "@/components/list-pagination";

export interface MultiCurrencyTotal {
  currency: string;
  total: number;
  minorUnit: number;
}

/**
 * Aggregates an array of amount records grouped by currency code.
 */
export function formatMultiCurrencyTotals(
  items: { amount: number; currency: string; minorUnit?: number }[]
): MultiCurrencyTotal[] {
  const map = new Map<string, { total: number; minorUnit: number }>();
  for (const item of items) {
    const cur = (item.currency || "AED").toUpperCase();
    const existing = map.get(cur);
    if (existing) {
      existing.total += item.amount;
    } else {
      map.set(cur, { total: item.amount, minorUnit: item.minorUnit ?? 2 });
    }
  }
  return Array.from(map.entries()).map(([currency, data]) => ({
    currency,
    total: data.total,
    minorUnit: data.minorUnit,
  }));
}

/**
 * Returns a human-friendly string formatted currency sum, e.g. "AED 1,500.00"
 * or "AED 1,500.00 + USD 200.00" if multi-currency.
 */
export function renderMultiCurrencyString(
  items: { amount: number; currency: string; minorUnit?: number }[]
): string {
  const totals = formatMultiCurrencyTotals(items);
  if (totals.length === 0) return "—";
  return totals.map((t) => formatMoney(t.total, t.currency, t.minorUnit)).join(" + ");
}

export interface TableTotalMetric {
  label: string;
  value: ReactNode;
  tone?: "default" | "primary" | "warning" | "danger" | "success";
}

/** "orders" → "order", "entries" → "entry". */
const singular = (plural: string) => plural.replace(/ies$/, "y").replace(/s$/, "");

/**
 * The line under a list: how many rows it has and what they come to. With more
 * than one page the pages below count the rows, so the number is not said twice.
 */
export function TableTotalsBar({
  count,
  itemLabel = "items",
  metrics = [],
  paged = true,
  className,
}: {
  /** Rows that match the filters, on all pages. */
  count: number;
  /** What they are, in the plural. */
  itemLabel?: string;
  metrics?: TableTotalMetric[];
  /** `false`: a list without pages under it always says its count here. */
  paged?: boolean;
  className?: string;
}) {
  const showCount = !paged || count <= SMALLEST_PAGE;
  if (!showCount && metrics.length === 0) return null;
  return (
    <div
      className={cn(
        "flex flex-wrap items-center justify-between gap-x-6 gap-y-1.5 border-t border-border bg-surface-muted/30 px-4 py-2.5 text-xs text-muted-foreground sm:px-6",
        className
      )}
      aria-label="Table totals and summary"
    >
      {showCount && <span className="font-medium tabular">{countLabel(count, singular(itemLabel), itemLabel)}</span>}

      {metrics.length > 0 && (
        <div className="ml-auto flex flex-wrap items-center gap-x-6 gap-y-1.5">
          {metrics.map((metric, idx) => (
            <div key={idx} className="flex items-center gap-1.5">
              <span className="text-muted-foreground">{metric.label}:</span>
              <span
                className={cn(
                  "font-semibold tabular text-foreground",
                  metric.tone === "primary" && "text-primary font-bold",
                  metric.tone === "danger" && "text-danger font-bold",
                  metric.tone === "warning" && "text-warning",
                  metric.tone === "success" && "text-success font-bold"
                )}
              >
                {metric.value}
              </span>
            </div>
          ))}
        </div>
      )}
    </div>
  );
}
