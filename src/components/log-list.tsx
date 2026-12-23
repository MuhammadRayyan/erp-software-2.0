"use client";

import { useMemo } from "react";
import { usePathname, useSearchParams } from "next/navigation";
import { useTable } from "@tanstack/react-table";
import { debounce, useQueryStates } from "nuqs";
import { useColumns } from "@/components/columns-dropdown";
import { DensityToggle } from "@/components/density-toggle";
import { EmptyState } from "@/components/empty-state";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ListPagination, type PaginationInfo } from "@/components/list-pagination";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import type { SelectOption } from "@/components/ui/select";
import { serverListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { formatDate } from "@/core/format";
import type { CsvColumn } from "@/lib/export-csv";
import { logListParsers, resolveNextSortFromUpdater, toSortingState } from "@/lib/list-query-params";

export type LogFilter = {
  /** Its name in the address. */
  key: "user" | "business" | "action" | "type" | "level";
  /** "Action": in the chip of an active filter. */
  label: string;
  /** What the list shows without it: "All actions". */
  all: string;
  options: SelectOption[];
};

/**
 * A log as the app's standard list: search, filters and their chips, dates,
 * sorting, columns, density, CSV and pages. The activity log, the audit log
 * and the error log all use it. The server filters, sorts and pages the rows
 * from the address (`loadLogListParams`), so a log can grow without limit.
 */
export function LogList<T extends { id: string }>({
  storageKey,
  businessId,
  serverSnapshot,
  rows,
  pagination,
  columns,
  noun,
  empty,
  filters,
  csv,
  rowHref,
  onRowClick,
}: {
  storageKey: string;
  /** Column choices are saved per business; the platform admin's stay in the browser. */
  businessId?: string;
  serverSnapshot?: ColumnVisibility;
  /** One page of rows. */
  rows: T[];
  pagination: PaginationInfo;
  columns: any[];
  /** What the rows are, in the plural: "errors". */
  noun: string;
  /** Said when nothing is recorded yet. */
  empty: string;
  filters: LogFilter[];
  csv: CsvColumn<T>[];
  rowHref?: (row: T) => string | undefined;
  /** For rows that open a dialog instead of a page. */
  onRowClick?: (row: T) => void;
}) {
  const pathname = usePathname() ?? "";
  const searchParams = useSearchParams();
  const { density } = useTableDensity();
  const [state, setState] = useQueryStates(logListParsers, { shallow: false, history: "replace", scroll: false });
  const sorting = useMemo(() => toSortingState(state.sort, state.dir), [state.sort, state.dir]);
  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey, businessId: businessId ?? "", serverSnapshot, columns });
  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    state: { sorting, columnVisibility, columnOrder },
    onSortingChange: (updater) => {
      const next = resolveNextSortFromUpdater(updater, state.sort, state.dir, "desc");
      void setState({ sort: next.sort, dir: next.sort ? next.dir : null, page: 1 });
    },
    manualSorting: true,
    manualPagination: true,
  });

  const set = (patch: Partial<Record<"q" | "from" | "to" | LogFilter["key"], string>>) => void setState({ ...patch, page: 1 });
  const active = filters.filter((filter) => state[filter.key]);
  const filtered = Boolean(active.length > 0 || state.q || state.from || state.to);
  const clear = () => set({ q: "", from: "", to: "", ...Object.fromEntries(filters.map((filter) => [filter.key, ""])) });

  return (
    <div>
      <ListToolbar>
        <SearchInput
          value={state.q}
          onChange={(value) => void setState({ q: value, page: 1 }, { limitUrlUpdates: value ? debounce(300) : undefined })}
          placeholder={`Search ${noun}…`}
          ariaLabel={`Search ${noun}`}
        />
        {filters.map((filter) => (
          <ToolbarSelect
            key={filter.key}
            value={state[filter.key]}
            onChange={(value) => set({ [filter.key]: value })}
            ariaLabel={filter.label}
            className="max-w-52"
            options={[{ value: "", label: filter.all }, ...filter.options]}
          />
        ))}
        <DateRangeFilter fromDate={state.from} toDate={state.to} onFromChange={(value) => set({ from: value })} onToChange={(value) => set({ to: value })} />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename={storageKey} data={rows} totalCount={pagination.total} columns={csv} />
          <DensityToggle />
          {dropdown}
        </div>
      </ListToolbar>
      {filtered ? (
        <ActiveFiltersRow onClearAll={clear}>
          {active.map((filter) => (
            <FilterChip key={filter.key} onRemove={() => set({ [filter.key]: "" })}>
              {filter.label}: {filter.options.find((option) => option.value === state[filter.key])?.label ?? state[filter.key]}
            </FilterChip>
          ))}
          {state.from ? <FilterChip onRemove={() => set({ from: "" })}>From: {formatDate(state.from)}</FilterChip> : null}
          {state.to ? <FilterChip onRemove={() => set({ to: "" })}>To: {formatDate(state.to)}</FilterChip> : null}
          {state.q ? <FilterChip onRemove={() => set({ q: "" })}>Search: {state.q}</FilterChip> : null}
        </ActiveFiltersRow>
      ) : null}
      {rows.length === 0 && !filtered ? (
        <EmptyState title={empty} />
      ) : (
        <ListTableCard>
          <DataTable table={table} density={density} framed={false} minWidth="min-w-table-xl" getRowHref={rowHref} onRowClick={onRowClick} noResultsMessage={`No matching ${noun}`} onClearFilters={clear} />
          <ListPagination pathname={pathname} searchParams={new URLSearchParams(searchParams.toString())} info={pagination} />
        </ListTableCard>
      )}
    </div>
  );
}
