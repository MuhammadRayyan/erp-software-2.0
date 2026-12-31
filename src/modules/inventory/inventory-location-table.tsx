"use client";

import { useActionPermission } from "@/components/permissions-provider";
import { useMemo } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import { useTable } from "@tanstack/react-table";
import { clientListTableFeatures } from "@/components/ui/table-features";
import { useColumns } from "@/components/columns-dropdown";
import { ClientListPagination } from "@/components/list-pagination";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { ActiveFiltersRow, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { StatusBadge } from "@/components/status-badge";
import { ListRowActions } from "@/components/list-row-actions";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { Badge } from "@/components/ui/badge";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useTableDensity } from "@/components/use-table-density";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatMoney, minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import { toast } from "@/lib/toast";
import { deleteInventoryLocationAction, setInventoryLocationsActiveAction } from "./actions";
import { formatQuantityMicros } from "./inventory-format";
import { RowActiveMenuItem } from "@/components/batch/row-active-menu-item";
import { saveAnswer } from "@/lib/action-result";

const LOCATION_NOUN = { one: "location", many: "locations" };

export type InventoryLocationRow = {
  id: string;
  code: string;
  name: string;
  is_default: number | boolean;
  quantity_micros: number;
  value_minor: number;
  is_active: number | boolean;
  /** It has stock movements or documents, so it cannot be deleted. */
  in_use: number | boolean;
};

export function InventoryLocationTable({
  businessId,
  currency,
  locations,
  serverSnapshot,
}: {
  businessId: string;
  currency: string;
  locations: InventoryLocationRow[];
  serverSnapshot?: ColumnVisibility;
}) {
  const { density } = useTableDensity();
  const costs = useActionPermission("view", "costs");
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  const {
    query,
    status,
    sorting,
    setFilter,
    setPage,
    setPageSize,
    onSortingChange,
    resetFilters,
    buildPagination,
  } = useUrlListState({ defaultSort: "name", defaultDir: "asc" });

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return locations.filter((loc) => {
      const active = Boolean(loc.is_active);
      if (status === "active" && !active) return false;
      if (status === "inactive" && active) return false;
      if (!q) return true;
      return `${loc.code} ${loc.name}`.toLowerCase().includes(q);
    });
  }, [locations, query, status]);

  const columns: any[] = useMemo(
    () => [
      { accessorKey: "code", header: "Code", meta: { className: "tabular" } },
      {
        accessorKey: "name",
        header: "Location",
        meta: { name: true },
        enableHiding: false,
        cell: ({ row }: { row: { original: InventoryLocationRow } }) => (
          <>
            <Link href={`/b/${businessId}/inventory/locations/${row.original.id}`} className="font-medium text-primary hover:underline">
              {row.original.name}
            </Link>
            {row.original.is_default ? (
              <Badge className="ml-2" tone="info">
                Default
              </Badge>
            ) : null}
          </>
        ),
      },
      {
        accessorKey: "quantity_micros",
        header: "Total quantity",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryLocationRow } }) => (
          <span className="money">{formatQuantityMicros(Number(row.original.quantity_micros))}</span>
        ),
      },
      ...(costs ? [{
        accessorKey: "value_minor",
        header: "Value",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryLocationRow } }) => (
          <span className="money">{formatMoney(Number(row.original.value_minor), currency)}</span>
        ),
      }] : []),
      {
        accessorKey: "is_active",
        header: "Status",
        cell: ({ row }: { row: { original: InventoryLocationRow } }) => (
          <StatusBadge status={row.original.is_active ? "active" : "inactive"} />
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-28 text-right" },
        cell: ({ row }: { row: { original: InventoryLocationRow } }) => (
          <ListRowActions
            name={row.original.name}
            editHref={`/b/${businessId}/inventory/locations/${row.original.id}/edit`}
            menu={row.original.is_default ? undefined : <RowActiveMenuItem id={row.original.id} active={Boolean(row.original.is_active)} noun={LOCATION_NOUN} setActive={(ids, active) => setInventoryLocationsActiveAction(businessId, ids, active)} />}
            canDelete={!row.original.is_default && !row.original.in_use}
            deletePermission="delete"
            onDelete={() => ask({
              title: `Delete ${row.original.name}?`,
              confirmLabel: "Delete location",
              onConfirm: async () => {
                const result = await saveAnswer(deleteInventoryLocationAction(businessId, row.original.id));
                if (result.error) throw new Error(result.error);
                toast.success("Location deleted");
                router.refresh();
              },
            })}
          />
        ),
      },
    ],
    [businessId, currency, ask, router, costs],
  );

  const { pagination, paginationInfo } = buildPagination(rows.length);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "inventory-locations", businessId, serverSnapshot, columns });

  const table = useTable({
    features: clientListTableFeatures,
    data: rows,
    columns,
    state: { sorting, pagination, columnVisibility, columnOrder },
    onSortingChange,
  });

  const clearFilters = resetFilters;
  const hasActiveFilter = Boolean(query || status);

  const totalValue = useMemo(() => rows.reduce((sum, r) => sum + Number(r.value_minor || 0), 0), [rows]);

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(val) => setFilter("q", val)} placeholder="Search locations or code…" ariaLabel="Search inventory locations" />
        <ToolbarSelect
          value={status}
          onChange={(val) => setFilter("status", val)}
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
            filename={`inventory-locations-${getBusinessTodayIso()}.csv`}
            data={rows}
            columns={[
              { header: "Code", accessorKey: "code" },
              { header: "Name", accessorKey: "name" },
              { header: "Total Quantity", accessorFn: (r: InventoryLocationRow) => formatQuantityMicros(Number(r.quantity_micros)) },
              ...(costs ? [{ header: "Valuation", accessorFn: (r: InventoryLocationRow) => minorToDecimalString(Number(r.value_minor || 0), currency) }] : []),
              { header: "Status", accessorFn: (r: InventoryLocationRow) => (r.is_active ? "Active" : "Inactive") },
            ]}
          />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {status === "active" ? "Active only" : "Inactive only"}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-md"
          noResultsMessage="No locations match"
          onClearFilters={clearFilters}
          getRowHref={(row: InventoryLocationRow) => `/b/${businessId}/inventory/locations/${row.id}`}
        />
        {rows.length > 0 && (
          <TableTotalsBar
            count={rows.length}
            itemLabel="locations"
            metrics={costs ? [{ label: "Total value", value: formatMoney(totalValue, currency), tone: "primary" }] : []}
          />
        )}
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
      {dialog}
    </>
  );
}
