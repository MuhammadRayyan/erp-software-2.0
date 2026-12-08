"use client";

import { useMemo } from "react";
import Link from "@/components/ui/link";
import { Download, FileEdit, FileText, MoreHorizontal } from "lucide-react";
import {
  useLegacyTable as useTable,
  getCoreRowModel as createCoreRowModel,
  getPaginationRowModel as createPaginationRowModel,
  getSortedRowModel as createSortedRowModel,
} from "@tanstack/react-table/legacy";
import { useActionPermission } from "@/components/permissions-provider";
import { StatusBadge, statusLabel } from "@/components/status-badge";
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
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import type { EInvoiceStatus } from "@/modules/einvoicing/outbox/document-service";
import { EInvoiceListCell, eInvoiceLocksSource } from "@/modules/einvoicing/ui/status";

/** One list row of a credit or debit note, whatever its module calls the fields. */
export type NoteDocumentRow = {
  id: string;
  number: string;
  /** Value of the party filter (credit notes filter by customer name, debit notes by supplier id). */
  partyId: string;
  partyName: string;
  date: string;
  /** Text the search box matches. */
  searchText: string;
  invoiceId?: string;
  invoiceNumber?: string;
  reference?: string | null;
  totalMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  status: string;
  projectIds: string[];
  projectNames: string[];
};

/**
 * What differs between the credit note and debit note lists. Column ids are
 * kept from before each module was moved here, so saved column choices and
 * sort links still apply. Columns show in one order: number, party, project,
 * invoice, date, reference, total, status, e-invoice.
 */
export type NoteDocumentTableConfig = {
  kind: "sales-credit-note" | "debit-note";
  /** List path inside the business, e.g. "/sales/credit-notes". */
  basePath: string;
  storageKey: string;
  /** "Credit Note": menu, CSV and number column header. */
  documentType: string;
  numberHeader: string;
  /** "credit notes": search, empty text and totals bar. */
  listName: string;
  /** "Credit note": date filter aria names. */
  noun: string;
  /** `byName`: the filter value is the party name (credit notes), not its id. */
  party: { param: "customerId" | "supplierId"; label: string; plural: string; byName?: boolean };
  columnIds: { number: string; party: string; date: string; total: string; status: string };
  /** Credit notes show a project column. */
  projectColumn: boolean;
  /** Credit notes link their invoice (column and row menu). */
  invoice?: { columnId: string; label: string; basePath: string; menuLabel: string };
  /** Debit notes show their reference. */
  referenceColumnId?: string;
  minWidth: "min-w-table-lg" | "min-w-table-xl";
  totalLabel: string;
};

export function NoteDocumentTable({
  businessId,
  rows: allRows,
  config,
  serverSnapshot,
  initialFrom = "",
  initialTo = "",
  eInvoiceStatuses = null,
}: {
  businessId: string;
  rows: NoteDocumentRow[];
  config: NoteDocumentTableConfig;
  serverSnapshot?: ColumnVisibility;
  initialFrom?: string;
  initialTo?: string;
  /** E-invoice status per note; null hides the column (e-invoicing not in use or not visible). */
  eInvoiceStatuses?: Record<string, EInvoiceStatus> | null;
}) {
  const { density } = useTableDensity(businessId);
  const canEditPerm = useActionPermission("edit");
  const canExportPerm = useActionPermission("export");
  const listState = useUrlListState();
  const { query, status, projectId, fromDate: urlFromDate, toDate: urlToDate, sorting, setFilter, setPage, setPageSize, onSortingChange, resetFilters, buildPagination } = listState;
  const partyFilter = listState[config.party.param];
  const fromDate = urlFromDate || initialFrom;
  const toDate = urlToDate || initialTo;
  const listHref = `/b/${businessId}${config.basePath}`;
  const ids = config.columnIds;

  const partyOptions = useMemo(
    () =>
      Array.from(new Map(allRows.filter((row) => row.partyId).map((row) => [row.partyId, row.partyName])).entries()).sort((a, b) =>
        a[1].localeCompare(b[1]),
      ),
    [allRows],
  );

  const projects = useMemo(() => {
    const choices = new Map<string, string>();
    allRows.forEach((row) => row.projectIds.forEach((id, index) => choices.set(id, row.projectNames[index] ?? id)));
    return Array.from(choices, ([id, name]) => ({ id, name })).sort((a, b) => a.name.localeCompare(b.name));
  }, [allRows]);

  const columnLabels = useMemo(() => {
    const labels: Record<string, string> = {};
    if (config.invoice) labels[config.invoice.columnId] = config.invoice.label;
    if (config.referenceColumnId) labels[config.referenceColumnId] = "Reference";
    labels[ids.total] = "Total";
    labels[ids.status] = "Status";
    if (eInvoiceStatuses) labels.eInvoiceStatus = "E-invoice";
    return labels;
  }, [config.invoice, config.referenceColumnId, ids.total, ids.status, eInvoiceStatuses]);
  const initialColumns = useMemo(
    () => Object.fromEntries(Object.keys(columnLabels).map((id) => [id, true])),
    [columnLabels],
  );

  const { columns: colVisibility, dropdown } = useColumns({
    storageKey: config.storageKey,
    businessId,
    serverSnapshot,
    initial: initialColumns,
    labels: columnLabels,
  });

  const rows = useMemo(() => {
    const needle = query.trim().toLowerCase();
    return allRows.filter(
      (row) =>
        (!status || row.status === status) &&
        (!partyFilter || row.partyId === partyFilter) &&
        (!projectId || row.projectIds.includes(projectId)) &&
        (!fromDate || row.date >= fromDate) &&
        (!toDate || row.date <= toDate) &&
        row.searchText.toLowerCase().includes(needle),
    );
  }, [allRows, partyFilter, projectId, fromDate, toDate, query, status]);

  const columns: any[] = useMemo(
    () => [
      {
        id: ids.number,
        accessorKey: "number",
        header: config.numberHeader,
        cell: ({ row }: any) => (
          <Link href={`${listHref}/${row.original.id}`} className="tabular font-medium text-primary hover:underline">
            {row.original.number}
          </Link>
        ),
      },
      { id: ids.party, accessorKey: "partyName", header: config.party.label, meta: { wrap: true } },
      ...(config.projectColumn ? [{
        id: "projectIds",
        header: "Project",
        cell: ({ row }: any) => (
          row.original.projectIds.length ? (
            row.original.projectIds.map((id: string, index: number) => (
              <span key={id}>
                {index > 0 && ", "}
                <Link href={`/b/${businessId}/projects/${id}`} className="text-primary hover:underline">
                  {row.original.projectNames[index] ?? id}
                </Link>
              </span>
            ))
          ) : (
            <span className="text-muted-foreground">—</span>
          )
        ),
      }] : []),
      ...(config.invoice ? [{
        id: config.invoice.columnId,
        accessorKey: "invoiceId",
        header: config.invoice.label,
        cell: ({ row }: any) => (
          row.original.invoiceId ? (
            <Link href={`/b/${businessId}${config.invoice!.basePath}/${row.original.invoiceId}`} className="tabular text-primary hover:underline">
              {row.original.invoiceNumber}
            </Link>
          ) : (
            <span className="text-muted-foreground">—</span>
          )
        ),
      }] : []),
      { id: ids.date, accessorKey: "date", header: "Date", cell: ({ row }: any) => formatDate(row.original.date) },
      ...(config.referenceColumnId ? [{
        id: config.referenceColumnId,
        accessorKey: "reference",
        header: "Reference",
        cell: ({ row }: any) => (row.original.reference ? row.original.reference : "—"),
      }] : []),
      {
        id: ids.total,
        accessorKey: "totalMinor",
        header: "Total",
        meta: { numeric: true },
        cell: ({ row }: any) => (
          <span className="money">{formatMoney(row.original.totalMinor, row.original.currencyCode, row.original.currencyMinorUnit)}</span>
        ),
      },
      { id: ids.status, accessorKey: "status", header: "Status", cell: ({ row }: any) => <StatusBadge status={row.original.status} /> },
      ...(eInvoiceStatuses ? [{
        id: "eInvoiceStatus",
        header: "E-invoice",
        enableSorting: false,
        cell: ({ row }: any) => (
          <EInvoiceListCell status={eInvoiceStatuses[row.original.id]} documentHref={`${listHref}/${row.original.id}`} />
        ),
      }] : []),
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        meta: { className: "w-12 text-right" },
        enableSorting: false,
        cell: ({ row }: any) => {
          const note: NoteDocumentRow = row.original;
          // An e-invoice that is queued, sent or accepted locks the note (credit notes only have one).
          const canEdit = note.status !== "void" && !eInvoiceLocksSource(eInvoiceStatuses?.[note.id]);
          const hasUpper = (canEdit && canEditPerm) || canExportPerm;
          const invoiceLink = config.invoice && note.invoiceId ? config.invoice : null;
          const hasLower = Boolean(invoiceLink);
          if (!hasUpper && !hasLower) return null;
          return (
            <div className="flex items-center justify-end gap-1">
              <DropdownMenu>
                <DropdownMenuTrigger asChild>
                  <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${note.number}`}>
                    <MoreHorizontal className="size-4" />
                  </Button>
                </DropdownMenuTrigger>
                <DropdownMenuContent align="end" className="w-48">
                  {canEdit && (
                    <DropdownMenuItem permission="edit" asChild>
                      <Link href={`${listHref}/${note.id}/edit`}>
                        <FileEdit className="size-4 text-muted-foreground" /> Edit {config.documentType}
                      </Link>
                    </DropdownMenuItem>
                  )}
                  <DropdownMenuItem permission="export" asChild>
                    <a href={`/api/businesses/${businessId}/documents/${config.kind}/${note.id}/pdf`} target="_blank" rel="noreferrer">
                      <Download className="size-4 text-muted-foreground" /> Download PDF
                    </a>
                  </DropdownMenuItem>
                  {invoiceLink && (
                    <>
                      {hasUpper && hasLower && <DropdownMenuSeparator />}
                      <DropdownMenuItem asChild>
                        <Link href={`/b/${businessId}${invoiceLink.basePath}/${note.invoiceId}`}>
                          <FileText className="size-4 text-muted-foreground" /> {invoiceLink.menuLabel}
                        </Link>
                      </DropdownMenuItem>
                    </>
                  )}
                </DropdownMenuContent>
              </DropdownMenu>
            </div>
          );
        },
      },
    ],
    [businessId, canEditPerm, canExportPerm, config, eInvoiceStatuses, ids, listHref],
  );

  const csvColumns = useMemo(
    () => [
      { header: config.documentType, accessorKey: "number" },
      { header: config.party.label, accessorKey: "partyName" },
      ...(config.invoice ? [{ header: config.invoice.label, accessorKey: "invoiceNumber" }] : []),
      { header: "Date", accessorKey: "date" },
      ...(config.referenceColumnId ? [{ header: "Reference", accessorKey: "reference" }] : []),
      { header: "Currency", accessorKey: "currencyCode" },
      { header: "Total", accessorFn: (row: NoteDocumentRow) => minorToDecimalString(row.totalMinor, row.currencyCode, row.currencyMinorUnit) },
      { header: "Status", accessorKey: "status" },
    ],
    [config],
  );

  const { pagination, paginationInfo } = buildPagination(rows.length);

  const table = useTable({
    data: rows,
    columns,
    state: {
      sorting,
      pagination,
      columnVisibility: colVisibility,
    },
    onSortingChange,
    getCoreRowModel: createCoreRowModel(),
    getSortedRowModel: createSortedRowModel(),
    getPaginationRowModel: createPaginationRowModel(),
  });

  const hasActiveFilter = Boolean(partyFilter || projectId || fromDate || toDate || status || query);

  const totalStr = useMemo(
    () =>
      renderMultiCurrencyString(
        rows
          .filter((row) => row.status !== "void")
          .map((row) => ({ amount: row.totalMinor, currency: row.currencyCode, minorUnit: row.currencyMinorUnit })),
      ),
    [rows],
  );

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(val) => setFilter("q", val)} placeholder={`Search ${config.listName}…`} ariaLabel={`Search ${config.listName}`} />
        <ToolbarSelect
          value={partyFilter}
          onChange={(val) => setFilter(config.party.param, val)}
          ariaLabel={`Filter by ${config.party.label.toLowerCase()}`}
          className="min-w-36 max-w-52"
          options={[{ value: "", label: `All ${config.party.plural}` }, ...partyOptions.map(([id, name]) => ({ value: id, label: name }))]}
        />
        <ToolbarSelect
          value={projectId}
          onChange={(val) => setFilter("projectId", val)}
          ariaLabel="Filter by project"
          className="min-w-36 max-w-52"
          options={[{ value: "", label: "All projects" }, ...projects.map((project) => ({ value: project.id, label: project.name }))]}
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(val) => setFilter("from", val)}
          onToChange={(val) => setFilter("to", val)}
          fromAriaLabel={`${config.noun} date from`}
          toAriaLabel={`${config.noun} date to`}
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
            filename={`${config.listName.replace(/ /g, "-")}-${getBusinessTodayIso()}.csv`}
            data={rows}
            columns={csvColumns}
          />
          <DensityToggle businessId={businessId} />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={resetFilters}>
          {partyFilter && (
            <FilterChip onRemove={() => setFilter(config.party.param, "")}>
              {config.party.label}: {config.party.byName ? partyFilter : partyOptions.find(([id]) => id === partyFilter)?.[1]}
            </FilterChip>
          )}
          {projectId && (
            <FilterChip onRemove={() => setFilter("projectId", "")}>
              Project: {projects.find((p) => p.id === projectId)?.name}
            </FilterChip>
          )}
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
          minWidth={config.minWidth}
          noResultsMessage={`No ${config.listName} match`}
          onClearFilters={resetFilters}
          getRowHref={(row: NoteDocumentRow) => `${listHref}/${row.id}`}
        />
        {rows.length > 0 && (
          <TableTotalsBar
            filteredCount={rows.length}
            totalCount={allRows.length}
            itemLabel={config.listName}
            metrics={[{ label: config.totalLabel, value: totalStr, tone: "primary" }]}
          />
        )}
        <ClientListPagination
          info={paginationInfo}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </ListTableCard>
    </>
  );
}
