"use client";

import { useMemo } from "react";
import { useTable } from "@tanstack/react-table";
import { EmptyState } from "@/components/empty-state";
import { serverListTableFeatures } from "@/components/ui/table-features";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useColumns } from "@/components/columns-dropdown";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useOpenable } from "@/components/permissions-provider";
import { useTableDensity } from "@/components/use-table-density";
import { ClientListPagination } from "@/components/list-pagination";
import { TableTotalsBar } from "@/components/table-totals-bar";
import {
  ActiveFiltersRow,
  DateRangeFilter,
  FilterChip,
  ListToolbar,
  SearchInput,
  ToolbarSelect,
} from "@/components/list-toolbar";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { journalSourceHref } from "@/modules/accounting/journal-source";
import { exportBankEntriesAction } from "./actions";
import type { BankEntriesPage, BankEntry } from "./bank-entries";
import { entryCsvColumns, EntryStateBadge, EntryTitle, EntryType } from "./entry-cells";
import { ENTRY_STATE, type EntryState } from "./words";

type Cell = { row: { original: BankEntry } };

/** The entries of an account, newest first: one page of them, filtered by the server. */
export function BankAccountTransactionsTable({
  businessId,
  accountId,
  currency,
  baseCurrency,
  isCash,
  page,
}: {
  businessId: string;
  accountId: string;
  /** The bank account's currency. */
  currency: string;
  /** The ledger's currency: an account in another one shows both amounts. */
  baseCurrency: string;
  /** No bank statement, so nothing about one. */
  isCash: boolean;
  page: BankEntriesPage;
}) {
  const showBase = baseCurrency !== currency;
  const { density } = useTableDensity();
  const openable = useOpenable();
  const { state, query, status, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters } = useUrlListState({ server: true });
  const { rows, total } = page;

  const columns: any[] = useMemo(() => {
    const amount = (minor: number) => (minor ? formatMoney(minor, currency) : "—");
    return [
      { accessorKey: "date", header: "Date", enableHiding: false, meta: { phone: "detail" }, cell: ({ row: { original: entry } }: Cell) => formatDate(entry.date) },
      {
        accessorKey: "source_type",
        header: "Type",
        enableSorting: false,
        meta: { phone: false },
        cell: ({ row: { original: entry } }: Cell) => <EntryType businessId={businessId} sourceType={entry.source_type} sourceId={entry.source_id} number={entry.number} />,
      },
      {
        accessorKey: "name",
        header: "Name",
        enableSorting: false,
        // Who it was with, and what for under it; what for alone when nobody is named.
        meta: { name: true, under: (entry: BankEntry) => (entry.name ? entry.description : null) },
        cell: ({ row: { original: entry } }: Cell) => <EntryTitle sourceType={entry.source_type} name={entry.name} description={entry.description} />,
      },
      { accessorKey: "reference", header: "Reference", enableSorting: false, meta: { className: "max-w-32 text-muted-foreground", phone: false }, cell: ({ row: { original: entry } }: Cell) => <span title={entry.reference ?? undefined}>{entry.reference}</span> },
      {
        accessorKey: "money_in_minor",
        header: "Money in",
        meta: { numeric: true, phone: "amount" },
        cell: ({ row: { original: entry } }: Cell) => (
          <>
            <span className="max-sm:hidden">{amount(entry.money_in_minor)}</span>
            <span className="sm:hidden">{formatMoney(entry.money_in_minor - entry.money_out_minor, currency)}</span>
          </>
        ),
      },
      { accessorKey: "money_out_minor", header: "Money out", meta: { numeric: true }, cell: ({ row: { original: entry } }: Cell) => amount(entry.money_out_minor) },
      { accessorKey: "balance_minor", header: "Balance", enableSorting: false, meta: { numeric: true, className: "font-medium" }, cell: ({ row: { original: entry } }: Cell) => formatMoney(entry.balance_minor, currency) },
      ...(showBase ? [{
        accessorKey: "base_amount_minor",
        header: `In ${baseCurrency}`,
        enableSorting: false,
        meta: { numeric: true, className: "text-muted-foreground" },
        cell: ({ row: { original: entry } }: Cell) => formatMoney(entry.base_amount_minor, baseCurrency),
      }] : []),
      ...(isCash ? [] : [{ accessorKey: "state", header: "Bank statement", enableSorting: false, meta: { phone: "status" }, cell: ({ row: { original: entry } }: Cell) => <EntryStateBadge state={entry.state} /> }]),
    ];
  }, [businessId, currency, baseCurrency, showBase, isCash]);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "bank-account-transactions", businessId, columns });
  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    manualSorting: true,
    getRowId: (row: BankEntry) => row.journal_entry_id,
    state: { sorting, columnVisibility, columnOrder },
    onSortingChange,
  });
  const hasActiveFilter = Boolean(query || status || fromDate || toDate);

  if (!total && !hasActiveFilter) return <EmptyState title="No transactions yet" />;

  return (
    <div className="space-y-3">
      <ListToolbar>
        <SearchInput
          value={query}
          onChange={(value) => setFilter("q", value)}
          placeholder="Search name, description, reference…"
          ariaLabel="Search bank transactions"
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(value) => setFilter("from", value)}
          onToChange={(value) => setFilter("to", value)}
          fromAriaLabel="Transaction date from"
          toAriaLabel="Transaction date to"
        />
        {!isCash && (
          <ToolbarSelect
            value={status}
            onChange={(value) => setFilter("status", value)}
            ariaLabel="Filter by bank statement"
            options={[{ value: "", label: "All entries" }, ...Object.entries(ENTRY_STATE).map(([value, label]) => ({ value, label }))]}
          />
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton<BankEntry>
            size="sm"
            filename="bank-transactions"
            data={rows}
            totalCount={total}
            loadAll={() => exportBankEntriesAction(businessId, accountId, state)}
            columns={entryCsvColumns<BankEntry>((minor) => minorToDecimalString(minor, currency), { cash: isCash })}
          />
          {dropdown}
        </div>
      </ListToolbar>

      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {status && <FilterChip onRemove={() => setFilter("status", "")}>{ENTRY_STATE[status as Exclude<EntryState, "">] ?? status}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}

      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-2xl"
          getRowHref={(row: BankEntry) => openable(journalSourceHref(businessId, row.source_type, row.source_id)) ?? undefined}
          noResultsMessage="No bank transactions match"
          onClearFilters={hasActiveFilter ? resetFilters : undefined}
        />
        {total > 0 && (
          <TableTotalsBar
            count={total}
            itemLabel="transactions"
            metrics={[
              { label: "Money in", value: formatMoney(page.moneyInMinor, currency), tone: "success" },
              { label: "Money out", value: formatMoney(page.moneyOutMinor, currency), tone: "default" },
            ]}
          />
        )}
        <ClientListPagination info={page} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </div>
  );
}
