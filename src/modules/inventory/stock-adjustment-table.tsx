"use client";

import { useActionPermission } from "@/components/permissions-provider";
import { useMemo } from "react";
import Link from "@/components/ui/link";
import { DocumentRowMenu, DocumentRowMenus } from "@/components/documents/use-document-steps";
import { useTable } from "@tanstack/react-table";
import { clientListTableFeatures } from "@/components/ui/table-features";
import { useColumns } from "@/components/columns-dropdown";
import { ClientListPagination } from "@/components/list-pagination";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useTableDensity } from "@/components/use-table-density";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatMoney, minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import { formatQuantityMicros } from "./inventory-format";

export type StockAdjustmentRow = {
  id: string;
  adjustment_number: string;
  date: string;
  item_name: string;
  /** Null while the business has only one location. */
  location_code: string | null;
  reason: string;
  quantity_delta_micros: number;
  unit_name: string;
  value_minor: number;
  document_status: string;
};

export function StockAdjustmentTable({
  businessId,
  currency,
  rows: rawRows,
  usesLocations,
  serverSnapshot,
}: {
  businessId: string;
  currency: string;
  rows: StockAdjustmentRow[];
  /** More than one location: name each adjustment's and offer the filter. */
  usesLocations: boolean;
  serverSnapshot?: ColumnVisibility;
}) {
  const { density } = useTableDensity();
  const costs = useActionPermission("view", "costs");
  const {
    query,
    status,
    category,
    fromDate,
    toDate,
    sorting,
    setFilter,
    setPage,
    setPageSize,
    onSortingChange,
    resetFilters,
    buildPagination,
  } = useUrlListState();

  const locationCode = usesLocations ? category : "";
  const locationOptions = useMemo(
    () => Array.from(new Set(rawRows.flatMap((r) => r.location_code ?? []))).sort((a, b) => a.localeCompare(b)),
    [rawRows],
  );

  const rows = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rawRows.filter((row) => (
      (!status || row.document_status === status) &&
      (!locationCode || row.location_code === locationCode) &&
      (!fromDate || row.date >= fromDate) &&
      (!toDate || row.date <= toDate) &&
      (!q || `${row.adjustment_number} ${row.item_name} ${row.location_code ?? ""} ${row.reason}`.toLowerCase().includes(q))
    ));
  }, [rawRows, status, locationCode, fromDate, toDate, query]);

  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "adjustment_number",
        header: "Adjustment",
        enableHiding: false,
        cell: ({ row }: { row: { original: StockAdjustmentRow } }) => (
          <Link href={`/b/${businessId}/inventory/adjustments/${row.original.id}`} className="tabular font-medium text-primary hover:underline">
            {row.original.adjustment_number}
          </Link>
        ),
      },
      {
        accessorKey: "date",
        header: "Date",
        cell: ({ row }: { row: { original: StockAdjustmentRow } }) => formatDate(row.original.date),
      },
      { accessorKey: "item_name", header: "Item", meta: { name: true } },
      ...(usesLocations ? [{ accessorKey: "location_code", header: "Location", meta: { className: "tabular" } }] : []),
      { accessorKey: "reason", header: "Reason" },
      {
        accessorKey: "quantity_delta_micros",
        header: "Quantity",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: StockAdjustmentRow } }) => (
          <span className="money">
            {formatQuantityMicros(Number(row.original.quantity_delta_micros))} {row.original.unit_name}
          </span>
        ),
      },
      ...(costs ? [{
        accessorKey: "value_minor",
        header: "Value",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: StockAdjustmentRow } }) => (
          <span className="money">{formatMoney(Number(row.original.value_minor), currency)}</span>
        ),
      }] : []),
      {
        accessorKey: "document_status",
        header: "Status",
        cell: ({ row }: { row: { original: StockAdjustmentRow } }) => <StatusBadge status={row.original.document_status} />,
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-12 text-right" },
        cell: ({ row: { original: row } }: { row: { original: StockAdjustmentRow } }) => <DocumentRowMenu row={{ id: row.id, number: row.adjustment_number, status: row.document_status }} />,
      },
    ],
    [businessId, currency, usesLocations, costs],
  );

  const { pagination, paginationInfo } = buildPagination(rows.length);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "stock-adjustments", businessId, serverSnapshot, columns });

  const table = useTable({
    features: clientListTableFeatures,
    data: rows,
    columns,
    state: { sorting, pagination, columnVisibility, columnOrder },
    onSortingChange,
  });

  const clearFilters = resetFilters;
  const hasActiveFilter = Boolean(query || locationCode || status || fromDate || toDate);

  const netValue = useMemo(
    () => rows.filter((r) => r.document_status !== "void").reduce((sum, r) => sum + Number(r.value_minor || 0), 0),
    [rows],
  );

  return (
    <DocumentRowMenus businessId={businessId} kind="stock-adjustment">
      <ListToolbar>
        <SearchInput value={query} onChange={(val) => setFilter("q", val)} placeholder="Search adjustments or items…" ariaLabel="Search stock adjustments" />
        {usesLocations && <ToolbarSelect
          value={locationCode}
          onChange={(val) => setFilter("category", val)}
          ariaLabel="Filter by location"
          className="min-w-36 max-w-48"
          options={[{ value: "", label: "All locations" }, ...locationOptions.map((code) => ({ value: code, label: code }))]}
        />}
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(val) => setFilter("from", val)}
          onToChange={(val) => setFilter("to", val)}
          fromAriaLabel="Adjustment date from"
          toAriaLabel="Adjustment date to"
        />
        <ToolbarSelect
          value={status}
          onChange={(val) => setFilter("status", val)}
          ariaLabel="Filter by status"
          options={[
            { value: "", label: "All statuses" },
            { value: "draft", label: "Draft" },
            { value: "posted", label: "Posted" },
            { value: "void", label: "Cancelled" },
          ]}
        />
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <ExportCsvButton
            size="sm"
            filename={`stock-adjustments-${getBusinessTodayIso()}.csv`}
            data={rows}
            columns={[
              { header: "Adjustment", accessorKey: "adjustment_number" },
              { header: "Date", accessorKey: "date" },
              { header: "Item", accessorKey: "item_name" },
              ...(usesLocations ? [{ header: "Location", accessorKey: "location_code" as const }] : []),
              { header: "Reason", accessorKey: "reason" },
              { header: "Quantity Delta", accessorFn: (r: StockAdjustmentRow) => formatQuantityMicros(Number(r.quantity_delta_micros)) },
              ...(costs ? [{ header: "Value Impact", accessorFn: (r: StockAdjustmentRow) => minorToDecimalString(Number(r.value_minor || 0), currency) }] : []),
              { header: "Status", accessorKey: "document_status" },
            ]}
          />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {locationCode && <FilterChip onRemove={() => setFilter("category", "")}>Location: {locationCode}</FilterChip>}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {statusLabel(status)}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-lg"
          noResultsMessage="No stock adjustments match"
          onClearFilters={clearFilters}
          getRowHref={(row: StockAdjustmentRow) => `/b/${businessId}/inventory/adjustments/${row.id}`}
        />
        {rows.length > 0 && (
          <TableTotalsBar
            count={rows.length}
            itemLabel="adjustments"
            metrics={[{ label: "Net value impact", value: formatMoney(netValue, currency), tone: "primary" }]}
          />
        )}
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </DocumentRowMenus>
  );
}
