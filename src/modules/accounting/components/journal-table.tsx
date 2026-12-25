"use client";

import { useMemo } from "react";
import Link from "@/components/ui/link";
import { useTable } from "@tanstack/react-table";
import { serverListTableFeatures } from "@/components/ui/table-features";
import { useColumns } from "@/components/columns-dropdown";
import { DensityToggle } from "@/components/density-toggle";
import { ClientListPagination } from "@/components/list-pagination";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useTableDensity } from "@/components/use-table-density";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { exportDocumentListAction } from "@/modules/documents/lists/document-list-actions";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";
import { journalSourceLabel } from "../journal-source";
import type { ManualJournalStatus } from "../manual-journal-input";
import { ManualJournalActions } from "./manual-journal-actions-menu";

export type JournalEntryRow = {
  id: string;
  entry_number: string;
  date: string;
  source_type: string;
  description: string;
  debit_minor: number;
  credit_minor: number;
  status: ManualJournalStatus;
  /** Set on entries made by hand; they open and are edited by this id. */
  manual_journal_id: string | null;
};

const entryHref = (businessId: string, row: JournalEntryRow) => `/b/${businessId}/accounting/journal/${row.manual_journal_id ?? row.id}`;

export function JournalTable({
  businessId,
  currency,
  list,
  serverSnapshot,
}: {
  businessId: string;
  currency: string;
  list: DocumentListPage<JournalEntryRow>;
  serverSnapshot?: ColumnVisibility;
}) {
  const { density } = useTableDensity();
  const { rows, total } = list;
  const {
    state,
    query,
    type: sourceType,
    fromDate,
    toDate,
    sorting,
    setFilter,
    setPage,
    setPageSize,
    onSortingChange,
    resetFilters: clearFilters,
  } = useUrlListState({ server: true });

  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "entry_number",
        header: "Entry",
        enableHiding: false,
        cell: ({ row }: { row: { original: JournalEntryRow } }) => (
          <Link href={entryHref(businessId, row.original)} className="tabular font-medium text-primary hover:underline">
            {row.original.entry_number}
          </Link>
        ),
      },
      {
        accessorKey: "date",
        header: "Date",
        cell: ({ row }: { row: { original: JournalEntryRow } }) => formatDate(row.original.date),
      },
      {
        accessorKey: "source_type",
        header: "Source",
        cell: ({ row }: { row: { original: JournalEntryRow } }) => journalSourceLabel(row.original.source_type),
      },
      {
        accessorKey: "description",
        header: "Description",
        meta: { className: "max-w-[360px] text-muted-foreground" },
      },
      {
        accessorKey: "debit_minor",
        header: "Debit",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: JournalEntryRow } }) => (
          <span className="money">{formatMoney(row.original.debit_minor, currency)}</span>
        ),
      },
      {
        accessorKey: "credit_minor",
        header: "Credit",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: JournalEntryRow } }) => (
          <span className="money">{formatMoney(row.original.credit_minor, currency)}</span>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }: { row: { original: JournalEntryRow } }) => <StatusBadge status={row.original.status} />,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-28 text-right" },
        cell: ({ row }: { row: { original: JournalEntryRow } }) =>
          row.original.manual_journal_id ? (
            <ManualJournalActions businessId={businessId} journalId={row.original.manual_journal_id} number={row.original.entry_number} status={row.original.status} variant="row" />
          ) : null,
      },
    ],
    [businessId, currency],
  );

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "journal-entries", businessId, serverSnapshot, columns });

  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    manualSorting: true,
    state: { sorting, columnVisibility, columnOrder },
    onSortingChange,
  });

  const hasActiveFilter = Boolean(query || sourceType || fromDate || toDate);

  // Drafts are not in the ledger, so not in the totals.
  const totals = list.currencies[0]?.amounts;

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(val) => setFilter("q", val)} placeholder="Search entry # or description…" ariaLabel="Search journal entries" />
        <ToolbarSelect
          value={sourceType}
          onChange={(val) => setFilter("type", val)}
          ariaLabel="Filter by source"
          className="min-w-36 max-w-52"
          options={[{ value: "", label: "All sources" }, ...list.options.sources]}
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(val) => setFilter("from", val)}
          onToChange={(val) => setFilter("to", val)}
          fromAriaLabel="Journal date from"
          toAriaLabel="Journal date to"
        />
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <ExportCsvButton
            size="sm"
            filename={`journal-entries-${getBusinessTodayIso()}.csv`}
            data={rows}
            totalCount={total}
            loadAll={() => exportDocumentListAction(businessId, "journal", state) as Promise<{ rows?: JournalEntryRow[]; error?: string }>}
            columns={[
              { header: "Entry", accessorKey: "entry_number" },
              { header: "Date", accessorKey: "date" },
              { header: "Source", accessorFn: (r: JournalEntryRow) => journalSourceLabel(r.source_type) },
              { header: "Description", accessorKey: "description" },
              { header: "Status", accessorFn: (r: JournalEntryRow) => statusLabel(r.status) },
              { header: "Debit", accessorFn: (r: JournalEntryRow) => minorToDecimalString(Number(r.debit_minor || 0), currency) },
              { header: "Credit", accessorFn: (r: JournalEntryRow) => minorToDecimalString(Number(r.credit_minor || 0), currency) },
            ]}
          />
          <DensityToggle />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {sourceType && <FilterChip onRemove={() => setFilter("type", "")}>Source: {journalSourceLabel(sourceType)}</FilterChip>}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-lg"
          noResultsMessage="No journal entries match"
          onClearFilters={clearFilters}
          getRowHref={(row: JournalEntryRow) => entryHref(businessId, row)}
        />
        {total > 0 && (
          <TableTotalsBar
            filteredCount={total}
            totalCount={list.unfilteredTotal}
            itemLabel="entries"
            metrics={[
              { label: "Total debit", value: formatMoney(totals?.debit ?? 0, currency) },
              { label: "Total credit", value: formatMoney(totals?.credit ?? 0, currency), tone: "primary" },
            ]}
          />
        )}
        <ClientListPagination info={list} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
