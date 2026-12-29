"use client";

import { EmptyState } from "@/components/empty-state";
import { useMemo } from "react";
import Link from "@/components/ui/link";
import { useTable } from "@tanstack/react-table";
import { clientListTableFeatures } from "@/components/ui/table-features";
import { Badge } from "@/components/ui/badge";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useColumns } from "@/components/columns-dropdown";
import { ExportCsvButton } from "@/components/export-csv-button";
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

export type SerializedBankHistoryRow = {
  journal_entry_id: string;
  entry_number: string;
  date: string;
  source_type: string;
  source_id: string;
  sourceLabel: string;
  sourceHref: string | null;
  description: string;
  reference: string | null;
  money_in_minor: number;
  money_out_minor: number;
  balance_minor: number;
  /** GL movement in base currency (differs from the bank-currency amounts for a foreign account). */
  base_amount_minor?: number;
  reconciled: number;
};

export function BankAccountTransactionsTable({
  businessId,
  currency,
  baseCurrency,
  rows,
}: {
  businessId: string;
  /** The bank account's currency. */
  currency: string;
  /** Set for a foreign-currency account to show each entry's base-currency GL amount. */
  baseCurrency?: string;
  rows: SerializedBankHistoryRow[];
}) {
  const showBase = Boolean(baseCurrency && baseCurrency !== currency);
  const { density } = useTableDensity();
  const {
    query,
    fromDate,
    toDate,
    status: reconciledFilter,
    sorting,
    setFilter,
    setPage,
    setPageSize,
    onSortingChange,
    resetFilters,
    buildPagination,
  } = useUrlListState();

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((row) => {
      if (reconciledFilter === "reconciled" && !row.reconciled) return false;
      if (reconciledFilter === "outstanding" && row.reconciled) return false;
      if (fromDate && row.date < fromDate) return false;
      if (toDate && row.date > toDate) return false;
      if (!q) return true;
      return (
        row.entry_number.toLowerCase().includes(q) ||
        row.sourceLabel.toLowerCase().includes(q) ||
        (row.reference ?? "").toLowerCase().includes(q) ||
        row.description.toLowerCase().includes(q)
      );
    });
  }, [rows, query, reconciledFilter, fromDate, toDate]);

  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "date",
        header: "Date",
        enableHiding: false,
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) => formatDate(row.original.date),
      },
      {
        accessorKey: "sourceLabel",
        header: "Type",
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) =>
          row.original.sourceHref ? (
            <Link href={row.original.sourceHref} className="font-medium text-primary hover:underline">
              {row.original.sourceLabel}
            </Link>
          ) : (
            row.original.sourceLabel
          ),
      },
      {
        accessorKey: "reference",
        header: "Reference",
        meta: { className: "tabular text-muted-foreground" },
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) =>
          row.original.reference || row.original.entry_number,
      },
      {
        accessorKey: "description",
        header: "Description",
        meta: { className: "max-w-72 truncate" },
      },
      {
        accessorKey: "money_in_minor",
        header: "Money in",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) =>
          row.original.money_in_minor ? formatMoney(row.original.money_in_minor, currency) : "—",
      },
      {
        accessorKey: "money_out_minor",
        header: "Money out",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) =>
          row.original.money_out_minor ? formatMoney(row.original.money_out_minor, currency) : "—",
      },
      {
        accessorKey: "balance_minor",
        header: "Balance",
        meta: { numeric: true, className: "font-medium" },
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) =>
          formatMoney(row.original.balance_minor, currency),
      },
      ...(showBase ? [{
        accessorKey: "base_amount_minor",
        header: `Base (${baseCurrency})`,
        meta: { numeric: true, className: "text-muted-foreground" },
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) =>
          formatMoney(row.original.base_amount_minor ?? 0, baseCurrency),
      }] : []),
      {
        accessorKey: "reconciled",
        header: "Reconciled",
        cell: ({ row }: { row: { original: SerializedBankHistoryRow } }) => (
          <Badge tone={row.original.reconciled ? "success" : "neutral"}>
            {row.original.reconciled ? "Reconciled" : "Outstanding"}
          </Badge>
        ),
      },
    ],
    [currency, baseCurrency, showBase],
  );

  const { pagination, paginationInfo } = buildPagination(filtered.length);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "bank-account-transactions", businessId, columns });

  const table = useTable({
    features: clientListTableFeatures,
    data: filtered,
    columns,
    state: { sorting, pagination, columnVisibility, columnOrder },
    onSortingChange,
  });

  const totalInMinor = useMemo(() => filtered.reduce((sum, r) => sum + r.money_in_minor, 0), [filtered]);
  const totalOutMinor = useMemo(() => filtered.reduce((sum, r) => sum + r.money_out_minor, 0), [filtered]);
  const hasActiveFilter = Boolean(query || reconciledFilter || fromDate || toDate);

  if (rows.length === 0) {
    return (
      <EmptyState title="No transactions yet" />
    );
  }

  return (
    <div className="space-y-3">
      <ListToolbar>
        <SearchInput
          value={query}
          onChange={(v) => setFilter("q", v)}
          placeholder="Search type, reference, description…"
          ariaLabel="Search bank transactions"
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(v) => setFilter("from", v)}
          onToChange={(v) => setFilter("to", v)}
          fromAriaLabel="Transaction date from"
          toAriaLabel="Transaction date to"
        />
        <ToolbarSelect
          value={reconciledFilter}
          onChange={(v) => setFilter("status", v)}
          ariaLabel="Filter by reconciliation state"
          options={[
            { value: "", label: "All entries" },
            { value: "reconciled", label: "Reconciled" },
            { value: "outstanding", label: "Outstanding" },
          ]}
        />
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <ExportCsvButton
            size="sm"
            filename="bank-transactions"
            data={filtered}
            columns={[
              { header: "Date", accessorKey: "date" },
              { header: "Type", accessorKey: "sourceLabel" },
              { header: "Reference", accessorFn: (r) => r.reference || r.entry_number },
              { header: "Description", accessorKey: "description" },
              { header: "Money In", accessorFn: (r) => (r.money_in_minor ? minorToDecimalString(r.money_in_minor, currency) : "") },
              { header: "Money Out", accessorFn: (r) => (r.money_out_minor ? minorToDecimalString(r.money_out_minor, currency) : "") },
              { header: "Balance", accessorFn: (r) => minorToDecimalString(r.balance_minor, currency) },
              { header: "Reconciled", accessorFn: (r) => (r.reconciled ? "Reconciled" : "Outstanding") },
            ]}
          />
          {dropdown}
        </div>
      </ListToolbar>

      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {reconciledFilter && (
            <FilterChip onRemove={() => setFilter("status", "")}>
              Reconciled: {reconciledFilter === "reconciled" ? "Reconciled" : "Outstanding"}
            </FilterChip>
          )}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}

      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-2xl"
          getRowHref={(row) => row.sourceHref}
          noResultsMessage="No bank transactions match"
          onClearFilters={hasActiveFilter ? resetFilters : undefined}
        />
        {filtered.length > 0 && (
          <TableTotalsBar
            count={filtered.length}
            itemLabel="transactions"
            metrics={[
              { label: "Money in", value: formatMoney(totalInMinor, currency), tone: "success" },
              { label: "Money out", value: formatMoney(totalOutMinor, currency), tone: "default" },
            ]}
          />
        )}
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </div>
  );
}
