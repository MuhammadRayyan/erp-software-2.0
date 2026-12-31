import { showsOtherCurrencies } from "@/modules/currency/exchange-rate";
import { Fragment } from "react";
import { ReportDate, ReportFilterBar } from "@/components/reports/report-filter-bar";
import { EmptyState } from "@/components/empty-state";
import Link from "@/components/ui/link";
import { Badge } from "@/components/ui/badge";
import { OpenableLink } from "@/components/reports/openable-link";
import { formatDate, formatMoney } from "@/core/format";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { ownPurchaseNumber, purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { AGING_SIDES, agingBucketLabel, agingBucketOrder, agingByParty, CREDIT_LABELS, type AgingReport, type AgingRow } from "./aging-service";
import { ListPagination } from "@/components/list-pagination";
import { pageGroups, REPORT_PAGE_SIZE } from "@/lib/page-rows";

const SOURCE_TYPES: Record<Exclude<AgingRow["document_kind"], "invoice">, string> = {
  receipt: "receipt",
  credit_note: "sales_credit_note",
  payment: "supplier_payment",
  debit_note: "debit_note",
};

export function AgingReportView({
  businessId,
  userId,
  side,
  report,
  baseCurrency,
  minorUnits,
  query,
  changedRevaluations,
}: {
  businessId: string;
  userId: string;
  side: "receivable" | "payable";
  report: AgingReport;
  baseCurrency: string;
  minorUnits: Map<string, number>;
  /** The address: which page of the documents to show. */
  query: { asOf?: string; page?: string; pageSize?: string };
  /** Revaluations in the check whose day has changed since; null for somebody who may not open them. */
  changedRevaluations: ReadonlySet<string> | null;
}) {
  const words = AGING_SIDES[side];
  const partyPath = side === "receivable" ? "customers" : "suppliers";
  const statementPath = side === "receivable" ? "customer-statement?customerId=" : "supplier-statement?supplierId=";
  const invoiceSource = side === "receivable" ? "sales_invoice" : "purchase_invoice";
  const links = openableLinks(businessId, userId);
  const { tieOut } = report;
  const tiedOut = tieOut.differenceMinor === 0;
  const { parties, owedMinor, creditsMinor } = agingByParty(report.rows);
  const { groups, info, searchParams: pageParams } = pageGroups(parties, (party) => party.rows, query);
  const money = (minor: number) => formatMoney(minor, baseCurrency);
  // All in the base currency: one amount says it.
  const twoAmounts = showsOtherCurrencies(businessId, userId) || report.rows.some((row) => row.currency_code !== baseCurrency);
  const total = (label: string, minor: number, className = "") => (
    <tr className={`bg-surface font-semibold ${className}`}>
      <td className="h-11 px-3" colSpan={2}>{label}</td>
      <td className="max-sm:hidden" colSpan={twoAmounts ? 2 : 1} />
      <td className="money h-11 px-3 text-right">{money(minor)}</td>
    </tr>
  );

  return (
    <>
      <ReportFilterBar>
        <ReportDate label="As of" name="asOf" value={report.asOfDate} />
      </ReportFilterBar>

      <div className="mb-3 grid grid-cols-2 gap-2 sm:grid-cols-3 lg:grid-cols-6">
        {agingBucketOrder.map((bucket) => (
          <div key={bucket} className="rounded-lg border border-border bg-surface-raised px-3 py-2">
            <p className="text-xs text-muted-foreground">{agingBucketLabel(bucket)}</p>
            <p className="money mt-0.5 text-sm font-semibold">{money(report.bucketTotals[bucket])}</p>
          </div>
        ))}
      </div>

      {groups.length ? (
        <div className="data-panel">
          <div className="overflow-x-auto">
          <table className="data-table min-w-table-md">
            <thead>
              <tr>
                <th>{words.party}</th>
                <th>Due</th>
                <th className="max-sm:hidden">Age</th>
                {twoAmounts && <th className="text-right! max-sm:hidden">Balance due</th>}
                <th className="text-right!">{twoAmounts ? `In ${baseCurrency}` : "Balance due"}</th>
              </tr>
            </thead>
            <tbody>
              {groups.map(({ group: party, rows }) => (
                <Fragment key={party.id}>
                  <tr className="bg-surface-muted font-semibold">
                    <td colSpan={2}>
                      <OpenableLink href={links.page(`${partyPath}/${party.id}`)}>{party.name}</OpenableLink>
                      <Link href={`/b/${businessId}/reports/${statementPath}${party.id}`} className="ml-2 text-xs font-normal text-muted-foreground hover:text-foreground hover:underline">Statement</Link>
                    </td>
                    <td className="max-sm:hidden" colSpan={twoAmounts ? 2 : 1} />
                    <td className="money text-right">{money(party.totalMinor)}</td>
                  </tr>
                  {rows.map((row) => {
                    const invoice = row.document_kind === "invoice";
                    const name = { supplierInvoiceNumber: row.supplier_number, internalNumber: row.document_number };
                    const own = ownPurchaseNumber(name);
                    return (
                      <tr key={`${row.document_kind}-${row.document_id}`}>
                        <td className="tabular pl-6!">
                          <OpenableLink href={links.source(row.document_kind === "invoice" ? invoiceSource : SOURCE_TYPES[row.document_kind], row.document_id)} className="font-medium">{purchaseDocumentName(name)}</OpenableLink>
                          {own && <span className="ml-2 text-xs text-muted-foreground">{own}</span>}
                          {row.age_bucket === "Credit" && <span className="ml-2 text-xs text-muted-foreground">{CREDIT_LABELS[row.document_kind]}</span>}
                        </td>
                        <td>{invoice ? formatDate(row.due_date) : "—"}</td>
                        <td className="max-sm:hidden">{row.age_bucket === "Credit" ? "—" : agingBucketLabel(row.age_bucket)}</td>
                        {twoAmounts && <td className="money text-right max-sm:hidden">{formatMoney(row.foreign_open_minor, row.currency_code, minorUnits.get(row.currency_code) ?? 2)}</td>}
                        <td className="money text-right">{money(row.base_carrying_minor)}</td>
                      </tr>
                    );
                  })}
                </Fragment>
              ))}
            </tbody>
            <tfoot>
              {/* The balance sheet shows the two sides apart. */}
              {creditsMinor !== 0 && total(words.owed, owedMinor, "border-t border-border-strong")}
              {creditsMinor !== 0 && total(words.credits, creditsMinor)}
              {total("Total", tieOut.subledgerMinor, creditsMinor ? "" : "border-t border-border-strong")}
            </tfoot>
          </table>
          </div>
          {info.total > info.pageSize && (
            <ListPagination pathname={`/b/${businessId}/reports/accounts-${side}`} searchParams={pageParams} info={info} defaultPageSize={REPORT_PAGE_SIZE} />
          )}
        </div>
      ) : (
        <EmptyState title={side === "receivable" ? "No customer owes you anything" : "Nothing to pay"} />
      )}

      <section className="mt-4" aria-label="Check against the ledger">
        <div className={`data-panel overflow-x-auto ${tiedOut ? "" : "shadow-[inset_3px_0_0_var(--danger)]"}`}>
          <table className="data-table min-w-table-md">
            <thead>
              <tr>
                <th>Check against the ledger at {formatDate(report.asOfDate)}</th>
                <th className="text-right!">Amount</th>
              </tr>
            </thead>
            <tbody>
              <tr>
                <td>Total of this report</td>
                <td className="money text-right">{money(tieOut.subledgerMinor)}</td>
              </tr>
              {tieOut.revaluations.map((run) => (
                <tr key={run.id}>
                  <td>
                    <OpenableLink href={links.page(`accounting/fx-revaluation?run=${run.id}`)}>FX revaluation {run.number}</OpenableLink>
                    {changedRevaluations?.has(run.id) && <Badge tone="warning" className="ml-2">Changed since: do it again</Badge>}
                  </td>
                  <td className="money text-right">{money(run.amountMinor)}</td>
                </tr>
              ))}
              <tr>
                <td>
                  {tieOut.controlAccountId ? (
                    <Link
                      href={`/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(tieOut.controlAccountId)}&dateTo=${encodeURIComponent(report.asOfDate)}`}
                      className="text-primary hover:underline"
                    >
                      Ledger balance · {tieOut.controlAccountName}
                    </Link>
                  ) : (
                    "Ledger balance (no account set)"
                  )}
                </td>
                <td className="money text-right">{money(tieOut.glMinor)}</td>
              </tr>
              <tr className={tiedOut ? "font-semibold" : "bg-danger/10 font-semibold text-danger"}>
                <td>
                  <span className="mr-2">Difference</span>
                  <Badge tone={tiedOut ? "success" : "danger"}>{tiedOut ? "Matches" : "Does not match"}</Badge>
                </td>
                <td className="money text-right">{money(tieOut.differenceMinor)}</td>
              </tr>
            </tbody>
          </table>
        </div>
        {!tiedOut && (
          <p className="mt-2 text-xs text-muted-foreground">
            A difference usually comes from journal entries or opening balances recorded straight to this account rather than through invoices and payments.
          </p>
        )}
      </section>
    </>
  );
}
