import { Fragment } from "react";
import { ReportDate, ReportFilter, ReportFilterBar } from "@/components/reports/report-filter-bar";
import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { LaterEntries, ReportBody } from "@/components/reports/report-notes";
import { EmptyState } from "@/components/empty-state";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { validIsoDate } from "@/core/dates";
import { requireModule } from "@/core/permissions/require-module";
import { formatAmount, formatDate, formatMoney } from "@/core/format";
import { listAccounts } from "@/modules/accounting/services/account-service";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { listCustomers } from "@/modules/customers/customer-service";
import { listProjects } from "@/modules/projects/project-service";
import { listSuppliers } from "@/modules/suppliers/supplier-service";
import { BROUGHT_FORWARD } from "@/modules/reports/report-periods";
import { countLaterLedgerEntries, getLedgerByAccount, ledgerFilters, ledgerWords } from "@/modules/reports/report-service";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { Select } from "@/components/ui/select";
import { BackLink } from "@/components/back-link";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";
import { ListPagination } from "@/components/list-pagination";
import { pageGroups, REPORT_PAGE_SIZE } from "@/lib/page-rows";

export default async function GeneralLedgerPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{
    dateFrom?: string;
    dateTo?: string;
    accountId?: string;
    party?: string;
    customerId?: string;
    projectId?: string;
    viewId?: string;
    page?: string;
    pageSize?: string;
  }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const filters = ledgerFilters(query);
  const { user, access } = await requireModule(businessId, "reports");
  const accounts = listAccounts(businessId, user.id);
  const projects = access.modules.includes("projects") ? listProjects(businessId, user.id) : [];
  // Balances run over every line; the page shows a part of them.
  const { groups, info, searchParams: pageParams } = pageGroups(getLedgerByAccount(businessId, user.id, filters), (account) => account.entries, query);
  const links = openableLinks(businessId, user.id);
  const savedViews = listSavedReports(businessId, user.id, "general_ledger");
  const from = validIsoDate(filters.dateFrom);
  const money = (minor: number) => formatMoney(minor, access.business.currency);
  const amount = (minor: number) => (minor ? money(minor) : "—");

  return (
    <div className="page-container">
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader title="General ledger">
        <SavedReportToolbar
          businessId={businessId}
          reportType="general_ledger"
          currentConfig={{
            dateFrom: filters.dateFrom ?? "",
            dateTo: filters.dateTo ?? "",
            accountId: filters.accountId ?? "",
            party: filters.party,
            projectId: filters.projectId ?? "",
          }}
          savedViews={savedViews}
          activeViewId={query.viewId}
          basePath={`/b/${businessId}/reports/general-ledger`}
        />
        <ReportExportButtons businessId={businessId} report="general-ledger" />
      </PageHeader>
      <ReportFilterBar>
        <ReportDate label="From" name="dateFrom" value={filters.dateFrom} />
        <ReportDate label="To" name="dateTo" value={filters.dateTo} />
        <ReportFilter label="Account">
          <Select searchable
            key={filters.accountId ?? ""}
            name="accountId"
            ariaLabel="Account"
            defaultValue={filters.accountId ?? ""}
            options={[{ value: "", label: "All accounts" }, ...accounts.map((account) => ({ value: account.id, label: account.name }))]}
            className="mt-1 min-w-48 text-foreground"
          />
        </ReportFilter>
        <ReportFilter label="Customer or supplier">
          <Select searchable
            key={filters.party}
            name="party"
            ariaLabel="Customer or supplier"
            defaultValue={filters.party}
            options={[
              { value: "", label: "All" },
              ...listCustomers(businessId, user.id).map((customer) => ({ value: `customer:${customer.id}`, label: customer.name, group: "Customers" })),
              ...listSuppliers(businessId, user.id).map((supplier) => ({ value: `supplier:${supplier.id}`, label: supplier.name, group: "Suppliers" })),
            ]}
            className="mt-1 min-w-44 text-foreground"
          />
        </ReportFilter>
        {projects.length > 0 && (
          <ReportFilter label="Project">
            <Select searchable
              key={filters.projectId ?? ""}
              name="projectId"
              ariaLabel="Project"
              defaultValue={filters.projectId ?? ""}
              options={[{ value: "", label: "All projects" }, ...projects.map((project) => ({ value: project.id, label: `${project.code} · ${project.name}` }))]}
              className="mt-1 min-w-40 text-foreground"
            />
          </ReportFilter>
        )}
      </ReportFilterBar>
      <ReportBody query={filters}>
        {groups.length ? (
          <div className="data-panel">
            <div className="overflow-x-auto">
              <table className="data-table sm:min-w-table-2xl">
                <thead>
                  <tr>
                    <th>Date</th>
                    <th>Document</th>
                    <th className="max-sm:hidden">Description</th>
                    <th className="text-right! max-sm:hidden">Debit</th>
                    <th className="text-right! max-sm:hidden">Credit</th>
                    <th className="text-right! sm:hidden">Amount</th>
                    <th className="text-right!">Balance</th>
                    <th className="max-sm:hidden">Entry</th>
                  </tr>
                </thead>
                <tbody>
                  {groups.map(({ group: account, rows, start, last }) => {
                    // A later page begins with the balance of the row before it.
                    const before = start ? account.entries[start - 1] : null;
                    let balance = before?.balanceMinor ?? account.openingMinor;
                    return (
                      <Fragment key={account.id}>
                        {/* One account chosen: its name stands above already. */}
                        {!filters.accountId && <tr><th scope="rowgroup" colSpan={8} className="text-left">{account.name}</th></tr>}
                        {(before || from) && (
                          <tr className="text-muted-foreground">
                            <td className="sm:whitespace-nowrap">{formatDate(before?.date ?? from)}</td>
                            <td className="sm:hidden" colSpan={2}>{BROUGHT_FORWARD}</td>
                            <td className="max-sm:hidden" colSpan={4}>{BROUGHT_FORWARD}</td>
                            <td className="money text-right">{money(balance)}</td>
                            <td className="max-sm:hidden" />
                          </tr>
                        )}
                        {rows.map((row) => {
                          const href = links.source(row.source_type, row.source_id);
                          const entryHref = links.entry(row.journal_entry_id);
                          const { name, words } = ledgerWords(row);
                          const document = <>{journalSourceLabel(row.source_type)}{row.reference ? <> <span className="tabular whitespace-nowrap">{row.reference}</span></> : null}</>;
                          const moved = row.balanceMinor - balance;
                          balance = row.balanceMinor;
                          return (
                            <tr key={`${row.journal_entry_id}-${row.position}`}>
                              <td className="sm:whitespace-nowrap">{formatDate(row.date)}</td>
                              <td className="sm:whitespace-nowrap">
                                {href ? <Link href={href} className="font-medium text-primary hover:underline">{document}</Link> : document}
                                <span className="block text-muted-foreground sm:hidden">{name ?? words}</span>
                              </td>
                              <td className="w-full max-w-0 max-sm:hidden">
                                <div className="truncate" title={name ?? words ?? undefined}>{name ?? words}</div>
                                {name && words && <div className="truncate text-xs text-muted-foreground" title={words}>{words}</div>}
                              </td>
                              <td className="money text-right max-sm:hidden">{amount(row.debit_minor)}</td>
                              <td className="money text-right max-sm:hidden">{amount(row.credit_minor)}</td>
                              <td className="money text-right sm:hidden">{formatAmount(moved, access.business.currency)}</td>
                              <td className="money text-right font-medium">{money(row.balanceMinor)}</td>
                              <td className="tabular whitespace-nowrap max-sm:hidden">
                                {entryHref ? <Link href={entryHref} className="text-muted-foreground hover:text-foreground hover:underline">{row.entry_number}</Link> : <span className="text-muted-foreground">{row.entry_number}</span>}
                              </td>
                            </tr>
                          );
                        })}
                        {last && (
                          <tr className="bg-surface font-semibold">
                            <td className="sm:hidden" colSpan={2}>Total</td>
                            <td className="max-sm:hidden" colSpan={3}>Total</td>
                            <td className="money text-right max-sm:hidden">{money(account.debitMinor)}</td>
                            <td className="money text-right max-sm:hidden">{money(account.creditMinor)}</td>
                            <td className="money text-right sm:hidden">{formatAmount(account.closingMinor - account.openingMinor, access.business.currency)}</td>
                            <td className="money text-right">{money(account.closingMinor)}</td>
                            <td className="max-sm:hidden" />
                          </tr>
                        )}
                      </Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
            {info.total > info.pageSize && (
              <ListPagination pathname={`/b/${businessId}/reports/general-ledger`} searchParams={pageParams} info={info} defaultPageSize={REPORT_PAGE_SIZE} />
            )}
          </div>
        ) : (
          <EmptyState title="No ledger entries for these filters" />
        )}
        <LaterEntries count={countLaterLedgerEntries(businessId, user.id, filters)} />
      </ReportBody>
    </div>
  );
}
