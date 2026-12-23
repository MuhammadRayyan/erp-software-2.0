"use client";

import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import Link from "@/components/ui/link";
import { Download, FileEdit, MoreHorizontal } from "lucide-react";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { clientListTableFeatures } from "@/components/ui/table-features";
import { useActionPermission } from "@/components/permissions-provider";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useColumns } from "@/components/columns-dropdown";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { ClientListPagination } from "@/components/list-pagination";
import { ExportCsvButton } from "@/components/export-csv-button";
import { DensityToggle } from "@/components/density-toggle";
import { useTableDensity } from "@/components/use-table-density";
import { TableTotalsBar, renderMultiCurrencyString } from "@/components/table-totals-bar";
import { BatchActionBar } from "@/components/batch-action-bar";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { exportCsv } from "@/lib/export-csv";
import { INVOICING_STATUSES, showsOrderInvoicing } from "@/modules/documents/engine/order-invoicing-math";

/** One list row of a sales/purchase quote or order, whatever its module calls the fields. */
export type TradeDocumentRow = {
  id: string;
  number: string;
  revisionNumber?: number;
  partyId: string;
  partyName: string;
  date: string;
  expectedDate: string | null;
  totalMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  status: string;
  projectIds: string[];
  projectNames: string[];
  /** Sales and purchase orders: not_invoiced / partly_invoiced / invoiced. */
  invoicingStatus?: string;
  /** Sales and purchase orders: posted invoices with VAT, in the order's currency. */
  invoicedMinor?: number;
  /** Values of the document's own columns (`extraColumns`), by column id. */
  extra?: Record<string, unknown>;
};

/** A column of the document's own, after the total (pro formas: amount asked for, received, order, invoice). */
export type TradeDocumentExtraColumn = {
  id: string;
  header: string;
  numeric?: boolean;
  cell: (row: TradeDocumentRow, businessId: string) => ReactNode;
  /** Sort value (default: the extra value itself). */
  sortValue?: (row: TradeDocumentRow) => string | number;
  csv: (row: TradeDocumentRow) => string;
};

/** A "make something from this" link in the row menu (convert, bill, receive…). */
type TradeDocumentRowLink = {
  label: string;
  /** Path inside the business, e.g. `/sales/orders/new?quoteId=…`. */
  href: (row: TradeDocumentRow) => string;
  icon: ComponentType<{ className?: string }>;
  /** When it differs from the document's own module (delivery notes, goods receipts). */
  permissionModule?: "delivery-notes" | "goods-receipts";
};

export type TradeDocumentTableConfig = {
  kind: "sales-quote" | "purchase-quote" | "sales-order" | "purchase-order" | "sales-proforma" | "purchase-proforma";
  /** List path inside the business, e.g. "/sales/quotes"; also the column-visibility key. */
  basePath: string;
  storageKey: string;
  party: "customer" | "supplier";
  /** "quote" / "order": column header, menu and aria text. */
  noun: "quote" | "order" | "pro forma";
  /** Plural shown in search and empty text, e.g. "sales quotes". */
  listName: string;
  expectedDateLabel: string;
  statusOptions: { value: string; label: string }[];
  /** Statuses in which the document can no longer be edited. */
  lockedStatuses: readonly string[];
  /** Row menu links, shown while a row is in `rowLinksStatus`. */
  rowLinks: TradeDocumentRowLink[];
  rowLinksStatus: string;
  /** Totals bar: rows left out of the total value unless filtered to explicitly. */
  excludedFromTotal: readonly string[];
  totalLabel: string;
  /** What the totals bar adds up for a row (default: its total). Pro formas: the amount asked for. */
  totalOf?: (row: TradeDocumentRow) => number;
  /** Hide the expected-date column until chosen under Columns. */
  expectedDateHidden?: boolean;
  /** Second metric: count of rows in these statuses (none for pro formas). */
  countMetric?: { label: string; statuses: readonly string[]; tone?: "success" };
  /** Column id of the status column (kept from before, so saved column choices and sort links still apply). */
  statusColumnId: "documentStatus" | "status";
  /**
   * Sales and purchase orders: an "Invoiced" amount after the total and an
   * "Invoicing" status after the status, an invoicing filter and an invoiced
   * total in the totals bar.
   */
  invoicingColumn?: boolean;
  extraColumns?: TradeDocumentExtraColumn[];
};

const cap = (value: string) => value[0].toUpperCase() + value.slice(1);

const invoicingShown = (row: TradeDocumentRow) => Boolean(row.invoicingStatus) && showsOrderInvoicing(row.status);

export function TradeDocumentTable({
  businessId,
  rows: allRows,
  config,
  serverSnapshot,
}: {
  businessId: string;
  rows: TradeDocumentRow[];
  config: TradeDocumentTableConfig;
  serverSnapshot?: ColumnVisibility;
}) {
  const { density } = useTableDensity();
  const canEditPerm = useActionPermission("edit");
  const canExportPerm = useActionPermission("export");
  const canCreatePerm = useActionPermission("create");
  const canCreateDelivery = useActionPermission("create", "delivery-notes");
  const canCreateReceipt = useActionPermission("create", "goods-receipts");
  const { query, status, customerId, supplierId, projectId, fromDate, toDate, invoicing: invoicingParam, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters, buildPagination } =
    useUrlListState();
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});

  const partyParam = config.party === "customer" ? "customerId" : "supplierId";
  const partyFilter = config.party === "customer" ? customerId : supplierId;
  const PartyLabel = cap(config.party);
  const Noun = cap(config.noun);
  const listHref = `/b/${businessId}${config.basePath}`;

  const partyOptions = useMemo(
    () => Array.from(new Map(allRows.map((row) => [row.partyId, row.partyName])).entries()).sort((a, b) => a[1].localeCompare(b[1])),
    [allRows],
  );
  const projectOptions = useMemo(
    () =>
      Array.from(new Map(allRows.flatMap((row) => row.projectIds.map((id, index) => [id, row.projectNames[index] ?? id] as const))).entries()).sort((a, b) =>
        a[1].localeCompare(b[1]),
      ),
    [allRows],
  );

  const statusColumnId = config.statusColumnId;
  const invoicingFilter = config.invoicingColumn && (INVOICING_STATUSES as readonly string[]).includes(invoicingParam) ? invoicingParam : "";

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allRows.filter(
      (row) =>
        // Replaced revisions show only when asked for (the current revision stands for the document).
        (status ? row.status === status : row.status !== "superseded") &&
        (!invoicingFilter || (invoicingShown(row) && row.invoicingStatus === invoicingFilter)) &&
        (!partyFilter || row.partyId === partyFilter) &&
        (!projectId || row.projectIds.includes(projectId)) &&
        (!fromDate || row.date >= fromDate) &&
        (!toDate || row.date <= toDate) &&
        `${row.number} ${row.partyName}`.toLowerCase().includes(needle),
    );
  }, [allRows, status, invoicingFilter, partyFilter, projectId, fromDate, toDate, query]);

  const csvColumns = useMemo(
    () => [
      { header: `${Noun} Number`, accessorKey: "number" },
      { header: PartyLabel, accessorKey: "partyName" },
      { header: "Date", accessorKey: "date" },
      { header: config.expectedDateLabel, accessorKey: "expectedDate" },
      { header: "Currency", accessorKey: "currencyCode" },
      { header: "Total", accessorFn: (row: TradeDocumentRow) => minorToDecimalString(row.totalMinor, row.currencyCode, row.currencyMinorUnit) },
      ...(config.invoicingColumn
        ? [{ header: "Invoiced", accessorFn: (row: TradeDocumentRow) => (invoicingShown(row) ? minorToDecimalString(row.invoicedMinor ?? 0, row.currencyCode, row.currencyMinorUnit) : "") }]
        : []),
      { header: "Status", accessorKey: "status" },
      ...(config.invoicingColumn ? [{ header: "Invoicing", accessorFn: (row: TradeDocumentRow) => (invoicingShown(row) ? statusLabel(row.invoicingStatus!) : "") }] : []),
      ...(config.extraColumns ?? []).map((column) => ({ header: column.header, accessorFn: column.csv })),
    ],
    [Noun, PartyLabel, config.expectedDateLabel, config.invoicingColumn, config.extraColumns],
  );

  const columns: any[] = useMemo(
    () => [
      {
        id: "select",
        header: ({ table }: any) => (
          <Checkbox
            checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
            onCheckedChange={(checked) => table.toggleAllPageRowsSelected(Boolean(checked))}
            aria-label={`Select all ${config.noun}s on page`}
          />
        ),
        cell: ({ row }: any) => (
          <Checkbox
            checked={row.getIsSelected()}
            disabled={!row.getCanSelect()}
            onCheckedChange={(checked) => row.toggleSelected(Boolean(checked))}
            aria-label={`Select ${config.noun} ${row.original.number}`}
          />
        ),
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-9 text-center" },
      },
      {
        id: `${config.noun.replace(" ", "")}_number`,
        accessorKey: "number",
        header: Noun,
        enableHiding: false,
        cell: ({ row }: any) => (
          <div className="flex items-center gap-1.5">
            <Link href={`${listHref}/${row.original.id}`} className="tabular font-medium text-primary hover:underline">
              {row.original.number}
            </Link>
            {(row.original.revisionNumber ?? 0) > 0 && (
              <span className="rounded bg-surface-muted px-1.5 py-0.5 text-[10px] font-semibold text-muted-foreground">Rev {row.original.revisionNumber}</span>
            )}
          </div>
        ),
      },
      { id: `${config.party}_name`, accessorKey: "partyName", header: PartyLabel, meta: { wrap: true } },
      { accessorKey: "date", header: "Date", cell: ({ row }: any) => formatDate(row.original.date) },
      {
        id: "expected_date",
        accessorKey: "expectedDate",
        header: config.expectedDateLabel,
        meta: config.expectedDateHidden ? { defaultHidden: true } : undefined,
        cell: ({ row }: any) => (row.original.expectedDate ? formatDate(row.original.expectedDate) : "—"),
      },
      {
        id: "total_minor",
        accessorKey: "totalMinor",
        header: "Total",
        meta: { numeric: true },
        cell: ({ row }: any) => <span className="money">{formatMoney(row.original.totalMinor, row.original.currencyCode, row.original.currencyMinorUnit)}</span>,
      },
      ...(config.invoicingColumn
        ? [{
            id: "invoiced_minor",
            accessorKey: "invoicedMinor",
            header: "Invoiced",
            meta: { numeric: true },
            cell: ({ row }: any) =>
              invoicingShown(row.original) ? <span className="money">{formatMoney(row.original.invoicedMinor ?? 0, row.original.currencyCode, row.original.currencyMinorUnit)}</span> : "—",
          }]
        : []),
      ...(config.extraColumns ?? []).map((column) => ({
        id: column.id,
        accessorFn: (row: TradeDocumentRow) => (column.sortValue ? column.sortValue(row) : (row.extra?.[column.id] as string | number | undefined) ?? ""),
        header: column.header,
        meta: column.numeric ? { numeric: true } : undefined,
        cell: ({ row }: any) => column.cell(row.original, businessId),
      })),
      { id: statusColumnId, accessorKey: "status", header: "Status", cell: ({ row }: any) => <StatusBadge status={row.original.status} label={config.statusOptions.find((option) => option.value === row.original.status)?.label} /> },
      ...(config.invoicingColumn
        ? [{
            id: "invoicing_status",
            accessorKey: "invoicingStatus",
            header: "Invoicing",
            cell: ({ row }: any) => (invoicingShown(row.original) ? <StatusBadge status={row.original.invoicingStatus} /> : "—"),
          }]
        : []),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        meta: { className: "w-12 text-right" },
        enableSorting: false,
        cell: ({ row }: any) => {
          const doc: TradeDocumentRow = row.original;
          const canEdit = !config.lockedStatuses.includes(doc.status);
          const links = doc.status === config.rowLinksStatus
            ? config.rowLinks.filter((link) => (link.permissionModule === "delivery-notes" ? canCreateDelivery : link.permissionModule === "goods-receipts" ? canCreateReceipt : canCreatePerm))
            : [];
          const hasUpper = (canEdit && canEditPerm) || canExportPerm;
          if (!hasUpper && links.length === 0) return null;
          return (
            <div className="flex items-center justify-end gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${doc.number}`}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-52">
                  {canEdit && (
                    <DropdownMenuItem permission="edit" asChild>
                      <Link href={`${listHref}/${doc.id}/edit`}>
                        <FileEdit className="size-4 text-muted-foreground" /> Edit {config.noun}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem permission="export" asChild>
                    <a href={`/api/businesses/${businessId}/documents/${config.kind}/${doc.id}/pdf`} target="_blank" rel="noreferrer">
                      <Download className="size-4 text-muted-foreground" /> Download PDF
                    </a>
                  </DropdownMenuItem>
                  {links.length > 0 && hasUpper && <DropdownMenuSeparator />}
                  {links.map((link) => (
                    <DropdownMenuItem key={link.label} permission="create" permissionModule={link.permissionModule} asChild>
                      <Link href={`/b/${businessId}${link.href(doc)}`}>
                        <link.icon className="size-4 text-muted-foreground" /> {link.label}
                      </Link>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    ],
    [Noun, PartyLabel, businessId, canCreateDelivery, canCreateReceipt, canCreatePerm, canEditPerm, canExportPerm, config, listHref, statusColumnId],
  );

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: config.storageKey, businessId, serverSnapshot, columns });

  const { pagination, paginationInfo } = buildPagination(rows.length);
  const table = useTable({
    features: clientListTableFeatures,
    data: rows,
    columns,
    getRowId: (row: TradeDocumentRow) => row.id,
    state: { sorting, pagination, columnVisibility, columnOrder, rowSelection },
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    onSortingChange,
  });

  const hasActiveFilter = Boolean(partyFilter || projectId || fromDate || toDate || status || invoicingFilter || query);
  const { totalValue, invoicedValue } = useMemo(() => {
    // Filtering to an excluded status (e.g. cancelled) totals exactly those rows.
    const counted = config.excludedFromTotal.includes(status) ? rows : rows.filter((row) => !config.excludedFromTotal.includes(row.status));
    return {
      totalValue: renderMultiCurrencyString(counted.map((row) => ({ amount: config.totalOf ? config.totalOf(row) : row.totalMinor, currency: row.currencyCode, minorUnit: row.currencyMinorUnit }))),
      invoicedValue: config.invoicingColumn
        ? renderMultiCurrencyString(counted.map((row) => ({ amount: invoicingShown(row) ? (row.invoicedMinor ?? 0) : 0, currency: row.currencyCode, minorUnit: row.currencyMinorUnit })))
        : "",
    };
  }, [config, rows, status]);
  const countStatuses = config.countMetric?.statuses;
  const countValue = useMemo(() => (countStatuses ? rows.filter((row) => countStatuses.includes(row.status)).length : 0), [countStatuses, rows]);
  const fileBase = config.storageKey;

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(value) => setFilter("q", value)} placeholder={`Search ${config.listName}…`} ariaLabel={`Search ${config.listName}`} />
        <ToolbarSelect
          value={partyFilter}
          onChange={(value) => setFilter(partyParam, value)}
          ariaLabel={`Filter by ${config.party}`}
          className="min-w-36 max-w-52"
          options={[{ value: "", label: `All ${config.party}s` }, ...partyOptions.map(([id, name]) => ({ value: id, label: name }))]}
        />
        <ToolbarSelect
          value={projectId}
          onChange={(value) => setFilter("projectId", value)}
          ariaLabel="Filter by project"
          className="min-w-36 max-w-52"
          options={[{ value: "", label: "All projects" }, ...projectOptions.map(([id, name]) => ({ value: id, label: name }))]}
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(value) => setFilter("from", value)}
          onToChange={(value) => setFilter("to", value)}
          fromAriaLabel={`${Noun} date from`}
          toAriaLabel={`${Noun} date to`}
        />
        <ToolbarSelect
          value={status}
          onChange={(value) => setFilter("status", value)}
          ariaLabel="Filter by status"
          options={[{ value: "", label: "All statuses" }, ...config.statusOptions]}
        />
        {config.invoicingColumn && (
          <ToolbarSelect
            value={invoicingFilter}
            onChange={(value) => setFilter("invoicing", value)}
            ariaLabel="Filter by invoicing"
            options={[{ value: "", label: "All invoicing" }, ...INVOICING_STATUSES.map((value) => ({ value, label: statusLabel(value) }))]}
          />
        )}
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename={`${fileBase}-${getBusinessTodayIso()}.csv`} data={rows} columns={csvColumns} />
          <DensityToggle />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {partyFilter && (
            <FilterChip onRemove={() => setFilter(partyParam, "")}>
              {PartyLabel}: {partyOptions.find(([id]) => id === partyFilter)?.[1]}
            </FilterChip>
          )}
          {projectId && <FilterChip onRemove={() => setFilter("projectId", "")}>Project: {projectOptions.find(([id]) => id === projectId)?.[1]}</FilterChip>}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {status && <FilterChip onRemove={() => setFilter("status", "")}>Status: {statusLabel(status)}</FilterChip>}
          {invoicingFilter && <FilterChip onRemove={() => setFilter("invoicing", "")}>Invoicing: {statusLabel(invoicingFilter)}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}

      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-lg"
          noResultsMessage={`No ${config.listName} match`}
          onClearFilters={resetFilters}
          getRowHref={(row: TradeDocumentRow) => `${listHref}/${row.id}`}
        />
        {rows.length > 0 && (
          <TableTotalsBar
            filteredCount={rows.length}
            totalCount={allRows.length}
            itemLabel={`${config.noun}s`}
            metrics={[
              { label: config.totalLabel, value: totalValue, tone: "primary" },
              ...(config.invoicingColumn ? [{ label: "Invoiced", value: invoicedValue }] : []),
              ...(config.countMetric && (countValue > 0 || !config.countMetric.tone)
                ? [{ label: config.countMetric.label, value: `${countValue} ${config.noun}s`, tone: config.countMetric.tone }]
                : []),
            ]}
          />
        )}
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>

      <BatchActionBar
        selectedCount={Object.keys(rowSelection).filter((key) => rowSelection[key]).length}
        totalCount={rows.length}
        onClearSelection={() => setRowSelection({})}
        onSelectAll={() => table.toggleAllRowsSelected(true)}
        onExportSelected={() => {
          const selected = table.getSelectedRowModel().rows.map((row: any) => row.original as TradeDocumentRow);
          exportCsv(`${fileBase}-selected-${getBusinessTodayIso()}.csv`, csvColumns, selected);
        }}
      />
    </>
  );
}
