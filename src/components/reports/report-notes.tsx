import type { ReactNode } from "react";
import { EmptyState } from "@/components/empty-state";
import { countLabel } from "@/core/format";
import { cn } from "@/lib/cn";
import { datesReversed, FROM_AFTER_TO } from "@/modules/reports/report-periods";

/** Under a report that ends today: what is dated ahead. Nothing when there is none. */
export function LaterEntries({ count, className }: { count: number; className?: string }) {
  if (!count) return null;
  return <p className={cn("mt-2 text-xs text-muted-foreground", className)}>{countLabel(count, "later entry", "later entries")} not shown. Set an end date to include {count === 1 ? "it" : "them"}.</p>;
}

/** A report's tables, or why there are none: from a later day to an earlier one nothing can be counted. */
export function ReportBody({ query, children }: { query: Parameters<typeof datesReversed>[0]; children: ReactNode }) {
  return datesReversed(query) ? <div role="alert"><EmptyState title={FROM_AFTER_TO} /></div> : children;
}
