import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { notFound } from "next/navigation";
import { requireModule } from "@/core/permissions/require-module";
import { countLabel, formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { getSupplier } from "@/modules/suppliers/supplier-service";
import { getSupplierStatement, getSupplierAging } from "@/modules/reports/supplier-statement-service";
import { StatementAgingBar } from "@/modules/reports/statement-aging-bar";
import { statementAgings, statementTotalsByCurrency } from "@/modules/reports/statement-summary";
import { ListDateFilter, STATEMENT_DATE_PRESETS } from "@/components/list-date-filter";
import { FileText } from "lucide-react";
import { Button } from "@/components/ui/button";
import { BackLink } from "@/components/back-link";

const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

export default async function SupplierStatementPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string; supplierId: string }>;
  searchParams: Promise<{ from?: string; to?: string; currency?: string }>;
}) {
  const { businessId, supplierId } = await params;
  const sp = await searchParams;
  const from = sp.from && DATE_REGEX.test(sp.from) ? sp.from : undefined;
  const to = sp.to && DATE_REGEX.test(sp.to) ? sp.to : undefined;

  const { user } = await requireModule(businessId, "purchases");
  const supplier = getSupplier(businessId, user.id, supplierId);
  if (!supplier) notFound();

  const rows = getSupplierStatement(businessId, user.id, supplierId, {
    fromDate: from,
    toDate: to,
    currencyCode: sp.currency,
  });

  const asOfDate = to || getBusinessTodayIso();
  // One total and one aging per currency: amounts in different currencies are never added.
  const totals = statementTotalsByCurrency(rows);
  const agings = statementAgings(totals, (code) => getSupplierAging(businessId, user.id, supplierId, asOfDate, code), sp.currency);

  const searchParamsUrl = new URLSearchParams();
  if (from) searchParamsUrl.set("from", from);
  if (to) searchParamsUrl.set("to", to);
  if (sp.currency) searchParamsUrl.set("currency", sp.currency);

  const pdfHref = `/api/businesses/${businessId}/suppliers/${supplierId}/statement/pdf${
    searchParamsUrl.toString() ? `?${searchParamsUrl.toString()}` : ""
  }`;

  return (
    <div className="page-container space-y-6">
      <BackLink href={`/b/${businessId}/suppliers/${supplierId}`}>{supplier.name}</BackLink>

      <PageHeader title="Supplier statement" description={supplier.name}>
        <div className="flex gap-2 print:hidden">
          <Button permission={"export"} asChild variant="primary">
            <Link href={pdfHref} target="_blank">
              <FileText className="size-4 mr-1.5" /> Export PDF
            </Link>
          </Button>
        </div>
      </PageHeader>

      {/* Aging Analysis Bar */}
      {agings.map((aging) => (
        <StatementAgingBar key={aging.currencyCode} aging={aging} partyType="supplier" showCurrency={agings.length > 1} />
      ))}

      {/* Date-Range Filter and Movements Table */}
      <div className="data-panel overflow-hidden">
        <ListDateFilter
          pathname={`/b/${businessId}/suppliers/${supplierId}/statement`}
          searchParams={searchParamsUrl}
          initialFrom={from ?? ""}
          initialTo={to ?? ""}
          fromLabel="Period from"
          toLabel="Period to"
          presets={STATEMENT_DATE_PRESETS}
        />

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
                  <th className="text-right!">Payable balance</th>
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
                    <td className="money text-right">
                      {row.debit_minor ? formatMoney(row.debit_minor, row.currency_code) : "—"}
                    </td>
                    <td className="money text-right">
                      {row.credit_minor ? formatMoney(row.credit_minor, row.currency_code) : "—"}
                    </td>
                    <td className="money text-right font-medium">
                      {formatMoney(row.balanceMinor, row.currency_code)}
                    </td>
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
                    <td className="money text-right font-bold text-primary">
                      {formatMoney(total.balanceMinor, total.currencyCode)}
                    </td>
                  </tr>
                ))}
              </tfoot>
            </table>
          </div>
        ) : (
          <div className="px-4 py-8 text-center">
            <p className="text-sm font-medium">No posted activity found</p>
            <p className="mt-1 text-sm text-muted-foreground">
              Try adjusting the date range filter or clear it to view all activity.
            </p>
          </div>
        )}
      </div>
    </div>
  );
}
