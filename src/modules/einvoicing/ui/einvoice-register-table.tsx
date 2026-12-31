"use client";

import { saveAnswer } from "@/lib/action-result";
import { useOnlyOwnCurrency } from "@/components/other-currencies-provider";
import { useMemo, useState, useTransition, type ReactNode } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw, Send } from "lucide-react";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { debounce, useQueryStates } from "nuqs";
import Link from "@/components/ui/link";
import { BatchActionBar } from "@/components/batch-action-bar";
import { useColumns } from "@/components/columns-dropdown";
import { ExportCsvButton } from "@/components/export-csv-button";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, StatusFilterSelect, ToolbarSelect } from "@/components/list-toolbar";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { serverListTableFeatures } from "@/components/ui/table-features";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useTableDensity } from "@/components/use-table-density";
import { countLabel, formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { exportCsv, type CsvColumn } from "@/lib/export-csv";
import { eInvoiceListParsers, resolveNextSortFromUpdater, toSortingState } from "@/lib/list-query-params";
import { toast } from "@/lib/toast";
import { recheckNeedsDataAction, submitReadyAction } from "@/modules/einvoicing/actions";
import type { RegisterRow } from "@/modules/einvoicing/einvoice-service";
import { displayStatus, isPractice } from "@/modules/einvoicing/domain/status";
import { statusLabel } from "@/modules/einvoicing/domain/status-words";
import { MissingDetailsLine } from "@/modules/einvoicing/ui/missing-details";
import { EInvoiceListCell, deadlinePhrase } from "@/modules/einvoicing/ui/status";

/** Statuses by what the user does next, then one by one, in the words of the badges. */
const STATUS_GROUPS = [
  { label: "To do", options: [
    { value: "attention", label: "Needs attention" },
    { value: "Ready", label: statusLabel("Ready") },
    { value: "overdue", label: "Overdue" },
    { value: "open", label: "Everything not delivered" },
  ] },
  { label: "Status", options: [
    { value: "NeedsData", label: statusLabel("NeedsData") },
    { value: "in_progress", label: statusLabel("Queued") },
    { value: "Accepted", label: statusLabel("Accepted") },
    { value: "Rejected", label: statusLabel("Rejected") },
    { value: "cancelled", label: statusLabel("Cancelled") },
    { value: "Failed", label: statusLabel("Failed") },
    { value: "Held", label: statusLabel("Held") },
    { value: "unsupported", label: statusLabel("Unsupported") },
    { value: "NotApplicable", label: statusLabel("NotApplicable") },
  ] },
];
const filterLabel = (value: string) => STATUS_GROUPS.flatMap((group) => group.options).find((option) => option.value === value)?.label ?? value;

const kindOf = (row: RegisterRow) => (row.sourceType === "sales_invoice" ? "Invoice" : "Credit note");
const statusOf = (row: RegisterRow) => displayStatus(row.status, row.notApplicableCode, row.cancelled);
/** Shown until the e-invoice is delivered, cancelled or known not to be needed; practice has no deadline. */
const reportBy = (row: RegisterRow) => (row.reportDueDate && !isPractice(row.environment) && !["Accepted", "NotApplicable", "Cancelled"].includes(statusOf(row)) ? row.reportDueDate : null);

const csvColumns = (onlyOwnCurrency: CsvColumn<RegisterRow>["omit"]): CsvColumn<RegisterRow>[] => [
  { header: "Document", accessorKey: "number" },
  { header: "Type", accessorFn: kindOf },
  { header: "Date", accessorKey: "documentDate" },
  { header: "Customer", accessorKey: "customerName" },
  { header: "Currency", accessorKey: "currencyCode", omit: onlyOwnCurrency },
  { header: "Total", accessorFn: (row) => minorToDecimalString(row.totalMinor, row.currencyCode, row.currencyMinorUnit) },
  { header: "E-invoice", accessorFn: (row) => statusLabel(statusOf(row)) },
  { header: "Report by", accessorFn: (row) => reportBy(row) ?? "" },
  { header: "Details", accessorFn: (row) => row.issue ?? "" },
];

/** The e-invoice register: the app's standard list, sorted, filtered and paged by the server. */
export function EInvoiceRegisterTable({
  businessId,
  rows,
  total,
  counts,
  customers,
  today,
  canSubmit,
  practice,
  serverSnapshot,
  footer,
}: {
  businessId: string;
  rows: RegisterRow[];
  /** For the filters in use, over all pages. */
  total: number;
  counts: Record<string, number>;
  customers: { id: string; name: string }[];
  today: string;
  canSubmit: boolean;
  /** Practice mode: no deadlines, nothing overdue. */
  practice: boolean;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
}) {
  const router = useRouter();
  const { density } = useTableDensity();
  const [pending, startTransition] = useTransition();
  const [filters, setFilters] = useQueryStates(eInvoiceListParsers, { shallow: false, history: "replace", scroll: false, startTransition });
  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const [confirming, setConfirming] = useState(false);
  const onlyOwnCurrency = useOnlyOwnCurrency();
  const csv = useMemo(() => csvColumns(onlyOwnCurrency), [onlyOwnCurrency]);
  const sorting = useMemo(() => toSortingState(filters.sort, filters.dir), [filters.sort, filters.dir]);

  const columns: any[] = useMemo(() => {
    type Cell = { row: { original: RegisterRow } };
    const href = (row: RegisterRow) => `/b/${businessId}/sales/${row.sourceType === "sales_invoice" ? "invoices" : "credit-notes"}/${row.sourceId}?tab=einvoice`;
    return [
      ...(canSubmit ? [{
        id: "select",
        header: ({ table }: any) => (
          <Checkbox
            checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
            onCheckedChange={(checked) => table.toggleAllPageRowsSelected(Boolean(checked))}
            aria-label="Select all e-invoices"
          />
        ),
        cell: ({ row }: any) => <Checkbox checked={row.getIsSelected()} onCheckedChange={(checked) => row.toggleSelected(Boolean(checked))} aria-label={`Select ${row.original.number}`} />,
        meta: { className: "w-9 text-center" },
        enableSorting: false,
      }] : []),
      {
        accessorKey: "number",
        header: "Document",
        enableHiding: false,
        cell: ({ row: { original: row } }: Cell) => (
          <>
            <Link href={href(row)} className="font-medium text-primary hover:underline">{row.number}</Link>
            {row.sourceType === "sales_invoice" ? null : <span className="ml-2 text-xs text-muted-foreground">{kindOf(row)}</span>}
          </>
        ),
      },
      { accessorKey: "documentDate", header: "Date", cell: ({ row: { original: row } }: Cell) => formatDate(row.documentDate) },
      { accessorKey: "customerName", header: "Customer", meta: { name: true } },
      { accessorKey: "totalMinor", header: "Total", meta: { numeric: true }, cell: ({ row: { original: row } }: Cell) => <span className="money">{formatMoney(row.totalMinor, row.currencyCode, row.currencyMinorUnit)}</span> },
      { accessorKey: "status", header: "E-invoice", cell: ({ row: { original: row } }: Cell) => <EInvoiceListCell status={statusOf(row)} documentHref={href(row).split("?")[0]} /> },
      ...(practice ? [] : [{
        accessorKey: "reportDueDate",
        header: "Report by",
        cell: ({ row: { original: row } }: Cell) => {
          const due = reportBy(row);
          return due ? (
            <span className={row.overdue ? "font-semibold text-danger" : undefined} title={deadlinePhrase(due, today)}>{formatDate(due)}</span>
          ) : <span className="text-muted-foreground">—</span>;
        },
      }]),
      { id: "details", accessorFn: (row: RegisterRow) => row.issue ?? "", header: "Details", enableSorting: false, meta: { wrap: true }, cell: ({ row: { original: row } }: Cell) => (row.status === "NeedsData" && row.missing.length
        ? <MissingDetailsLine label="" className="min-w-60 text-[13px]" businessId={businessId} missing={row.missing} editHref={`${href(row).split("?")[0]}/edit`} source={{ type: row.sourceType, id: row.sourceId }} />
        : <span className="text-muted-foreground">{row.issue ?? "—"}</span>) },
    ];
  }, [businessId, today, canSubmit, practice]);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "einvoice-register", businessId, serverSnapshot, columns });
  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    getRowId: (row: RegisterRow) => row.id,
    state: { sorting, columnVisibility, columnOrder, rowSelection },
    onRowSelectionChange: setRowSelection,
    onSortingChange: (updater) => {
      const next = resolveNextSortFromUpdater(updater, filters.sort, filters.dir, "asc");
      void setFilters({ sort: next.sort, dir: next.sort ? next.dir : null, page: 1 });
    },
    manualSorting: true,
    manualPagination: true,
  });

  const set = (patch: Partial<Record<"q" | "status" | "customerId" | "from" | "to", string>>) => void setFilters({ ...patch, page: 1 });
  const clear = () => set({ q: "", status: "", customerId: "", from: "", to: "" });
  const filtered = Boolean(filters.q || filters.status || filters.customerId || filters.from || filters.to);
  const selected = rows.filter((row) => rowSelection[row.id]);
  const ready = selected.filter((row) => row.status === "Ready").map((row) => row.id);
  const needsData = selected.filter((row) => row.status === "NeedsData").map((row) => row.id);

  function run(action: () => Promise<{ error?: string; message?: string; warning?: string }>) {
    startTransition(async () => {
      const result = await saveAnswer(action());
      if (result.error) toast.error(result.error);
      else if (result.warning) toast.warning(result.warning);
      else toast.success(result.message ?? "Done");
      setRowSelection({});
      router.refresh();
    });
  }

  return (
    <>
      <ListToolbar>
        <SearchInput
          value={filters.q}
          onChange={(value) => void setFilters({ q: value, page: 1 }, { limitUrlUpdates: value ? debounce(250) : undefined })}
          placeholder="Search e-invoices…"
          ariaLabel="Search e-invoices"
        />
        <ToolbarSelect value={filters.customerId} onChange={(value) => set({ customerId: value })} ariaLabel="Filter by customer" className="max-w-52 min-w-36" options={[{ value: "", label: "All customers" }, ...customers.map((customer) => ({ value: customer.id, label: customer.name }))]} />
        <DateRangeFilter fromDate={filters.from} toDate={filters.to} onFromChange={(value) => set({ from: value })} onToChange={(value) => set({ to: value })} fromAriaLabel="Document date from" toAriaLabel="Document date to" />
        <StatusFilterSelect
          value={filters.status}
          onChange={(value) => set({ status: value })}
          options={[
            { value: "", label: "All statuses" },
            ...STATUS_GROUPS.map((group) => ({ label: group.label, options: group.options.filter((option) => !practice || option.value !== "overdue").map((option) => ({ value: option.value, label: counts[option.value] ? `${option.label} (${counts[option.value]})` : option.label })) })),
          ]}
        />
        <div className="ml-auto flex shrink-0 items-center gap-1.5">
          <ExportCsvButton size="sm" filename="e-invoices" data={rows} totalCount={total} columns={csv} />
          {dropdown}
        </div>
      </ListToolbar>
      {filtered ? (
        <ActiveFiltersRow onClearAll={clear}>
          {filters.customerId ? <FilterChip onRemove={() => set({ customerId: "" })}>Customer: {customers.find((customer) => customer.id === filters.customerId)?.name ?? filters.customerId}</FilterChip> : null}
          {filters.from ? <FilterChip onRemove={() => set({ from: "" })}>From: {formatDate(filters.from)}</FilterChip> : null}
          {filters.to ? <FilterChip onRemove={() => set({ to: "" })}>To: {formatDate(filters.to)}</FilterChip> : null}
          {filters.status ? <FilterChip onRemove={() => set({ status: "" })}>Status: {filterLabel(filters.status)}</FilterChip> : null}
          {filters.q ? <FilterChip onRemove={() => set({ q: "" })}>Search: {filters.q}</FilterChip> : null}
        </ActiveFiltersRow>
      ) : null}
      <ListTableCard>
        <DataTable table={table} density={density} framed={false} minWidth="min-w-table-xl" getRowHref={(row: RegisterRow) => `/b/${businessId}/sales/${row.sourceType === "sales_invoice" ? "invoices" : "credit-notes"}/${row.sourceId}?tab=einvoice`} noResultsMessage="No e-invoices match" onClearFilters={filtered ? clear : undefined} />
        {total > 0 ? <TableTotalsBar count={total} itemLabel="e-invoices" metrics={counts.attention ? [{ label: "Needs attention", value: counts.attention, tone: practice ? undefined : "danger" }] : []} /> : null}
        {footer}
      </ListTableCard>

      <BatchActionBar selectedCount={selected.length} totalCount={rows.length} onClearSelection={() => setRowSelection({})} onSelectAll={() => table.toggleAllRowsSelected(true)} onExportSelected={() => exportCsv(`e-invoices-selected-${getBusinessTodayIso()}.csv`, csv, selected)}>
        {needsData.length > 0 ? (
          <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5 text-xs" disabled={pending} onClick={() => run(() => recheckNeedsDataAction(businessId, needsData))}>
            <RefreshCw className="size-3.5" /> Check again ({needsData.length})
          </Button>
        ) : null}
        <Button type="button" variant="secondary" size="sm" className="h-8 gap-1.5 text-xs font-medium text-primary hover:bg-primary/10" disabled={pending || ready.length === 0} onClick={() => setConfirming(true)}>
          <Send className="size-3.5" /> Send ({ready.length})
        </Button>
      </BatchActionBar>
      <ConfirmDialog
        open={confirming}
        onOpenChange={setConfirming}
        title={`Send ${countLabel(ready.length, "e-invoice")}?`}
        description="A sent invoice can no longer be edited."
        confirmLabel="Send"
        tone="primary"
        onConfirm={() => {
          setConfirming(false);
          run(() => submitReadyAction(businessId, ready));
        }}
      />
    </>
  );
}
