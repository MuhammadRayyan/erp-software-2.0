"use client";

import { useMemo, type ReactNode } from "react";
import { useTable } from "@tanstack/react-table";
import { useColumns } from "@/components/columns-dropdown";
import { DensityToggle } from "@/components/density-toggle";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ClientListPagination } from "@/components/list-pagination";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, StatusFilterSelect } from "@/components/list-toolbar";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { clientListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate } from "@/core/format";
import { useUrlListState, type ClientListFilterKey } from "@/hooks/use-url-list-state";
import type { ListSortDir } from "@/lib/list-query-params";
import type { CsvColumn } from "@/lib/export-csv";

export type SimpleListFilter<T> = {
  /** Its name in the address. */
  key: ClientListFilterKey;
  /** "Status": in the chip of an active filter. */
  label: string;
  /** "All statuses". */
  all: string;
  options: { value: string; label: string }[];
  matches: (row: T, value: string) => boolean;
};

/**
 * A whole list with everything a list has in this app: search, filters and
 * their chips, sorting, columns, density, CSV and pages, for lists whose rows
 * are all loaded. Filters and sorting live in the address, so Back and a
 * shared link keep them. Lists with row selection or server paging compose
 * the same pieces themselves (invoice-list-table.tsx).
 */
export function SimpleList<T extends { id: string }>({
  storageKey,
  businessId,
  serverSnapshot,
  rows: all,
  columns,
  noun,
  searchText,
  filters = [],
  dateOf,
  defaultSort,
  defaultDir = "asc",
  csv,
  rowHref,
  onRowClick,
  minWidth = "min-w-table-lg",
  actions,
}: {
  storageKey: string;
  /** Column choices are saved per business; the platform admin's stay in the browser. */
  businessId?: string;
  serverSnapshot?: ColumnVisibility;
  rows: T[];
  columns: any[];
  /** What the rows are, in the plural: "bank rules". */
  noun: string;
  searchText: (row: T) => string;
  filters?: SimpleListFilter<T>[];
  /** Gives the list a date range: the row's date (YYYY-MM-DD). */
  dateOf?: (row: T) => string;
  defaultSort?: string;
  defaultDir?: ListSortDir;
  csv?: CsvColumn<T>[];
  rowHref?: (row: T) => string | undefined;
  /** For rows that open a dialog instead of a page. */
  onRowClick?: (row: T) => void;
  minWidth?: string;
  /** Shown after the CSV, density and columns buttons, such as "New" where the page has no header for it. */
  actions?: ReactNode;
}) {
  const { density } = useTableDensity();
  const { state, query, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters, buildPagination } = useUrlListState({ defaultSort, defaultDir });
  const active = filters.filter((filter) => state[filter.key]);

  const rows = useMemo(() => {
    const words = query.trim().toLowerCase();
    const inRange = (row: T) => !dateOf || ((!fromDate || dateOf(row) >= fromDate) && (!toDate || dateOf(row) <= toDate));
    return all.filter((row) => inRange(row) && filters.every((filter) => !state[filter.key] || filter.matches(row, state[filter.key])) && (!words || searchText(row).toLowerCase().includes(words)));
  }, [all, filters, state, query, searchText, dateOf, fromDate, toDate]);

  const { pagination, paginationInfo } = buildPagination(rows.length);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey, businessId: businessId ?? "", serverSnapshot, columns });
  const table = useTable({
    features: clientListTableFeatures,
    data: rows,
    columns,
    state: { sorting, pagination, columnVisibility, columnOrder },
    onSortingChange,
  });

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder={`Search ${noun}…`} ariaLabel={`Search ${noun}`} />
        {filters.map((filter) => (
          <StatusFilterSelect key={filter.key} value={state[filter.key]} onChange={(value) => setFilter(filter.key, value)} ariaLabel={`Filter by ${filter.label.toLowerCase()}`} options={[{ value: "", label: filter.all }, ...filter.options]} />
        ))}
        {dateOf ? <DateRangeFilter fromDate={fromDate} toDate={toDate} onFromChange={(value) => setFilter("from", value)} onToChange={(value) => setFilter("to", value)} /> : null}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          {csv ? <ExportCsvButton size="sm" filename={storageKey} data={rows} columns={csv} /> : null}
          <DensityToggle />
          {dropdown}
          {actions}
        </div>
      </ListToolbar>
      {active.length > 0 || query || (dateOf && (fromDate || toDate)) ? (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {active.map((filter) => (
            <FilterChip key={filter.key} onRemove={() => setFilter(filter.key, "")}>
              {filter.label}: {filter.options.find((option) => option.value === state[filter.key])?.label ?? state[filter.key]}
            </FilterChip>
          ))}
          {dateOf && fromDate ? <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip> : null}
          {dateOf && toDate ? <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip> : null}
          {query ? <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip> : null}
        </ActiveFiltersRow>
      ) : null}
      <ListTableCard>
        <DataTable table={table} density={density} framed={false} minWidth={minWidth} getRowHref={rowHref} onRowClick={onRowClick} noResultsMessage={`No ${noun} match`} onClearFilters={resetFilters} />
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
