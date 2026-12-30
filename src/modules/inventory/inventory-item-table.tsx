"use client";

import { useActionPermission } from "@/components/permissions-provider";
import { useMemo } from "react";
import Link from "@/components/ui/link";
import { useTable } from "@tanstack/react-table";
import { clientListTableFeatures } from "@/components/ui/table-features";
import { useColumns } from "@/components/columns-dropdown";
import { ClientListPagination } from "@/components/list-pagination";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { ActiveFiltersRow, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { StatusBadge } from "@/components/status-badge";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useTableDensity } from "@/components/use-table-density";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatMoney, minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import { formatQuantityMicros, formatUnitCostMicros } from "./inventory-format";
import { InventoryItemRowActions } from "./inventory-item-row-actions";

export type InventoryItemRow = {
  id: string;
  sku: string | null;
  name: string;
  unit_name: string;
  item_type: string;
  sales_price_minor: number | null;
  purchase_price_minor: number | null;
  quantity_micros: number;
  average_unit_cost_micros: number;
  value_minor: number;
  to_receive_micros: number;
  to_deliver_micros: number;
  is_active: number | boolean;
};

/** A service, unless something of it is left in stock from before services were told apart. */
const noStock = (item: InventoryItemRow) => item.item_type === "S" && Number(item.quantity_micros) === 0;

export function InventoryItemTable({
  businessId,
  currency,
  items,
  showStock,
  serverSnapshot,
}: {
  businessId: string;
  currency: string;
  items: InventoryItemRow[];
  /** The business keeps stock (`keepsStock`). */
  showStock: boolean;
  serverSnapshot?: ColumnVisibility;
}) {
  const { density } = useTableDensity();
  const costs = useActionPermission("view", "costs");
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
    return items.filter((item) => {
      const active = Boolean(item.is_active);
      if (status === "active" && !active) return false;
      if (status === "inactive" && active) return false;
      if (!q) return true;
      return `${item.sku ?? ""} ${item.name} ${item.unit_name}`.toLowerCase().includes(q);
    });
  }, [items, query, status]);

  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "sku",
        header: "SKU",
        meta: { className: "tabular text-muted-foreground" },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => row.original.sku ?? "—",
      },
      {
        accessorKey: "name",
        header: "Item",
        meta: { name: true },
        enableHiding: false,
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <>
            <Link href={`/b/${businessId}/inventory/items/${row.original.id}`} className="font-medium text-primary hover:underline">
              {row.original.name}
            </Link>
            <span className="ml-2 text-xs text-muted-foreground">{row.original.unit_name}</span>
          </>
        ),
      },
      {
        accessorKey: "sales_price_minor",
        header: "Sales price",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <span className="money">{row.original.sales_price_minor == null ? "—" : formatMoney(Number(row.original.sales_price_minor), currency)}</span>
        ),
      },
      ...(costs ? [{
        accessorKey: "purchase_price_minor",
        header: "Purchase price",
        meta: { numeric: true, defaultHidden: showStock },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <span className="money">{row.original.purchase_price_minor == null ? "—" : formatMoney(Number(row.original.purchase_price_minor), currency)}</span>
        ),
      }] : []),
      ...(showStock ? [{
        accessorKey: "quantity_micros",
        header: "On hand",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <span className="money">
            {noStock(row.original) ? "—" : `${formatQuantityMicros(Number(row.original.quantity_micros))} ${row.original.unit_name}`}
          </span>
        ),
      },
      ...(costs ? [{
        accessorKey: "average_unit_cost_micros",
        header: "Avg cost",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <span className="money">{noStock(row.original) ? "—" : formatUnitCostMicros(Number(row.original.average_unit_cost_micros), currency)}</span>
        ),
      },
      {
        accessorKey: "value_minor",
        header: "Value",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <span className="money">{noStock(row.original) ? "—" : formatMoney(Number(row.original.value_minor), currency)}</span>
        ),
      }] : []),
      {
        accessorKey: "to_receive_micros",
        header: "To receive",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <span className="money">{noStock(row.original) ? "—" : formatQuantityMicros(Number(row.original.to_receive_micros))}</span>
        ),
      },
      {
        accessorKey: "to_deliver_micros",
        header: "To deliver",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <span className="money">{noStock(row.original) ? "—" : formatQuantityMicros(Number(row.original.to_deliver_micros))}</span>
        ),
      }] : []),
      {
        accessorKey: "is_active",
        header: "Status",
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <StatusBadge status={row.original.is_active ? "active" : "inactive"} />
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-16 text-right" },
        cell: ({ row }: { row: { original: InventoryItemRow } }) => (
          <InventoryItemRowActions businessId={businessId} itemId={row.original.id} itemName={row.original.name} active={Boolean(row.original.is_active)} inStock={showStock && !noStock(row.original)} />
        ),
      },
    ],
    [businessId, currency, showStock, costs],
  );

  const { pagination, paginationInfo } = buildPagination(rows.length);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "inventory-items", businessId, serverSnapshot, columns });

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
  const activeCount = useMemo(() => rows.filter((r) => Boolean(r.is_active)).length, [rows]);

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(val) => setFilter("q", val)} placeholder="Search items or SKU…" ariaLabel="Search inventory items" />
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
            filename={`inventory-items-${getBusinessTodayIso()}.csv`}
            data={rows}
            columns={[
              { header: "SKU", accessorKey: "sku" },
              { header: "Item Name", accessorKey: "name" },
              { header: "Unit", accessorKey: "unit_name" },
              { header: "Sales Price", accessorFn: (r: InventoryItemRow) => (r.sales_price_minor == null ? "" : minorToDecimalString(Number(r.sales_price_minor), currency)) },
              ...(costs ? [{ header: "Purchase Price", accessorFn: (r: InventoryItemRow) => (r.purchase_price_minor == null ? "" : minorToDecimalString(Number(r.purchase_price_minor), currency)) }] : []),
              ...(showStock ? [
                { header: "On Hand", accessorFn: (r: InventoryItemRow) => formatQuantityMicros(Number(r.quantity_micros)) },
                ...(costs ? [{ header: "Valuation", accessorFn: (r: InventoryItemRow) => minorToDecimalString(Number(r.value_minor || 0), currency) }] : []),
              ] : []),
              { header: "Status", accessorFn: (r: InventoryItemRow) => (r.is_active ? "Active" : "Inactive") },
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
          minWidth="min-w-table-xl"
          noResultsMessage="No inventory items match"
          onClearFilters={clearFilters}
          getRowHref={(row: InventoryItemRow) => `/b/${businessId}/inventory/items/${row.id}`}
        />
        {rows.length > 0 && (
          <TableTotalsBar
            count={rows.length}
            itemLabel="items"
            metrics={[
              { label: "Active", value: String(activeCount), tone: "success" },
              ...(showStock && costs ? [{ label: "Total value", value: formatMoney(totalValue, currency), tone: "primary" as const }] : []),
            ]}
          />
        )}
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
