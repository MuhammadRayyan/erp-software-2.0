"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { ArrowUpRight, LoaderCircle } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogRoot,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDate, formatMoney } from "@/core/format";
import { useRowsPage } from "@/hooks/use-rows-page";
import type { DrilldownParams, DrilldownResult } from "@/modules/reports/drilldown-service";
import { Callout } from "@/components/ui/callout";

/** The entries behind an amount: document, who, what and how much. Long lists come in pages, the totals are of all. */
function DrilldownTable({ result, currency, onLeave }: { result: DrilldownResult; currency: string; onLeave: () => void }) {
  const { rows, pager } = useRowsPage(result.rows);
  // One customer's documents: the title names him.
  const showName = result.rows.some((row) => row.name && row.name !== result.title);
  const last = result.columns.length - 1;
  const total = (key: DrilldownResult["columns"][number]["key"]) =>
    (key === "balanceMinor" ? result.rows.at(-1)?.balanceMinor ?? 0 : result.rows.reduce((sum, row) => sum + (row[key] ?? 0), 0));
  return (
    <div className="data-panel">
      <div className="overflow-x-auto">
        <table className="data-table min-w-table-md">
          <thead>
            <tr>
              <th>Date</th>
              <th>Document</th>
              {showName && <th className="max-sm:hidden">{result.nameTitle ?? "Name"}</th>}
              <th className="max-sm:hidden">Description</th>
              {result.columns.map(({ title }, index) => <th key={title} className={index === last ? "text-right!" : "text-right! max-sm:hidden"}>{title}</th>)}
            </tr>
          </thead>
          <tbody>
            {rows.map((row) => {
              const words = [row.sourceLabel, row.description].filter(Boolean).join(" · ");
              return (
                <tr key={row.id}>
                  <td className="sm:whitespace-nowrap">{formatDate(row.date)}</td>
                  <td className="tabular whitespace-nowrap">
                    {row.href ? <Link href={row.href} onClick={onLeave} className="font-medium text-primary hover:underline">{row.documentNumber}</Link> : <span className="font-medium">{row.documentNumber}</span>}
                    <span className="block whitespace-normal text-muted-foreground sm:hidden">{row.name || words}</span>
                  </td>
                  {showName && <td className="max-w-44 truncate max-sm:hidden" title={row.name}>{row.name}</td>}
                  <td className="max-w-56 truncate text-muted-foreground max-sm:hidden" title={words}>{words}</td>
                  {result.columns.map(({ title, key }, index) => (
                    <td key={title} className={`money text-right ${index === last ? "font-medium" : "max-sm:hidden"}`}>
                      {index === last || row[key] ? formatMoney(row[key], currency) : "—"}
                    </td>
                  ))}
                </tr>
              );
            })}
          </tbody>
          <tfoot>
            <tr className="border-t border-border-strong bg-surface font-semibold">
              <td className="px-3 py-2 sm:hidden" colSpan={2}>Total</td>
              <td className="px-3 py-2 max-sm:hidden" colSpan={showName ? 4 : 3}>Total</td>
              {result.columns.map(({ title, key }, index) => <td key={title} className={`money px-3 py-2 text-right ${index === last ? "" : "max-sm:hidden"}`}>{formatMoney(total(key), currency)}</td>)}
            </tr>
          </tfoot>
        </table>
      </div>
      {pager}
    </div>
  );
}

export function ReportDrilldownButton({
  businessId,
  currency,
  label,
  query,
  className,
  title,
}: {
  businessId: string;
  currency: string;
  label: string;
  query: DrilldownParams;
  className?: string;
  title?: string;
}) {
  const [open, setOpen] = useState(false);
  const [loading, setLoading] = useState(false);
  const [error, setError] = useState("");
  const [result, setResult] = useState<DrilldownResult | null>(null);

  async function handleOpen() {
    setOpen(true);
    setLoading(true);
    setError("");
    try {
      const qs = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => Boolean(entry[1])));
      const res = await fetch(`/api/businesses/${businessId}/reports/drilldown?${qs.toString()}`);
      const payload = (await res.json()) as { data?: DrilldownResult; error?: string };
      if (!res.ok || payload.error || !payload.data) {
        setError(payload.error || "Could not load transactions.");
      } else {
        setResult(payload.data);
      }
    } catch {
      setError("Could not load transactions. Try again.");
    } finally {
      setLoading(false);
    }
  }

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        title={title}
        className={
          className ??
          "tabular font-medium text-primary hover:underline cursor-pointer inline-flex items-center gap-1"
        }
      >
        {label}
      </button>

      <DialogRoot open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-4xl max-h-[85vh] flex flex-col" {...(result?.subtitle ? {} : { "aria-describedby": undefined })}>
          <DialogTitle>{result?.title ?? "Transactions"}</DialogTitle>
          {result?.subtitle ? <DialogDescription>{result.subtitle}</DialogDescription> : null}

          <div className="mt-4 flex-1 overflow-y-auto">
            {loading ? (
              <div className="flex items-center justify-center gap-2 py-12 text-sm text-muted-foreground">
                <LoaderCircle className="size-4 animate-spin" /> Loading transactions…
              </div>
            ) : error ? (
              <Callout tone="danger" role="alert" className="text-danger">
                {error}
              </Callout>
            ) : result && result.rows.length > 0 ? (
              <DrilldownTable result={result} currency={currency} onLeave={() => setOpen(false)} />
            ) : (
              <p className="py-10 text-center font-medium">Nothing in this period</p>
            )}
          </div>

          <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-border pt-3">
            {result?.fullReportHref ? (
              <Button asChild variant="secondary" size="sm">
                <Link href={result.fullReportHref} onClick={() => setOpen(false)}>
                  {result.fullReportLabel}
                  <ArrowUpRight className="size-3.5" />
                </Link>
              </Button>
            ) : <span />}
            <Button press variant="ghost" size="sm" onClick={() => setOpen(false)}>
              Close
            </Button>
          </div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}
