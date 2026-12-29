"use client";

import { DetourLink } from "@/components/detour-link";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { serverListTableFeatures } from "@/components/ui/table-features";
import { debounce, useQueryStates } from "nuqs";
import { MoreHorizontal, FileEdit, BookOpenText, Trash2 } from "lucide-react";
import Link from "@/components/ui/link";
import { BatchDocumentActions } from "@/components/batch/batch-document-actions";
import { BatchActiveButtons } from "@/components/batch/batch-active-buttons";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { RowDeleteMenuItem, useDeleteRecords } from "@/components/batch/use-delete-records";
import { selectionColumn } from "@/components/batch/selection-column";
import { useActionPermission } from "@/components/permissions-provider";
import { Badge } from "@/components/ui/badge";
import { ListToolbar, SearchInput, ToolbarSelect, ActiveFiltersRow, FilterChip } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useColumns } from "@/components/columns-dropdown";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useTableDensity } from "@/components/use-table-density";
import { TableTotalsBar, type TableTotalMetric } from "@/components/table-totals-bar";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatCustomFieldValue, type CustomFieldColumn } from "@/modules/custom-fields/custom-field-display";
import type { BatchActionResult } from "@/modules/shared/batch";
import type { CsvColumn } from "@/lib/export-csv";
import {
  directoryListParsers,
  resolveNextSortFromUpdater,
  toSortingState,
} from "@/lib/list-query-params";

/** One customer, supplier or employee list row; modules map their own fields onto it. */
export type PartyTableRow = { id: string; name: string; email: string | null; isActive: boolean };

/**
 * A module-specific column between Name (or Email) and Status (customer Phone, supplier Outstanding).
 * `id` is the column id: it keys saved column choices and sort links, so never rename it.
 */
export type PartyTableExtraColumn<T extends PartyTableRow> = {
  id: string;
  label: string;
  numeric?: boolean;
  muted?: boolean;
  /** Offered in the column list, not shown until chosen. */
  defaultHidden?: boolean;
  /** Off for figures the database can't order by. */
  sortable?: boolean;
  cell: (row: T) => ReactNode;
  /** Its value in the CSV, or several CSV columns of its own. */
  csv: ((row: T) => string) | CsvColumn<T>[];
};

export type PartyTableConfig = {
  /** Menu, batch and empty-state text. */
  noun: "customer" | "supplier" | "employee";
  /** Plural, also the list path segment, CSV file name and column-visibility key. */
  plural: "customers" | "suppliers" | "employees";
  /** The list's path when it is not the plural ("payroll/employees"). */
  path?: string;
  /** Leaves out the Email column and the Statement menu entry (employees). */
  internal?: boolean;
  /** The status filter in place of all, active and inactive; the first has the empty value. */
  statuses?: { value: string; label: string }[];
  /** What the status of a row reads, where it is more than active or inactive. */
  statusOf?: (row: any) => { label: string; tone: "success" | "neutral" };
  /** Every row the filters match, for a CSV of more than one page. */
  loadAll?: (businessId: string, query: { q: string; status: string; departmentId: string; sort: string; dir: "asc" | "desc" }) => Promise<{ rows?: any[]; error?: string }>;
  /** Batch activate/deactivate server action. */
  setActive: (businessId: string, ids: string[], active: boolean) => Promise<BatchActionResult>;
};

export type PartyListSummary = { unfilteredTotal: number; filteredTotal: number; activeCount: number };

const STATUSES = [{ value: "", label: "All statuses" }, { value: "active", label: "Active only" }, { value: "inactive", label: "Inactive only" }];
const activeOrNot = (row: PartyTableRow): { label: string; tone: "success" | "neutral" } => (row.isActive ? { label: "Active", tone: "success" } : { label: "Inactive", tone: "neutral" });

export function PartyTable<T extends PartyTableRow>({
  businessId,
  rows: inputRows,
  config,
  extraColumns,
  extraMetrics = [],
  summary,
  customFields = [],
  customValues = {},
  serverSnapshot,
  footer,
  departments,
  rowMenu,
  batchActions,
  onDeactivate,
  nameBadge,
}: {
  businessId: string;
  rows: T[];
  config: PartyTableConfig;
  extraColumns: PartyTableExtraColumn<T>[];
  extraMetrics?: TableTotalMetric[];
  summary: PartyListSummary;
  customFields?: CustomFieldColumn[];
  customValues?: Record<string, Record<string, string>>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
  /** Gives the list a department filter (employees). */
  departments?: { value: string; label: string }[];
  /** More entries in a row's menu, after Edit. */
  rowMenu?: (row: T) => ReactNode;
  /** More buttons while rows are ticked. */
  batchActions?: (selected: T[], clear: () => void) => ReactNode;
  /** Asks something first instead of deactivating at once. */
  onDeactivate?: (rows: T[], clear: () => void) => void;
  /** Something to look at, beside the name. */
  nameBadge?: (row: T) => ReactNode;
}) {
  const { noun, plural, internal = false } = config;
  const nouns = useMemo(() => ({ one: noun, many: plural }), [noun, plural]);
  const basePath = `/b/${businessId}/${config.path ?? plural}`;

  const { density } = useTableDensity();
  const canEditPerm = useActionPermission("edit");
  const canCreate = useActionPermission("create");
  const canDelete = useActionPermission("delete");
  const canExport = useActionPermission("export");
  // Everyone may open a statement; without one, the menu is there only for who can use something in it.
  const hasMenu = !internal || canEditPerm || canDelete || Boolean(rowMenu && canCreate);
  const canSelect = canEditPerm || canDelete || canExport;

  const [, startTransition] = useTransition();
  const [urlState, setUrlState] = useQueryStates(directoryListParsers, {
    shallow: false,
    history: "replace",
    scroll: false,
    startTransition,
  });

  const query = urlState.q;
  const statusFilter = urlState.status;
  const departmentId = departments ? urlState.departmentId : "";
  const statusOptions = config.statuses ?? STATUSES;
  const statusOf = config.statusOf ?? activeOrNot;
  const sorting = useMemo(
    () => toSortingState(urlState.sort, urlState.dir),
    [urlState.sort, urlState.dir],
  );

  const rows = useMemo(
    () => inputRows.map((row) => ({ ...row, customValues: customValues[row.id] })),
    [inputRows, customValues],
  );

  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const exportColumns = useMemo<CsvColumn<T>[]>(() => [
    { header: "Name", accessorKey: "name" },
    ...(internal ? [] : [{ header: "Email", accessorFn: (r: T) => r.email ?? "" }]),
    ...extraColumns.flatMap(({ label, csv }): CsvColumn<T>[] => (typeof csv === "function" ? [{ header: label, accessorFn: csv }] : csv)),
    { header: "Status", accessorFn: (r) => statusOf(r).label },
  ], [extraColumns, internal, statusOf]);

  const { askDelete, dialog } = useDeleteRecords(businessId, noun);
  const setActive = (ids: string[], value: boolean) => config.setActive(businessId, ids, value);

  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        meta: { name: true },
        enableHiding: false,
        cell: ({ row }: any) => (
          <span className="inline-flex flex-wrap items-center gap-x-2 gap-y-1">
            <Link className="font-medium text-primary hover:underline" href={`${basePath}/${row.original.id}`}>
              {row.original.name}
            </Link>
            {nameBadge?.(row.original)}
          </span>
        ),
      },
      ...(internal ? [] : [{
        accessorKey: "email",
        header: "Email",
        meta: { className: "text-muted-foreground" },
        cell: ({ row }: any) => row.original.email || "—",
      }]),
      ...extraColumns.map((column) => ({
        accessorKey: column.id,
        header: column.label,
        enableSorting: column.sortable !== false,
        meta: { numeric: column.numeric, className: column.muted ? "text-muted-foreground" : undefined, defaultHidden: column.defaultHidden },
        cell: ({ row }: any) => column.cell(row.original),
      })),
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }: any) => (
          <Badge tone={statusOf(row.original).tone}>{statusOf(row.original).label}</Badge>
        ),
      },
      ...customFields.map((field) => ({
        accessorKey: field.id,
        header: field.name,
        enableSorting: false,
        meta: { className: "text-muted-foreground" },
        cell: ({ row }: any) => formatCustomFieldValue(field.fieldType, row.original.customValues?.[field.id]),
      })),
      ...(hasMenu ? [{
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        meta: { className: "w-12 text-right" },
        enableSorting: false,
        enableHiding: false,
        cell: ({ row }: any) => {
          const party = row.original;
          return (
            <div className="flex items-center justify-end gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${party.name}`}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  <DropdownMenuItem permission="edit" asChild>
                    <DetourLink href={`${basePath}/${party.id}/edit`}>
                      <FileEdit className="size-4 text-muted-foreground" /> Edit {noun}
                    </DetourLink>
                  </DropdownMenuItem>
                  {!internal && (
                    <DropdownMenuItem asChild>
                      <Link href={`${basePath}/${party.id}?tab=statement`}>
                        <BookOpenText className="size-4 text-muted-foreground" /> Statement
                      </Link>
                    </DropdownMenuItem>
                  )}
                  {rowMenu?.(party)}
                  {canEditPerm && <DropdownMenuSeparator />}
                  <RowActiveMenuItem id={party.id} active={party.isActive} noun={nouns} setActive={(ids, value) => config.setActive(businessId, ids, value)} onDeactivate={onDeactivate && (() => onDeactivate([party], () => {}))} />
                  <RowDeleteMenuItem onSelect={() => askDelete([party])} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      }] : []),
    ],
    [askDelete, basePath, businessId, canEditPerm, config, customFields, extraColumns, hasMenu, internal, nameBadge, noun, nouns, onDeactivate, rowMenu, statusOf],
  );

  const tableColumns = useMemo(() => (canSelect ? [selectionColumn<T>((row) => row.name), ...columns] : columns), [canSelect, columns]);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: plural, businessId, serverSnapshot, columns: tableColumns });

  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns: tableColumns,
    manualSorting: true,
    getRowId: (row: T) => row.id,
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    state: {
      sorting,
      columnVisibility,
      columnOrder,
      rowSelection,
    },
    onSortingChange: (updater) => {
      const next = resolveNextSortFromUpdater(updater, urlState.sort, urlState.dir, "asc");
      void setUrlState({ sort: next.sort, dir: next.dir, page: 1 });
    },
  });

  const clearFilters = () => {
    void setUrlState({ q: "", status: "", departmentId: "", page: 1 });
  };
  const hasActiveFilter = Boolean(query || statusFilter || departmentId);
  const selected = rows.filter((row) => rowSelection[row.id]);

  return (
    <>
      <ListToolbar>
        <SearchInput
          value={query}
          onChange={(value) => {
            void setUrlState({ q: value, page: 1 }, { limitUrlUpdates: value ? debounce(250) : undefined });
          }}
          placeholder={`Search ${plural}…`}
          ariaLabel={`Search ${plural}`}
        />
        <ToolbarSelect
          value={statusFilter}
          onChange={(value) => void setUrlState({ status: value, page: 1 })}
          ariaLabel="Filter by status"
          options={statusOptions}
        />
        {departments && departments.length > 0 && (
          <ToolbarSelect
            value={departmentId}
            onChange={(value) => void setUrlState({ departmentId: value, page: 1 })}
            ariaLabel="Filter by department"
            options={[{ value: "", label: "All departments" }, ...departments]}
          />
        )}
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <ExportCsvButton
            size="sm"
            filename={plural}
            data={inputRows}
            totalCount={summary.filteredTotal}
            columns={exportColumns}
            loadAll={config.loadAll && (() => config.loadAll!(businessId, { q: query, status: statusFilter, departmentId, sort: urlState.sort, dir: urlState.dir }))}
          />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {statusFilter && (
            <FilterChip onRemove={() => void setUrlState({ status: "", page: 1 })}>
              Status: {statusOptions.find((option) => option.value === statusFilter)?.label ?? statusFilter}
            </FilterChip>
          )}
          {departmentId && (
            <FilterChip onRemove={() => void setUrlState({ departmentId: "", page: 1 })}>
              Department: {departments?.find((option) => option.value === departmentId)?.label ?? "—"}
            </FilterChip>
          )}
          {query && <FilterChip onRemove={() => void setUrlState({ q: "", page: 1 })}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-lg"
          getRowHref={(row: T) => `${basePath}/${row.id}`}
          noResultsMessage={`No ${plural} match these filters`}
          noResultsSubtext="Clear the search or active-status filter."
          onClearFilters={clearFilters}
        />
        {summary.filteredTotal > 0 && (
          <TableTotalsBar
            count={summary.filteredTotal}
            itemLabel={plural}
            metrics={[
              { label: "Active", value: String(summary.activeCount), tone: "primary" },
              ...extraMetrics,
            ]}
          />
        )}
        {footer}
      </ListTableCard>
      <BatchDocumentActions
        selected={selected}
        totalCount={rows.length}
        noun={nouns}
        statusOf={(row) => (row.isActive ? "active" : "inactive")}
        onClear={() => setRowSelection({})}
        onSelectAll={() => table.toggleAllRowsSelected(true)}
        exportConfig={{ filename: plural, columns: exportColumns }}
      >
        {batchActions?.(selected, () => setRowSelection({}))}
        <BatchActiveButtons
          selected={selected}
          isActive={(row) => row.isActive}
          noun={nouns}
          setActive={setActive}
          onDeactivate={onDeactivate && ((rows) => onDeactivate(rows, () => setRowSelection({})))}
          onDone={() => setRowSelection({})}
        />
        <Button press permission="delete" type="button" variant="secondary" size="sm" className="h-8 gap-1.5 text-xs text-danger hover:bg-danger/10"
          onClick={() => askDelete(selected, () => setRowSelection({}))}>
          <Trash2 className="size-3.5" /> Delete ({selected.length})
        </Button>
      </BatchDocumentActions>
      {dialog}
    </>
  );
}
