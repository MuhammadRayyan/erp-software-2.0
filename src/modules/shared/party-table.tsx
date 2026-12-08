"use client";

import { useMemo, useState, useTransition, type ReactNode } from "react";
import type { RowSelectionState } from "@tanstack/react-table";
import {
  useLegacyTable as useTable,
  getCoreRowModel as createCoreRowModel,
} from "@tanstack/react-table/legacy";
import { debounce, useQueryStates } from "nuqs";
import { MoreHorizontal, FileEdit, BookOpenText } from "lucide-react";
import Link from "@/components/ui/link";
import { BatchDocumentActions } from "@/components/batch/batch-document-actions";
import { BatchActiveButtons } from "@/components/batch/batch-active-buttons";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { selectionColumn } from "@/components/batch/selection-column";
import { useActionPermission } from "@/components/permissions-provider";
import { Badge } from "@/components/ui/badge";
import { ListToolbar, SearchInput, ToolbarSelect, ActiveFiltersRow, FilterChip } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useColumns } from "@/components/columns-dropdown";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { DensityToggle } from "@/components/density-toggle";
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

/** One customer or supplier list row; modules map their own fields onto it. */
export type PartyTableRow = { id: string; name: string; email: string | null; isActive: boolean };

/**
 * A module-specific column between Email and Status (customer Phone, supplier Outstanding).
 * `id` is the column id: it keys saved column choices and sort links, so never rename it.
 */
export type PartyTableExtraColumn<T extends PartyTableRow> = {
  id: string;
  label: string;
  numeric?: boolean;
  muted?: boolean;
  cell: (row: T) => ReactNode;
  csv: (row: T) => string;
};

export type PartyTableConfig = {
  /** "customer" / "supplier": menu, batch and empty-state text. */
  noun: "customer" | "supplier";
  /** Plural, also the list path segment, CSV file name and column-visibility key. */
  plural: "customers" | "suppliers";
  /** Batch activate/deactivate server action. */
  setActive: (businessId: string, ids: string[], active: boolean) => Promise<BatchActionResult>;
};

export type PartyListSummary = { unfilteredTotal: number; filteredTotal: number; activeCount: number };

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
}) {
  const { noun, plural } = config;
  const nouns = useMemo(() => ({ one: noun, many: plural }), [noun, plural]);
  const nounTitle = noun === "customer" ? "Customer" : "Supplier";
  const basePath = `/b/${businessId}/${plural}`;

  const { density } = useTableDensity(businessId);
  const canEditPerm = useActionPermission("edit");

  const [, startTransition] = useTransition();
  const [urlState, setUrlState] = useQueryStates(directoryListParsers, {
    shallow: false,
    history: "replace",
    scroll: false,
    startTransition,
  });

  const query = urlState.q;
  const statusFilter = urlState.status;
  const sorting = useMemo(
    () => toSortingState(urlState.sort, urlState.dir),
    [urlState.sort, urlState.dir],
  );

  // Memoized so the shared visibility hook sees a stable defaults reference.
  const initialColumns = useMemo(
    () => ({
      email: true,
      ...Object.fromEntries(extraColumns.map((column) => [column.id, true])),
      status: true,
      ...Object.fromEntries(customFields.map((field) => [field.id, true])),
    }),
    [extraColumns, customFields],
  );

  const columnLabels = useMemo(() => {
    const labels: Record<string, string> = { email: "Email" };
    for (const column of extraColumns) labels[column.id] = column.label;
    labels.status = "Status";
    for (const field of customFields) labels[field.id] = field.name;
    return labels;
  }, [extraColumns, customFields]);

  const { columns: colVisibility, dropdown } = useColumns({
    storageKey: plural,
    businessId,
    serverSnapshot,
    initial: initialColumns,
    labels: columnLabels,
  });

  const rows = useMemo(
    () => inputRows.map((row) => ({ ...row, customValues: customValues[row.id] })),
    [inputRows, customValues],
  );

  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const exportColumns = useMemo<CsvColumn<T>[]>(() => [
    { header: "Name", accessorKey: "name" },
    { header: "Email", accessorFn: (r) => r.email ?? "" },
    ...extraColumns.map((column) => ({ header: column.label, accessorFn: column.csv })),
    { header: "Status", accessorFn: (r) => (r.isActive ? "Active" : "Inactive") },
  ], [extraColumns]);

  const setActive = (ids: string[], value: boolean) => config.setActive(businessId, ids, value);

  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "name",
        header: "Name",
        cell: ({ row }: any) => (
          <Link className="font-medium text-primary hover:underline" href={`${basePath}/${row.original.id}`}>
            {row.original.name}
          </Link>
        ),
      },
      {
        accessorKey: "email",
        header: "Email",
        meta: { className: "text-muted-foreground" },
        cell: ({ row }: any) => row.original.email || "—",
      },
      ...extraColumns.map((column) => ({
        accessorKey: column.id,
        header: column.label,
        meta: column.numeric ? { numeric: true } : column.muted ? { className: "text-muted-foreground" } : undefined,
        cell: ({ row }: any) => column.cell(row.original),
      })),
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }: any) => (
          <Badge tone={row.original.isActive ? "success" : "neutral"}>
            {row.original.isActive ? "Active" : "Inactive"}
          </Badge>
        ),
      },
      ...customFields.map((field) => ({
        accessorKey: field.id,
        header: field.name,
        enableSorting: false,
        meta: { className: "text-muted-foreground" },
        cell: ({ row }: any) => formatCustomFieldValue(field.fieldType, row.original.customValues?.[field.id]),
      })),
      {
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
                    <Link href={`${basePath}/${party.id}/edit`}>
                      <FileEdit className="size-4 text-muted-foreground" /> Edit {nounTitle}
                    </Link>
                  </DropdownMenuItem>
                  <DropdownMenuItem asChild>
                    <Link href={`${basePath}/${party.id}/statement`}>
                      <BookOpenText className="size-4 text-muted-foreground" /> Statement
                    </Link>
                  </DropdownMenuItem>
                  {canEditPerm && <DropdownMenuSeparator />}
                  <RowActiveMenuItem id={party.id} active={party.isActive} noun={nouns} setActive={(ids, value) => config.setActive(businessId, ids, value)} />
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    ],
    [basePath, businessId, canEditPerm, config, customFields, extraColumns, nounTitle, nouns],
  );

  const tableColumns = useMemo(() => [selectionColumn<T>((row) => row.name), ...columns], [columns]);

  const table = useTable({
    data: rows,
    columns: tableColumns,
    manualSorting: true,
    getRowId: (row: T) => row.id,
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    state: {
      sorting,
      columnVisibility: colVisibility,
      rowSelection,
    },
    onSortingChange: (updater) => {
      const next = resolveNextSortFromUpdater(updater, urlState.sort, urlState.dir, "asc");
      void setUrlState({ sort: next.sort, dir: next.dir, page: 1 });
    },
    getCoreRowModel: createCoreRowModel(),
  });

  const clearFilters = () => {
    void setUrlState({ q: "", status: "", page: 1 });
  };
  const hasActiveFilter = Boolean(query || statusFilter);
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
          options={[
            { value: "", label: "All statuses" },
            { value: "active", label: "Active only" },
            { value: "inactive", label: "Inactive only" },
          ]}
        />
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <ExportCsvButton
            size="sm"
            filename={plural}
            data={inputRows}
            totalCount={summary.filteredTotal}
            columns={exportColumns}
          />
          <DensityToggle businessId={businessId} />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {statusFilter && (
            <FilterChip onRemove={() => void setUrlState({ status: "", page: 1 })}>
              Status: {statusFilter === "inactive" ? "Inactive only" : "Active only"}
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
            filteredCount={summary.filteredTotal}
            totalCount={summary.unfilteredTotal}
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
        <BatchActiveButtons
          selected={selected}
          isActive={(row) => row.isActive}
          noun={nouns}
          setActive={setActive}
          onDone={() => setRowSelection({})}
        />
      </BatchDocumentActions>
    </>
  );
}
