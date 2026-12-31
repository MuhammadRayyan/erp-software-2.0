import { openWithPeriod } from "@/modules/reports/report-start";
import { ReportFilter, ReportFilterBar } from "@/components/reports/report-filter-bar";
import { ReportPeriod } from "@/components/reports/report-period";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { formatDate, formatMoney } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { listBankAccounts } from "@/modules/banking/bank-account-service";
import { bankReportFilters, pageBankEntries } from "@/modules/banking/bank-entries";
import { EntryName, EntryStateBadge, EntryType } from "@/modules/banking/entry-cells";
import { countLaterEntries } from "@/modules/reports/later-entries";
import { LaterEntries, ReportBody } from "@/components/reports/report-notes";
import { Select } from "@/components/ui/select";

const SOURCE_OPTIONS = [
  { value: "", label: "All types" },
  { value: "receipt", label: "Receipts" },
  { value: "supplier_payment", label: "Payments" },
  { value: "customer_refund", label: "Customer refunds" },
  { value: "supplier_refund", label: "Supplier refunds" },
  { value: "salary_payment", label: "Salary payments" },
  { value: "employee_advance", label: "Employee advances" },
  { value: "employee_advance_repayment", label: "Advance repayments" },
  { value: "bank_transaction", label: "Bank transactions" },
  { value: "bank_transfer", label: "Transfers" },
];

const RECONCILED_OPTIONS = [
  { value: "", label: "All" },
  { value: "yes", label: "Yes" },
  { value: "no", label: "No" },
];
import { BackLink } from "@/components/back-link";
import { REPORT_PAGE_SIZE } from "@/lib/page-rows";
import { sanitizePageSize } from "@/lib/list-query-params";
import { parsePageParam } from "@/lib/params";
import { ListPagination } from "@/components/list-pagination";

export const metadata = { title: "Bank transactions" };

export default async function BankTransactionsReportPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "banking");
  openWithPeriod(access.business, user.id, "bank-transactions", query);

  const accounts = listBankAccounts(businessId, user.id);
  const several = !query.bankAccountId;
  const filters = bankReportFilters(query);
  const single = new URLSearchParams(Object.entries(query).filter((entry): entry is [string, string] => typeof entry[1] === "string" && (entry[1] !== "" || entry[0] === "dateFrom")));
  const { rows, ...info } = pageBankEntries(businessId, user.id, filters, {
    page: parsePageParam(single.get("page") ?? undefined), pageSize: sanitizePageSize(Number(single.get("pageSize")), REPORT_PAGE_SIZE),
  });

  return (
    <div className="page-container">
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      
      <PageHeader title="Bank transactions">
        <ReportExportButtons businessId={businessId} report="bank-transactions" />
      </PageHeader>

      <ReportFilterBar>
        <ReportPeriod from={filters.dateFrom} to={single.get("dateTo") ?? undefined} />
        <ReportFilter label="Account">
          <Select searchable
            key={filters.bankAccountId ?? ""}
            name="bankAccountId"
            ariaLabel="Account"
            defaultValue={filters.bankAccountId ?? ""}
            options={[{ value: "", label: "All accounts" }, ...accounts.map((a) => ({ value: a.id, label: a.name }))]}
            className="mt-1 min-w-48 text-foreground"
          />
        </ReportFilter>
        <ReportFilter label="Type">
          <Select
            key={filters.sourceType ?? ""}
            name="sourceType"
            ariaLabel="Type"
            defaultValue={filters.sourceType ?? ""}
            options={SOURCE_OPTIONS}
            className="mt-1 min-w-44 text-foreground"
          />
        </ReportFilter>
        <ReportFilter label="Reconciled">
          <Select
            key={filters.reconciled ?? ""}
            name="reconciled"
            ariaLabel="Reconciled"
            defaultValue={filters.reconciled ?? ""}
            options={RECONCILED_OPTIONS}
            className="mt-1 min-w-36 text-foreground"
          />
        </ReportFilter>
      </ReportFilterBar>

      <ReportBody query={filters}>
      {info.total > 0 ? (
        <div className="data-panel">
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-2xl">
              <thead>
                <tr>
                  {several && <th>Account</th>}
                  <th>Date</th>
                  <th>Type</th>
                  <th>Name</th>
                  <th>Reference</th>
                  <th className="text-right!">Money in</th>
                  <th className="text-right!">Money out</th>
                  <th className="text-right!">Balance</th>
                  <th>Bank statement</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={`${row.bank_account_id}-${row.journal_entry_id}`}>
                    {several && (
                      <td>
                        <Link href={`/b/${businessId}/banking/accounts/${row.bank_account_id}`} className="font-medium text-primary hover:underline">
                          {row.bank_account_name}
                        </Link>
                      </td>
                    )}
                    <td className="whitespace-nowrap">{formatDate(row.date)}</td>
                    <td><EntryType businessId={businessId} sourceType={row.source_type} sourceId={row.source_id} number={row.number} /></td>
                    <td className="col-name">
                      <EntryName sourceType={row.source_type} name={row.name} description={row.description} />
                    </td>
                    <td className="max-w-32 truncate text-muted-foreground" title={row.reference ?? undefined}>{row.reference}</td>
                    <td className="money text-right">{row.money_in_minor ? formatMoney(row.money_in_minor, row.currency_code) : "—"}</td>
                    <td className="money text-right">{row.money_out_minor ? formatMoney(row.money_out_minor, row.currency_code) : "—"}</td>
                    <td className="money text-right">{formatMoney(row.balance_minor, row.currency_code)}</td>
                    <td><EntryStateBadge state={row.state} /></td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
          {info.total > info.pageSize && (
            <ListPagination pathname={`/b/${businessId}/reports/bank-transactions`} searchParams={single} info={info} defaultPageSize={REPORT_PAGE_SIZE} />
          )}
        </div>
      ) : (
        <EmptyState title="No bank activity for these filters" description="Change the account, date, type or reconciliation filter." />
      )}
      <LaterEntries count={countLaterEntries(businessId, user.id, "cash", { ...filters, accountId: accounts.find((account) => account.id === filters.bankAccountId)?.ledger_account_id })} />
      </ReportBody>
    </div>
  );
}
