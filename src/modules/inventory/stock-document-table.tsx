"use client";

import { useMemo } from "react";
import Link from "@/components/ui/link";
import { useTable } from "@tanstack/react-table";
import { serverListTableFeatures } from "@/components/ui/table-features";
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
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { customFieldColumns } from "@/modules/custom-fields/custom-field-display";
import { exportDocumentListAction } from "@/modules/documents/lists/document-list-actions";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";
import { formatQuantityMicros } from "./inventory-format";
import { invoiceActionOf, StockDocumentRowActions } from "./stock-document-actions-ui";

/** A delivery-note / goods-receipt list row. */
export type StockDocumentRow = {
  id: string;
  number: string;
  partyName: string;
  date: string;
  locationCode: string | null;
  quantityMicros: number;
  /** Numbers of the quote, order and invoice it is linked to. */
  linkedTo: string;
  status: string;
  /** An invoice can be made from it (0 or 1). */
  canBeInvoiced: number;
};

/** What differs between the delivery-note and goods-receipt lists. */
export type StockDocumentTableConfig = {
  /** Also the API document type of the PDF route. */
  kind: "delivery-note" | "goods-receipt";
  /** URL segment under /b/<businessId>, e.g. "sales/delivery-notes". */
  path: string;
  /** Column-choice and CSV file name. */
  storageKey: string;
  /** Column ids, kept from before so saved column choices and sort links still apply. */
  columnIds: { number: string; party: string };
  numberHeader: string;
  csvNumberHeader: string;
  /** "Customer" / "Supplier", and the URL filter parameter that carries the party name. */
  partyLabel: string;
  partyParam: "customerId" | "supplierId";
  /** Plural noun, e.g. "delivery notes". */
  plural: string;
  /** Date filter aria prefix, e.g. "Delivery". */
  dateLabel: string;
  editLabel: string;
};

export type StockDocumentTableProps = {
  businessId: string;
  list: DocumentListPage<StockDocumentRow>;
  /** More than one location: name each document's. */
  usesLocations: boolean;
  serverSnapshot?: ColumnVisibility;
};

export function StockDocumentTable({ config, businessId, list, usesLocations, serverSnapshot }: StockDocumentTableProps & { config: StockDocumentTableConfig }) {
  const { density } = useTableDensity();
  const listState = useUrlListState({ server: true });
  const { state, query, status, fromDate, toDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters: clearFilters } = listState;
  const { rows, total } = list;
  const partyName = listState[config.partyParam];
  const basePath = `/b/${businessId}/${config.path}`;

  const columns: any[] = useMemo(
    () => [
      {
        id: config.columnIds.number,
        accessorKey: "number",
        header: config.numberHeader,
        enableHiding: false,
        cell: ({ row }: { row: { original: StockDocumentRow } }) => (
          <Link href={`${basePath}/${row.original.id}`} className="tabular font-medium text-primary hover:underline">
            {row.original.number}
          </Link>
        ),
      },
      { id: config.columnIds.party, accessorKey: "partyName", header: config.partyLabel },
      {
        accessorKey: "date",
        header: "Date",
        cell: ({ row }: { row: { original: StockDocumentRow } }) => formatDate(row.original.date),
      },
      { id: "linked_to", accessorKey: "linkedTo", header: "Linked to", meta: { className: "tabular" } },
      ...(usesLocations ? [{ id: "location_code", accessorKey: "locationCode", header: "Location", meta: { className: "tabular" } }] : []),
      {
        id: "quantity_micros",
        accessorKey: "quantityMicros",
        header: "Quantity",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: StockDocumentRow } }) => <span className="money">{formatQuantityMicros(row.original.quantityMicros)}</span>,
      },
      {
        id: "document_status",
        accessorKey: "status",
        header: "Status",
        cell: ({ row }: { row: { original: StockDocumentRow } }) => <StatusBadge status={row.original.status} />,
      },
      ...customFieldColumns(list.customFields),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-16 text-right" },
        cell: ({ row }: { row: { original: StockDocumentRow } }) => (
          <StockDocumentRowActions
            number={row.original.number}
            documentStatus={row.original.status}
            editHref={`${basePath}/${row.original.id}/edit`}
            editLabel={config.editLabel}
            pdfHref={`/api/businesses/${businessId}/documents/${config.kind}/${row.original.id}/pdf`}
            invoiceAction={row.original.canBeInvoiced ? invoiceActionOf(config.kind, businessId, row.original.id) : undefined}
          />
        ),
      },
    ],
    [businessId, basePath, config, list.customFields, usesLocations],
  );

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: config.storageKey, businessId, serverSnapshot, columns });

  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    manualSorting: true,
    state: { sorting, columnVisibility, columnOrder },
    onSortingChange,
  });

  const hasActiveFilter = Boolean(query || partyName || status || fromDate || toDate);

  const partyLower = config.partyLabel.toLowerCase();

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(val) => setFilter("q", val)} placeholder={`Search ${config.plural}…`} ariaLabel={`Search ${config.plural}`} />
        <ToolbarSelect
          value={partyName}
          onChange={(val) => setFilter(config.partyParam, val)}
          ariaLabel={`Filter by ${partyLower}`}
          className="min-w-36 max-w-52"
          options={[{ value: "", label: `All ${partyLower}s` }, ...list.options.parties]}
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(val) => setFilter("from", val)}
          onToChange={(val) => setFilter("to", val)}
          fromAriaLabel={`${config.dateLabel} date from`}
          toAriaLabel={`${config.dateLabel} date to`}
        />
        <ToolbarSelect
          value={status}
          onChange={(val) => setFilter("status", val)}
          ariaLabel="Filter by status"
          options={[
            { value: "", label: "All statuses" },
            { value: "draft", label: "Draft" },
            { value: "posted", label: "Posted" },
            { value: "void", label: "Void" },
          ]}
        />
        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <ExportCsvButton
            size="sm"
            filename={`${config.storageKey}-${getBusinessTodayIso()}.csv`}
            data={rows}
            totalCount={total}
            loadAll={() => exportDocumentListAction(businessId, config.kind, state) as Promise<{ rows?: StockDocumentRow[]; error?: string }>}
            columns={[
              { header: config.csvNumberHeader, accessorKey: "number" },
              { header: config.partyLabel, accessorKey: "partyName" },
              { header: "Date", accessorKey: "date" },
              { header: "Linked to", accessorKey: "linkedTo" },
              ...(usesLocations ? [{ header: "Location", accessorKey: "locationCode" }] : []),
              { header: "Quantity", accessorFn: (r: StockDocumentRow) => formatQuantityMicros(r.quantityMicros) },
              { header: "Status", accessorKey: "status" },
            ]}
          />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {partyName && <FilterChip onRemove={() => setFilter(config.partyParam, "")}>{config.partyLabel}: {partyName}</FilterChip>}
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
          noResultsMessage={`No ${config.plural} match`}
          onClearFilters={clearFilters}
          getRowHref={(row: StockDocumentRow) => `${basePath}/${row.id}`}
        />
        {total > 0 && (
          <TableTotalsBar
            filteredCount={total}
            totalCount={list.unfilteredTotal}
            itemLabel={config.plural}
            metrics={[]}
          />
        )}
        <ClientListPagination info={list} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
