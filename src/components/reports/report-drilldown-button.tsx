"use client";

import { useState } from "react";
import Link from "@/components/ui/link";
import { ArrowUpRight, LoaderCircle, Search } from "lucide-react";
import { Button } from "@/components/ui/button";
import {
  DialogContent,
  DialogDescription,
  DialogRoot,
  DialogTitle,
} from "@/components/ui/dialog";
import { formatDate, formatMoney } from "@/core/format";
import type { DrilldownParams, DrilldownResult } from "@/modules/reports/drilldown-service";
import { Callout } from "@/components/ui/callout";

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

  const [firstColumn, secondColumn, lastColumn] = result?.amountColumns ?? (query.kind === "vat_bucket" ? ["Net", "VAT", "Net"] : ["Debit", "Credit", "Net"]);

  const showContact = Boolean(result?.rows.some((row) => row.partyOrAccount));

  return (
    <>
      <button
        type="button"
        onClick={handleOpen}
        title={title ?? "Click to drill down to underlying transactions"}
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
              <div className="data-panel overflow-x-auto">
                <table className="data-table min-w-table-lg">
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Document</th>
                      <th>Type</th>
                      {showContact ? <th>{result.partyColumn ?? "Contact / reference"}</th> : null}
                      <th>Description</th>
                      {result.oneAmount ? null : <><th className="text-right!">{firstColumn}</th><th className="text-right!">{secondColumn}</th></>}
                      <th className="text-right!">{result.oneAmount ? "Amount" : lastColumn}</th>
                    </tr>
                  </thead>
                  <tbody>
                    {result.rows.map((row) => (
                      <tr key={row.id}>
                        <td className="whitespace-nowrap">{formatDate(row.date)}</td>
                        <td className="whitespace-nowrap">
                          {row.sourceHref ? (
                            <Link
                              href={row.sourceHref}
                              onClick={() => setOpen(false)}
                              className="tabular font-medium text-primary hover:underline inline-flex items-center gap-1"
                            >
                              {row.documentNumber}
                              <ArrowUpRight className="size-3" />
                            </Link>
                          ) : row.journalHref ? (
                            <Link
                              href={row.journalHref}
                              onClick={() => setOpen(false)}
                              className="tabular font-medium text-primary hover:underline"
                            >
                              {row.documentNumber}
                            </Link>
                          ) : (
                            <span className="tabular font-medium">{row.documentNumber}</span>
                          )}
                        </td>
                        <td className="text-xs text-muted-foreground whitespace-nowrap">{row.sourceLabel}</td>
                        {showContact ? <td className="max-w-[140px] truncate text-xs">{row.partyOrAccount}</td> : null}
                        <td className="max-w-[200px] truncate text-xs text-muted-foreground">{row.description}</td>
                        {result.oneAmount ? null : <>
                          <td className="money text-right">{row.debitMinor ? formatMoney(row.debitMinor, currency) : "—"}</td>
                          <td className="money text-right">{row.creditMinor ? formatMoney(row.creditMinor, currency) : "—"}</td>
                        </>}
                        <td className="money text-right font-medium">
                          {formatMoney(row.netMinor, currency)}
                        </td>
                      </tr>
                    ))}
                  </tbody>
                  <tfoot>
                    <tr className="border-t border-border-strong bg-surface font-semibold">
                      <td colSpan={(result.amountColumns || result.oneAmount ? 4 : 6) + (showContact ? 1 : 0)} className="px-3 py-2 text-right">Total</td>
                      {result.amountColumns ? [firstColumn, secondColumn].map((column, index) => (
                        <td key={column} className="money px-3 py-2 text-right">
                          {formatMoney(result.rows.reduce((sum, row) => sum + (index ? row.creditMinor : row.debitMinor), 0), currency)}
                        </td>
                      )) : null}
                      <td className="money px-3 py-2 text-right">
                        {formatMoney(result.totalNetMinor, currency)}
                      </td>
                    </tr>
                  </tfoot>
                </table>
              </div>
            ) : (
              <div className="rounded-lg border border-border bg-surface py-10 text-center">
                <Search className="mx-auto mb-2 size-6 text-muted-foreground/60" />
                <p className="font-medium">No transactions found</p>
                <p className="mt-1 text-sm text-muted-foreground">Nothing was recorded for this account in this period.</p>
              </div>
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
