"use client";

import { useMemo } from "react";
import { useTable } from "@tanstack/react-table";
import { useColumns } from "@/components/columns-dropdown";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, StatusFilterSelect, ToolbarSelect } from "@/components/list-toolbar";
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
import { periodLabel } from "../payroll-periods";

type ListLead = { accessorKey: string; header: string; enableSorting?: boolean; meta?: { name?: boolean }; text: (row: any) => string };
const BY_DATE: ListLead = { accessorKey: "date", header: "Date", text: (row) => formatDate(row.date) };

type Metric = { label: string; key: string; tone?: "primary" | "danger" };

/** The list of advances or of salary payments, all of them or one employee's: the same bar, filters, totals and pages, with columns of their own. */
export function PayrollMoneyTable<Row extends { id: string; status: string }>({ businessId, currency, list, serverSnapshot, kind, storageKey, noun, path, statuses, lead = BY_DATE, columns, csv, metrics, employeeId, openId = (row) => row.id }: {
  businessId: string;
  currency: string;
  list: DocumentListPage<Row>;
  serverSnapshot?: ColumnVisibility;
  kind: "employee-advance" | "salary-payment" | "employee-payment";
  storageKey: string;
  /** "advances" */
  noun: string;
  path: string;
  statuses: string[];
  /** The first column, which opens the document: whose it is or its month; its date when the list is one employee's. */
  lead?: ListLead;
  columns: any[];
  csv: CsvColumn<Row>[];
  metrics: Metric[];
  employeeId?: string;
  /** The document a row opens, when that is not the row itself. */
  openId?: (row: Row) => string;
}) {
  const { density } = useTableDensity();
  const { state, query, status, type: period, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters } = useUrlListState({ server: true });
  const base = `/b/${businessId}/payroll/${path}`;
  const all: any[] = useMemo(() => [
    { ...lead, enableHiding: false, cell: ({ row }: any) => <Link href={`${base}/${openId(row.original)}`} className="font-medium text-primary hover:underline">{lead.text(row.original)}</Link> },
    ...(lead.accessorKey === "date" ? [] : [{ accessorKey: "date", header: "Date", cell: ({ row }: any) => formatDate(row.original.date) }]),
    ...columns,
    { accessorKey: "number", header: "Number", meta: { className: "tabular text-muted-foreground" } },
    { accessorKey: "status", header: "Status", cell: ({ row }: any) => <StatusBadge status={row.original.status} /> },
    // `openId` and `lead` only read the row.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  ], [base, columns]);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey, businessId, serverSnapshot, columns: all });
  const table = useTable({ features: serverListTableFeatures, data: list.rows, columns: all, manualSorting: true, state: { sorting, columnVisibility, columnOrder }, onSortingChange });
  const totals = list.currencies[0]?.amounts;
  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder={`Search ${noun}…`} ariaLabel={`Search ${noun}`} />
        {list.options.periods && <ToolbarSelect value={period} onChange={(value) => setFilter("type", value)} ariaLabel="Filter by month" options={[{ value: "", label: "All months" }, ...list.options.periods.map((option) => ({ value: option.value, label: periodLabel(option.value) }))]} />}
        <StatusFilterSelect value={status} onChange={(value) => setFilter("status", value)} options={[{ value: "", label: "All statuses" }, ...statuses.map((value) => ({ value, label: statusLabel(value) }))]} />
        <DateRangeFilter fromDate={fromDate} toDate={toDate} onFromChange={(value) => setFilter("from", value)} onToChange={(value) => setFilter("to", value)} />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename={`${storageKey}-${getBusinessTodayIso()}.csv`} data={list.rows} totalCount={list.total}
            columns={[{ header: "Number", accessorFn: (row) => (row as unknown as { number: string }).number }, { header: "Date", accessorFn: (row) => (row as unknown as { date: string }).date }, ...csv, { header: "Status", accessorFn: (row) => statusLabel(row.status) }]}
            loadAll={() => exportDocumentListAction(businessId, kind, { ...state, ...(employeeId ? { employeeId } : {}) }) as Promise<{ rows?: Row[]; error?: string }>} />
          {dropdown}
        </div>
      </ListToolbar>
      {(query || status || period || fromDate || toDate) && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {period && <FilterChip onRemove={() => setFilter("type", "")}>Month: {periodLabel(period)}</FilterChip>}
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {statusLabel(status)}</FilterChip>}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable table={table} density={density} framed={false} minWidth="min-w-table-lg" noResultsMessage={`No ${noun} match`} onClearFilters={resetFilters} getRowHref={(row: Row) => `${base}/${openId(row)}`} />
        {list.total > 0 && (
          <TableTotalsBar count={list.total} itemLabel={noun}
            metrics={metrics.map((metric) => ({ label: metric.label, value: formatMoney(totals?.[metric.key] ?? 0, currency), tone: metric.tone === "danger" && !totals?.[metric.key] ? "default" : metric.tone ?? "default" }))} />
        )}
        <ClientListPagination info={list} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
