"use client";

import { useMemo } from "react";
import { useTable } from "@tanstack/react-table";
import { useColumns } from "@/components/columns-dropdown";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, StatusFilterSelect } from "@/components/list-toolbar";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import Link from "@/components/ui/link";
import { serverListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { useUrlListState } from "@/hooks/use-url-list-state";
import type { CsvColumn } from "@/lib/export-csv";
import { exportDocumentListAction } from "@/modules/documents/lists/document-list-actions";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";

type Metric = { label: string; key: string; tone?: "primary" | "danger" };

/** The list of advances or of salary payments: the same bar, filters, totals and pages, with columns of their own. */
export function PayrollMoneyTable<Row extends { id: string; status: string }>({ businessId, currency, list, serverSnapshot, kind, storageKey, noun, path, statuses, columns, csv, metrics }: {
  businessId: string;
  currency: string;
  list: DocumentListPage<Row>;
  serverSnapshot?: ColumnVisibility;
  kind: "employee-advance" | "salary-payment";
  storageKey: string;
  /** "advances" */
  noun: string;
  path: string;
  statuses: string[];
  columns: any[];
  csv: CsvColumn<Row>[];
  metrics: Metric[];
}) {
  const { density } = useTableDensity();
  const { state, query, status, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters } = useUrlListState({ server: true });
  const base = `/b/${businessId}/payroll/${path}`;
  const all: any[] = useMemo(() => [
    { accessorKey: "number", header: "Number", enableHiding: false, cell: ({ row }: any) => <Link href={`${base}/${row.original.id}`} className="tabular font-medium text-primary hover:underline">{row.original.number}</Link> },
    { accessorKey: "date", header: "Date", cell: ({ row }: any) => formatDate(row.original.date) },
    ...columns,
    { accessorKey: "status", header: "Status", cell: ({ row }: any) => <StatusBadge status={row.original.status} /> },
  ], [base, columns]);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey, businessId, serverSnapshot, columns: all });
  const table = useTable({ features: serverListTableFeatures, data: list.rows, columns: all, manualSorting: true, state: { sorting, columnVisibility, columnOrder }, onSortingChange });
  const totals = list.currencies[0]?.amounts;
  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder={`Search ${noun}…`} ariaLabel={`Search ${noun}`} />
        <StatusFilterSelect value={status} onChange={(value) => setFilter("status", value)} options={[{ value: "", label: "All statuses" }, ...statuses.map((value) => ({ value, label: statusLabel(value) }))]} />
        <DateRangeFilter fromDate={fromDate} toDate={toDate} onFromChange={(value) => setFilter("from", value)} onToChange={(value) => setFilter("to", value)} />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename={`${storageKey}-${getBusinessTodayIso()}.csv`} data={list.rows} totalCount={list.total}
            columns={[{ header: "Number", accessorFn: (row) => (row as unknown as { number: string }).number }, { header: "Date", accessorFn: (row) => (row as unknown as { date: string }).date }, ...csv, { header: "Status", accessorFn: (row) => statusLabel(row.status) }]}
            loadAll={() => exportDocumentListAction(businessId, kind, state) as Promise<{ rows?: Row[]; error?: string }>} />
          {dropdown}
        </div>
      </ListToolbar>
      {(query || status || fromDate || toDate) && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {statusLabel(status)}</FilterChip>}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable table={table} density={density} framed={false} minWidth="min-w-table-lg" noResultsMessage={`No ${noun} match`} onClearFilters={resetFilters} getRowHref={(row: Row) => `${base}/${row.id}`} />
        {list.total > 0 && (
          <TableTotalsBar filteredCount={list.total} totalCount={list.unfilteredTotal} itemLabel={noun}
            metrics={metrics.map((metric) => ({ label: metric.label, value: formatMoney(totals?.[metric.key] ?? 0, currency), tone: metric.tone === "danger" && !totals?.[metric.key] ? "default" : metric.tone ?? "default" }))} />
        )}
        <ClientListPagination info={list} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
