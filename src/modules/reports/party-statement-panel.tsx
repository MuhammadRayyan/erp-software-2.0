import Link from "@/components/ui/link";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { ListDateFilter, STATEMENT_DATE_PRESETS } from "@/components/list-date-filter";
import { countLabel, formatDate, formatMoney } from "@/core/format";
import { DATE_PATTERN } from "@/lib/params";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { getCustomerStatement } from "./customer-statement-service";
import { getSupplierStatement } from "./supplier-statement-service";
import { statementTotalsByCurrency } from "./statement-summary";

type Side = "customer" | "supplier";

/**
 * A customer's or supplier's statement: a period filter,
 * every posted movement with its running balance, and the PDF. It is the
 * Statement tab of the party page; `pageHref` is that tab's address, so the
 * period filter keeps the tab open.
 */
export function PartyStatementPanel({
  businessId,
  userId,
  side,
  partyId,
  pageHref,
  filters,
}: {
  businessId: string;
  userId: string;
  side: Side;
  partyId: string;
  /** The page this panel is on, with the query that opens it (e.g. `?tab=statement`). */
  pageHref: string;
  filters: { from?: string; to?: string; currency?: string };
}) {
  const from = typeof filters.from === "string" && DATE_PATTERN.test(filters.from) ? filters.from : undefined;
  const to = typeof filters.to === "string" && DATE_PATTERN.test(filters.to) ? filters.to : undefined;
  // A repeated ?currency= arrives as an array; only a single code is a filter.
  const currency = typeof filters.currency === "string" && filters.currency ? filters.currency : undefined;
  const options = { fromDate: from, toDate: to, currencyCode: currency };
  const rows = side === "customer"
    ? getCustomerStatement(businessId, userId, partyId, options)
    : getSupplierStatement(businessId, userId, partyId, options);

  // One total per currency: amounts in different currencies are never added.
  const totals = statementTotalsByCurrency(rows);

  const [pathname, pageQuery = ""] = pageHref.split("?");
  const filterParams = new URLSearchParams(pageQuery);
  const pdfParams = new URLSearchParams();
  if (from) { filterParams.set("from", from); pdfParams.set("from", from); }
  if (to) { filterParams.set("to", to); pdfParams.set("to", to); }
  if (currency) { filterParams.set("currency", currency); pdfParams.set("currency", currency); }
  const pdfQuery = pdfParams.toString();
  const pdfHref = `/api/businesses/${businessId}/${side === "customer" ? "customers" : "suppliers"}/${partyId}/statement/pdf${pdfQuery ? `?${pdfQuery}` : ""}`;

  return (
    <div className="space-y-5">
      <section aria-label="Statement" className="data-panel overflow-hidden">
        <div className="flex flex-wrap items-center border-b border-border bg-surface pr-3">
          <ListDateFilter
            className="flex-1 border-b-0"
            pathname={pathname}
            searchParams={filterParams}
            initialFrom={from ?? ""}
            initialTo={to ?? ""}
            fromLabel="Period from"
            toLabel="Period to"
            presets={STATEMENT_DATE_PRESETS}
          />
          <Button permission="export" asChild variant="secondary" size="sm" className="print:hidden">
            <Link href={pdfHref} target="_blank">
              <FileText className="size-4" /> PDF
            </Link>
          </Button>
        </div>

        {rows.length ? (
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl">
              <thead>
                <tr>
                  <th>Date</th>
                  <th>Type</th>
                  <th>Reference</th>
                  <th>Description</th>
                  <th className="text-right!">Debit</th>
                  <th className="text-right!">Credit</th>
                  <th className="text-right!">{side === "customer" ? "Running balance" : "Payable balance"}</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr
                    key={`${row.date}-${row.entry_number}-${row.source_type}`}
                    className={row.source_type === "opening_balance" ? "bg-surface-muted/40 font-medium italic" : undefined}
                  >
                    <td>{formatDate(row.date)}</td>
                    <td>{journalSourceLabel(row.source_type)}</td>
                    <td className="tabular">{row.reference ?? row.entry_number}</td>
                    <td className="text-muted-foreground">{row.description}</td>
                    <td className="money text-right">{row.debit_minor ? formatMoney(row.debit_minor, row.currency_code) : "—"}</td>
                    <td className="money text-right">{row.credit_minor ? formatMoney(row.credit_minor, row.currency_code) : "—"}</td>
                    <td className="money text-right font-medium">{formatMoney(row.balanceMinor, row.currency_code)}</td>
                  </tr>
                ))}
              </tbody>
              <tfoot>
                {totals.map((total, index) => (
                  <tr
                    key={total.currencyCode}
                    className={index === 0 ? "border-t-2 border-border bg-surface-muted/30 font-semibold" : "bg-surface-muted/30 font-semibold"}
                  >
                    <td colSpan={4} className="text-right">
                      {totals.length > 1 ? `Total in ${total.currencyCode}` : "Period total"} ({countLabel(total.transactionCount, "transaction")})
                    </td>
                    <td className="money text-right">{formatMoney(total.debitMinor, total.currencyCode)}</td>
                    <td className="money text-right">{formatMoney(total.creditMinor, total.currencyCode)}</td>
                    <td className="money text-right font-bold text-primary">{formatMoney(total.balanceMinor, total.currencyCode)}</td>
                  </tr>
                ))}
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium">No posted activity{from || to ? " in this period" : ""}</p>
          </div>
        )}
      </section>
    </div>
  );
}
