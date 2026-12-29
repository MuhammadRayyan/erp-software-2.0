"use client";

import { DetourLink } from "@/components/detour-link";
import { useMemo, useState, type ComponentType, type ReactNode } from "react";
import Link from "@/components/ui/link";
import { Download, FileEdit, MoreHorizontal } from "lucide-react";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { serverListTableFeatures } from "@/components/ui/table-features";
import { useActionPermission, useMayEditDocument, useStatusOptions } from "@/components/permissions-provider";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { Checkbox } from "@/components/ui/checkbox";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { useColumns } from "@/components/columns-dropdown";
import { DownloadZipButton } from "@/components/batch/download-zip-button";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { ClientListPagination } from "@/components/list-pagination";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useTableDensity } from "@/components/use-table-density";
import { TableTotalsBar, renderMultiCurrencyString } from "@/components/table-totals-bar";
import { BatchActionBar } from "@/components/batch-action-bar";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { countLabel, formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { exportCsv } from "@/lib/export-csv";
import { DOCUMENT_LIST_FILTERS } from "@/lib/list-query-params";
import { toast } from "@/lib/toast";
import { customFieldColumns } from "@/modules/custom-fields/custom-field-display";
import { exportDocumentListAction } from "@/modules/documents/lists/document-list-actions";
import type { DocumentListPage } from "@/modules/documents/lists/document-list-query";
import { INVOICING_STATUSES, showsOrderInvoicing } from "@/modules/documents/engine/order-invoicing-math";

/** One list row of a sales/purchase quote or order, whatever its module calls the fields. */
export type TradeDocumentRow = {
  id: string;
  number: string;
  partyName: string;
  date: string;
  expectedDate: string | null;
  totalMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  status: string;
  /** Quotes: the word on the badge ("expired" once its validity has passed), and whether it can still be ordered or invoiced. */
  shownStatus?: string;
  convertible?: boolean;
  /** Sales and purchase orders: not_invoiced / partly_invoiced / invoiced. */
  invoicingStatus?: string;
  /** Sales and purchase orders: posted invoices with VAT, in the order's currency. */
  invoicedMinor?: number;
  /** Values of the document's own columns (`extraColumns`), by column id. */
  extra?: Record<string, unknown>;
};

/** A column of the document's own, after the total (pro formas: amount asked for, order, invoice); sorted by its id in the list's source. */
export type TradeDocumentExtraColumn = {
  id: string;
  header: string;
  numeric?: boolean;
  cell: (row: TradeDocumentRow, businessId: string) => ReactNode;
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
  /** Row menu links, shown while a row is in `rowLinksStatus`; a quote's, while it is `convertible`. */
  rowLinks: TradeDocumentRowLink[];
  rowLinksStatus?: string;
  totalLabel: string;
  /** Hide the expected-date column until chosen under Columns. */
  expectedDateHidden?: boolean;
  /** Second metric: the list source's count of accepted quotes or active orders (none for pro formas). */
  countMetric?: { label: string; tone?: "success" };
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

/** Left out of a list's total (document-list-sources), unless one of them is asked for: then it is just their total. */
const NOT_IN_TOTAL = ["draft", "pending_approval", "cancelled", "superseded", "rejected"];

const cap = (value: string) => value[0].toUpperCase() + value.slice(1);

const invoicingShown = (row: TradeDocumentRow) => Boolean(row.invoicingStatus) && showsOrderInvoicing(row.status);

export type TradeDocumentTableProps = { businessId: string; list: DocumentListPage<TradeDocumentRow>; serverSnapshot?: ColumnVisibility };

export function TradeDocumentTable({ businessId, list, config, serverSnapshot }: TradeDocumentTableProps & { config: TradeDocumentTableConfig }) {
  const { density } = useTableDensity();
  const statusOptions = useStatusOptions(config.statusOptions);
  const mayEdit = useMayEditDocument();
  const canExportPerm = useActionPermission("export");
  const canCreatePerm = useActionPermission("create");
  const canCreateDelivery = useActionPermission("create", "delivery-notes");
  const canCreateReceipt = useActionPermission("create", "goods-receipts");
  const { state, query, status, customerId, supplierId, projectId, fromDate, toDate, invoicing: invoicingParam, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters } =
    useUrlListState({ server: true });
  const { rows, total } = list;
  const loadAll = () => exportDocumentListAction(businessId, config.kind, state) as Promise<{ rows?: TradeDocumentRow[]; error?: string }>;
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  // Selected rows of other pages, which the page itself no longer holds.
  const [seenRows, setSeenRows] = useState<Record<string, TradeDocumentRow>>({});
  const seeRows = (more: TradeDocumentRow[]) => setSeenRows((seen) => ({ ...seen, ...Object.fromEntries(more.map((row) => [row.id, row])) }));
  const filterKey = DOCUMENT_LIST_FILTERS.map((key) => state[key]).join("|") + state.q;
  const [selectionFor, setSelectionFor] = useState(filterKey);
  if (selectionFor !== filterKey) {
    setSelectionFor(filterKey);
    setRowSelection({});
  }

  const partyParam = config.party === "customer" ? "customerId" : "supplierId";
  const partyFilter = config.party === "customer" ? customerId : supplierId;
  const PartyLabel = cap(config.party);
  const Noun = cap(config.noun);
  const listHref = `/b/${businessId}${config.basePath}`;

  const { parties: partyOptions, projects: projectOptions } = list.options;
  const nameOf = (options: { value: string; label: string }[], value: string) => options.find((option) => option.value === value)?.label ?? value;

  const statusColumnId = config.statusColumnId;
  const invoicingFilter = config.invoicingColumn && (INVOICING_STATUSES as readonly string[]).includes(invoicingParam) ? invoicingParam : "";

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
      { header: "Status", accessorFn: (row: TradeDocumentRow) => row.shownStatus ?? row.status },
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
          </div>
        ),
      },
      { id: `${config.party}_name`, accessorKey: "partyName", header: PartyLabel, meta: { name: true } },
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
        accessorFn: (row: TradeDocumentRow) => row.extra?.[column.id] ?? "",
        header: column.header,
        meta: column.numeric ? { numeric: true } : undefined,
        cell: ({ row }: any) => column.cell(row.original, businessId),
      })),
      {
        id: statusColumnId,
        accessorKey: "status",
        header: "Status",
        cell: ({ row }: any) => {
          const shown = row.original.shownStatus ?? row.original.status;
          return <StatusBadge status={shown} label={config.statusOptions.find((option) => option.value === shown)?.label} />;
        },
      },
      ...(config.invoicingColumn
        ? [{
            id: "invoicing_status",
            accessorKey: "invoicingStatus",
            header: "Invoicing",
            cell: ({ row }: any) => (invoicingShown(row.original) ? <StatusBadge status={row.original.invoicingStatus} /> : "—"),
          }]
        : []),
      ...customFieldColumns(list.customFields),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        meta: { className: "w-12 text-right" },
        enableSorting: false,
        cell: ({ row }: any) => {
          const doc: TradeDocumentRow = row.original;
          const canEdit = !config.lockedStatuses.includes(doc.status) && mayEdit(doc.status);
          const links = (config.rowLinksStatus ? doc.status === config.rowLinksStatus : doc.convertible)
            ? config.rowLinks.filter((link) => (link.permissionModule === "delivery-notes" ? canCreateDelivery : link.permissionModule === "goods-receipts" ? canCreateReceipt : canCreatePerm))
            : [];
          const hasUpper = canEdit || canExportPerm;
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
                      <DetourLink href={`${listHref}/${doc.id}/edit`}>
                        <FileEdit className="size-4 text-muted-foreground" /> Edit {config.noun}
                      </DetourLink>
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
                      <DetourLink back="cancel" href={`/b/${businessId}${link.href(doc)}`}>
                        <link.icon className="size-4 text-muted-foreground" /> {link.label}
                      </DetourLink>
                    </DropdownMenuItem>
                  ))}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    ],
    [Noun, PartyLabel, businessId, canCreateDelivery, canCreateReceipt, canCreatePerm, canExportPerm, config, list.customFields, listHref, mayEdit, statusColumnId],
  );

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: config.storageKey, businessId, serverSnapshot, columns });

  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    getRowId: (row: TradeDocumentRow) => row.id,
    manualSorting: true,
    state: { sorting, columnVisibility, columnOrder, rowSelection },
    enableRowSelection: true,
    onRowSelectionChange: (updater) => {
      seeRows(rows);
      setRowSelection(updater);
    },
    onSortingChange,
  });

  const hasActiveFilter = Boolean(partyFilter || projectId || fromDate || toDate || status || invoicingFilter || query);
  const amountOf = (name: string) => renderMultiCurrencyString(list.currencies.map((entry) => ({ amount: entry.amounts[name], currency: entry.currencyCode, minorUnit: entry.currencyMinorUnit })));
  const countValue = list.counts.highlighted ?? 0;
  const selected = Object.keys(rowSelection).filter((id) => rowSelection[id]);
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
          options={[{ value: "", label: `All ${config.party}s` }, ...partyOptions]}
        />
        <ToolbarSelect
          value={projectId}
          onChange={(value) => setFilter("projectId", value)}
          ariaLabel="Filter by project"
          className="min-w-36 max-w-52"
          options={[{ value: "", label: "All projects" }, ...projectOptions]}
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
          options={[{ value: "", label: "All statuses" }, ...statusOptions]}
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
          <ExportCsvButton size="sm" filename={`${fileBase}-${getBusinessTodayIso()}.csv`} data={rows} totalCount={total} loadAll={loadAll} columns={csvColumns} />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {partyFilter && (
            <FilterChip onRemove={() => setFilter(partyParam, "")}>
              {PartyLabel}: {nameOf(partyOptions, partyFilter)}
            </FilterChip>
          )}
          {projectId && <FilterChip onRemove={() => setFilter("projectId", "")}>Project: {nameOf(projectOptions, projectId)}</FilterChip>}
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
        {total > 0 && (
          <TableTotalsBar
            count={total}
            itemLabel={`${config.noun}s`}
            metrics={[
              { label: NOT_IN_TOTAL.includes(status) ? "Total" : config.totalLabel, value: amountOf("total"), tone: "primary" },
              ...(config.invoicingColumn ? [{ label: "Invoiced", value: amountOf("invoiced") }] : []),
              ...(config.countMetric && (countValue > 0 || !config.countMetric.tone)
                ? [{ label: config.countMetric.label, value: countLabel(countValue, config.noun), tone: config.countMetric.tone }]
                : []),
            ]}
          />
        )}
        <ClientListPagination info={list} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>

      <BatchActionBar
        selectedCount={selected.length}
        totalCount={total}
        onClearSelection={() => setRowSelection({})}
        onSelectAll={async () => {
          const all = total > rows.length ? await loadAll().catch(() => null) : { rows };
          if (!all?.rows) return void toast.error(all?.error ?? "The list couldn't be loaded. Try again.");
          seeRows(all.rows);
          setRowSelection(Object.fromEntries(all.rows.map((row) => [row.id, true])));
        }}
        onExportSelected={() => {
          const held = { ...seenRows, ...Object.fromEntries(rows.map((row) => [row.id, row])) };
          exportCsv(`${fileBase}-selected-${getBusinessTodayIso()}.csv`, csvColumns, selected.flatMap((id) => held[id] ?? []));
        }}
      >
        <DownloadZipButton businessId={businessId} kind={config.kind} ids={selected} filePrefix={fileBase} />
      </BatchActionBar>
    </>
  );
}
