"use client";

import { useMemo, useState, useTransition, type ComponentType, type ReactNode } from "react";
import { CancelOrCorrectDialog } from "@/components/documents/cancel-or-correct-dialog";
import { RecordPaymentSheet } from "@/components/documents/record-payment-sheet";
import Link from "@/components/ui/link";
import { useRouter } from "next/navigation";
import { debounce, useQueryStates } from "nuqs";
import { toast } from "@/lib/toast";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { useActionPermission, useCanRecordPayment, useMayEditDocument, useStatusOptions, useSubmitsForApproval } from "@/components/permissions-provider";
import { MoreHorizontal, FileEdit, Download, CircleDollarSign, CheckCircle2, FileArchive, Ban } from "lucide-react";
import { useTable, type RowSelectionState } from "@tanstack/react-table";
import { serverListTableFeatures } from "@/components/ui/table-features";
import { useColumns } from "@/components/columns-dropdown";
import { ListToolbar, SearchInput, ToolbarSelect, DateRangeFilter, StatusFilterSelect, ActiveFiltersRow, FilterChip } from "@/components/list-toolbar";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { DropdownMenu, DropdownMenuContent, DropdownMenuItem, DropdownMenuSeparator, DropdownMenuTrigger } from "@/components/ui/dropdown-menu";
import { formatDate, formatMoney, minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import type { InvoiceListSummary } from "@/modules/shared/list-query-helpers";
import type { BatchActionResult } from "@/modules/shared/batch";
import {
  invoiceListParsers,
  normalizeInvoiceStatusToken,
  purchaseInvoiceListParsers,
  resolveNextSortFromUpdater,
  toSortingState,
} from "@/lib/list-query-params";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useTableDensity } from "@/components/use-table-density";
import { TableTotalsBar, renderMultiCurrencyString } from "@/components/table-totals-bar";
import { BatchActionBar } from "@/components/batch-action-bar";
import { BatchConfirmModal } from "@/components/documents/batch-confirm-modal";
import { exportCsv, type CsvColumn } from "@/lib/export-csv";
import { useBatchRunner } from "@/components/batch/use-batch-runner";

const DOCUMENT_STATUSES = [
  { value: "document:draft", label: "Draft" },
  { value: "document:pending_approval", label: "Pending approval" },
  { value: "document:posted", label: "Posted" },
  { value: "document:void", label: "Void" },
];

/** One list row of a sales invoice or a purchase bill, whatever its module calls the fields. */
export type InvoiceListRow = {
  id: string;
  number: string;
  partyName: string;
  partyEmail?: string | null;
  /** The supplier's own invoice number (purchase bills only). */
  reference?: string;
  /** The sales or purchase order the invoice is part of. */
  orderId?: string | null;
  orderNumber?: string | null;
  date: string;
  dueDate: string;
  totalMinor: number;
  balanceMinor: number;
  currencyCode: string;
  currencyMinorUnit: number;
  documentStatus: string;
  paymentStatus: string | null;
  customValues?: Record<string, string>;
};

/** A column's id (kept from before, so saved column choices and sort links still apply), header, and its name in the Columns chooser when that differs. */
type ColumnText = { id: string; header: string; label?: string };

/** A "make something from this" link in the row menu of a posted invoice (e.g. Debit Note). */
type InvoiceListRowLink = {
  label: string;
  /** Path inside the business. */
  href: (row: InvoiceListRow) => string;
  icon: ComponentType<{ className?: string }>;
};

/** A column a module adds after the document status column (e-invoice status, custom fields). */
export type InvoiceListExtraColumn = {
  id: string;
  label: string;
  defaultVisible: boolean;
  column: any;
};

export type InvoiceListBatchContext = {
  selected: InvoiceListRow[];
  isPending: boolean;
  clearSelection: () => void;
};

type BatchAction = (businessId: string, ids: string[]) => Promise<BatchActionResult>;

export type InvoiceListTableConfig = {
  party: "customer" | "supplier";
  /** List path inside the business, e.g. "/sales/invoices". */
  basePath: string;
  /** Column-visibility key, also the CSV file name. */
  storageKey: string;
  /** Document kind in the PDF routes. */
  pdfKind: "sales-invoice" | "purchase-invoice";
  zipFilePrefix: string;
  noun: { one: string; many: string; title: string };
  /** Shown in the search box, e.g. "invoices". */
  listName: string;
  dateFormat?: Intl.DateTimeFormatOptions;
  minWidth: "min-w-table-md" | "min-w-table-2xl";
  noResultsMessage: string;
  noResultsSubtext?: string;
  columns: {
    number: ColumnText;
    party: ColumnText & { wrap?: boolean };
    /** `hidden`: off until ticked under Columns. */
    reference?: ColumnText & { csvHeader: string; hidden?: boolean };
    /** The order the invoice is part of, linked to it; `basePath` is the orders list inside the business. */
    order?: ColumnText & { csvHeader: string; basePath: string };
    date: ColumnText;
    due: ColumnText;
    total: ColumnText;
    balance: ColumnText;
    payment: ColumnText;
    document: ColumnText;
  };
  renderPaymentStatus: (status: string) => ReactNode;
  renderDocumentStatus: (status: string) => ReactNode;
  /** Text of the status filter chip for a "document:…" / "payment:…" token. */
  statusFilterLabel: (token: string) => string;
  payment: { kind: "receipt" | "payment"; label: string };
  rowLinks?: InvoiceListRowLink[];
  totals: { totalLabel: string; balanceLabel: string; overdueValue: (count: number) => string };
  postedToast: (count: number) => string;
  voidDialog: { title: string; description: string; confirmLabel: string; itemLabel: string };
  deleteDialog: { title: string; description: string; itemLabel: string };
  actions: {
    post: (businessId: string, ids: string[], intent: "post" | "submit_approval") => Promise<BatchActionResult>;
    void: BatchAction;
    delete: BatchAction;
  };
};

// The two modules keep their own URL parameter for the party filter.
const urlParsers = { customer: invoiceListParsers, supplier: purchaseInvoiceListParsers } as unknown as Record<
  "customer" | "supplier",
  typeof invoiceListParsers & typeof purchaseInvoiceListParsers
>;

const NO_EXTRA_COLUMNS: InvoiceListExtraColumn[] = [];

export function InvoiceListTable({
  businessId,
  rows,
  config,
  summary,
  partyOptions = [],
  projectOptions = [],
  serverSnapshot,
  footer,
  extraColumns = NO_EXTRA_COLUMNS,
  isEditLocked,
  renderBatchActions,
  renderBatchDialogs,
}: {
  businessId: string;
  rows: InvoiceListRow[];
  config: InvoiceListTableConfig;
  summary: InvoiceListSummary;
  partyOptions?: Array<[string, string]>;
  projectOptions?: Array<[string, string]>;
  serverSnapshot?: ColumnVisibility;
  footer?: ReactNode;
  extraColumns?: InvoiceListExtraColumn[];
  /** Extra reason a row cannot be edited (e.g. its e-invoice was submitted). */
  isEditLocked?: (row: InvoiceListRow) => boolean;
  /** Module buttons in the batch bar, after Post Drafts. */
  renderBatchActions?: (context: InvoiceListBatchContext) => ReactNode;
  /** Module dialogs opened from those buttons. */
  renderBatchDialogs?: (context: InvoiceListBatchContext) => ReactNode;
}) {
  const router = useRouter();
  const canPost = useActionPermission("post");
  const mayEdit = useMayEditDocument();
  const canExportPerm = useActionPermission("export");
  const canCreatePerm = useActionPermission("create");
  const canDeletePerm = useActionPermission("delete");
  const mustSubmitForApproval = useSubmitsForApproval(canPost);
  const canRecordPayment = useCanRecordPayment();
  const documentStatuses = useStatusOptions(DOCUMENT_STATUSES);
  const { density } = useTableDensity();

  const [isPending, startTransition] = useTransition();
  const batchRunner = useBatchRunner();
  const [urlState, setUrlState] = useQueryStates(urlParsers[config.party], {
    shallow: false,
    history: "replace",
    scroll: false,
    startTransition,
  });

  const isCustomer = config.party === "customer";
  const query = urlState.q;
  const statusFilter = normalizeInvoiceStatusToken(urlState.status);
  const partyFilter = isCustomer ? urlState.customerId : urlState.supplierId;
  const setPartyFilter = (value: string) => void setUrlState(isCustomer ? { customerId: value, page: 1 } : { supplierId: value, page: 1 });
  const projectFilter = urlState.projectId;
  const fromDate = urlState.from;
  const toDate = urlState.to;
  const sorting = useMemo(() => toSortingState(urlState.sort, urlState.dir), [urlState.sort, urlState.dir]);

  const PartyLabel = config.columns.party.header;
  const listHref = `/b/${businessId}${config.basePath}`;

  const [rowSelection, setRowSelection] = useState<RowSelectionState>({});
  const clearSelection = () => setRowSelection({});
  const [paymentTarget, setPaymentTarget] = useState<{ businessId: string; documentId: string } | null>(null);
  const [cancelTarget, setCancelTarget] = useState<{ id: string; number: string } | null>(null);
  const [confirmModal, setConfirmModal] = useState<{
    type: "void" | "post" | "delete";
    open: boolean;
  } | null>(null);

  const csvColumns = useMemo((): CsvColumn<InvoiceListRow>[] => {
    const { reference, order } = config.columns;
    return [
      { header: `${config.noun.title} Number`, accessorKey: "number" },
      { header: PartyLabel, accessorKey: "partyName" },
      ...(reference ? [{ header: reference.csvHeader, accessorKey: "reference" }] : []),
      ...(order ? [{ header: order.csvHeader, accessorFn: (r: InvoiceListRow) => r.orderNumber ?? "" }] : []),
      { header: "Date", accessorKey: "date" },
      { header: "Due Date", accessorKey: "dueDate" },
      { header: "Currency", accessorKey: "currencyCode" },
      { header: "Total", accessorFn: (r) => minorToDecimalString(r.totalMinor, r.currencyCode, r.currencyMinorUnit) },
      { header: "Balance", accessorFn: (r) => minorToDecimalString(r.balanceMinor, r.currencyCode, r.currencyMinorUnit) },
      { header: "Document Status", accessorKey: "documentStatus" },
      { header: "Payment Status", accessorFn: (r) => r.paymentStatus ?? "" },
    ];
  }, [PartyLabel, config.columns, config.noun.title]);

  const columns: any[] = useMemo(() => {
    const { number, party, reference, order, date, due, total, balance, payment, document } = config.columns;
    const cols: any[] = [
      {
        id: "select",
        header: ({ table }: any) => (
          <Checkbox
            checked={table.getIsAllPageRowsSelected() ? true : table.getIsSomePageRowsSelected() ? "indeterminate" : false}
            onCheckedChange={(checked) => table.toggleAllPageRowsSelected(Boolean(checked))}
            aria-label={`Select all ${config.noun.many}`}
          />
        ),
        cell: ({ row }: any) => (
          <Checkbox
            checked={row.getIsSelected()}
            onCheckedChange={(checked) => row.toggleSelected(Boolean(checked))}
            aria-label={`Select ${config.noun.one} ${row.original.number}`}
          />
        ),
        meta: { className: "w-9 text-center" },
        enableSorting: false,
      },
      {
        id: number.id,
        accessorFn: (row: InvoiceListRow) => row.number,
        header: number.header,
        enableHiding: false,
        cell: ({ row }: any) => (
          <Link href={`${listHref}/${row.original.id}`} className="tabular font-medium text-primary hover:underline">
            {row.original.number}
          </Link>
        ),
      },
      {
        id: party.id,
        accessorFn: (row: InvoiceListRow) => row.partyName,
        header: party.header,
        ...(party.wrap ? { meta: { wrap: true } } : {}),
      },
    ];

    if (reference) {
      cols.push({
        id: reference.id,
        accessorFn: (row: InvoiceListRow) => row.reference,
        header: reference.header,
        meta: { label: reference.label, defaultHidden: reference.hidden },
        cell: ({ row }: any) => <span className="tabular text-muted-foreground">{row.original.reference || "—"}</span>,
      });
    }

    if (order) {
      cols.push({
        id: order.id,
        accessorFn: (row: InvoiceListRow) => row.orderNumber ?? "",
        header: order.header,
        meta: { label: order.label },
        cell: ({ row }: any) => row.original.orderId && row.original.orderNumber
          ? <Link href={`/b/${businessId}${order.basePath}/${row.original.orderId}`} className="tabular text-primary hover:underline">{row.original.orderNumber}</Link>
          : <span className="text-muted-foreground">—</span>,
      });
    }

    cols.push(
      {
        id: date.id,
        accessorFn: (row: InvoiceListRow) => row.date,
        header: date.header,
        cell: ({ row }: any) => formatDate(row.original.date, config.dateFormat),
      },
      {
        id: due.id,
        accessorFn: (row: InvoiceListRow) => row.dueDate,
        header: due.header,
        cell: ({ row }: any) => formatDate(row.original.dueDate, config.dateFormat),
      },
      {
        id: total.id,
        accessorFn: (row: InvoiceListRow) => row.totalMinor,
        header: total.header,
        meta: { numeric: true },
        cell: ({ row }: any) => (
          <span className="money">{formatMoney(row.original.totalMinor, row.original.currencyCode, row.original.currencyMinorUnit)}</span>
        ),
      },
      {
        id: balance.id,
        accessorFn: (row: InvoiceListRow) => row.balanceMinor,
        header: balance.header,
        meta: { numeric: true },
        cell: ({ row }: any) => (
          <span className="money">
            {row.original.documentStatus === "posted" ? formatMoney(row.original.balanceMinor, row.original.currencyCode, row.original.currencyMinorUnit) : "—"}
          </span>
        ),
      },
      {
        id: payment.id,
        accessorFn: (row: InvoiceListRow) => row.paymentStatus,
        header: payment.header,
        // Nothing is due on a draft or void one: its own status says why.
        cell: ({ row }: any) => row.original.paymentStatus ? config.renderPaymentStatus(row.original.paymentStatus) : config.renderDocumentStatus(row.original.documentStatus),
      },
      {
        id: document.id,
        accessorFn: (row: InvoiceListRow) => row.documentStatus,
        header: document.header,
        cell: ({ row }: any) => config.renderDocumentStatus(row.original.documentStatus),
      },
    );

    for (const extra of extraColumns) {
      cols.push({ ...extra.column, id: extra.id, meta: { ...extra.column.meta, label: extra.label, defaultHidden: !extra.defaultVisible } });
    }

    cols.push({
      id: "actions",
      header: () => <span className="sr-only">Actions</span>,
      meta: { className: "w-12 text-right" },
      enableSorting: false,
      cell: ({ row }: any) => {
        const inv: InvoiceListRow = row.original;
        const canEdit =
          inv.documentStatus !== "void" &&
          inv.documentStatus !== "pending_approval" &&
          (inv.documentStatus === "draft" || inv.balanceMinor === inv.totalMinor) &&
          !isEditLocked?.(inv) &&
          mayEdit(inv.documentStatus);
        const isPosted = inv.documentStatus === "posted";
        const canPay = isPosted && inv.balanceMinor > 0 && canRecordPayment;
        const links = isPosted ? (config.rowLinks ?? []) : [];
        const hasUpper = canEdit || canExportPerm;
        const canCancel = isPosted && (canDeletePerm || canPost);
        const hasLower = ((canPay || links.length > 0) && canCreatePerm) || canCancel;
        if (!hasUpper && !hasLower) return null;
        return (
          <div className="flex items-center justify-end gap-1">
            <DropdownMenu>
              <DropdownMenuTrigger asChild>
                <Button variant="ghost" size="icon" className="size-7 text-muted-foreground hover:text-foreground" aria-label={`Actions for ${inv.number}`}>
                  <MoreHorizontal className="size-4" />
                </Button>
              </DropdownMenuTrigger>
              <DropdownMenuContent align="end" className="w-48">
                {canEdit && (
                  <DropdownMenuItem permission="edit" asChild>
                    <Link href={`${listHref}/${inv.id}/edit`}>
                      <FileEdit className="size-4 text-muted-foreground" /> Edit {config.noun.one}
                    </Link>
                  </DropdownMenuItem>
                )}
                <DropdownMenuItem permission="export" asChild>
                  <a href={`/api/businesses/${businessId}/documents/${config.pdfKind}/${inv.id}/pdf`} target="_blank" rel="noreferrer">
                    <Download className="size-4 text-muted-foreground" /> Download PDF
                  </a>
                </DropdownMenuItem>
                {hasUpper && hasLower && <DropdownMenuSeparator />}
                {canPay && (
                  <DropdownMenuItem permission="create" onSelect={() => setPaymentTarget({ businessId, documentId: inv.id })}>
                    <CircleDollarSign className="size-4 text-muted-foreground" /> {config.payment.label}
                  </DropdownMenuItem>
                )}
                {links.map((link) => (
                  <DropdownMenuItem key={link.label} permission="create" asChild>
                    <Link href={`/b/${businessId}${link.href(inv)}`}>
                      <link.icon className="size-4 text-muted-foreground" /> {link.label}
                    </Link>
                  </DropdownMenuItem>
                ))}
                {canCancel && (
                  <DropdownMenuItem onSelect={() => setCancelTarget({ id: inv.id, number: inv.number })}>
                    <Ban className="size-4 text-muted-foreground" /> Cancel or correct
                  </DropdownMenuItem>
                )}
              </DropdownMenuContent>
            </DropdownMenu>
          </div>
        );
      },
    });

    return cols;
  }, [businessId, canCreatePerm, canDeletePerm, canExportPerm, canPost, canRecordPayment, config, extraColumns, isEditLocked, listHref, mayEdit]);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: config.storageKey, businessId, serverSnapshot, columns });

  const table = useTable({
    features: serverListTableFeatures,
    data: rows,
    columns,
    // By invoice, not by place: a page change or a new invoice must not move the selection to another one.
    getRowId: (row: InvoiceListRow) => row.id,
    manualSorting: true,
    state: {
      sorting,
      columnVisibility,
      columnOrder,
      rowSelection,
    },
    enableRowSelection: true,
    onRowSelectionChange: setRowSelection,
    onSortingChange: (updater) => {
      const next = resolveNextSortFromUpdater(updater, urlState.sort, urlState.dir, "desc");
      void setUrlState({ sort: next.sort, dir: next.dir, page: 1 });
    },
  });

  const clearFilters = () => {
    void setUrlState({ q: "", status: "", ...(isCustomer ? { customerId: "" } : { supplierId: "" }), projectId: "", from: "", to: "", page: 1 });
  };
  const hasActiveFilter = Boolean(partyFilter || projectFilter || fromDate || toDate || statusFilter || query);

  const totalStr = useMemo(
    () =>
      renderMultiCurrencyString(
        summary.currencyTotals.map((c) => ({
          amount: c.totalMinor,
          currency: c.currencyCode,
          minorUnit: c.currencyMinorUnit,
        })),
      ),
    [summary.currencyTotals],
  );
  const totalBalanceStr = useMemo(
    () =>
      renderMultiCurrencyString(
        summary.currencyTotals
          .filter((c) => c.hasPosted)
          .map((c) => ({
            amount: c.balanceMinor,
            currency: c.currencyCode,
            minorUnit: c.currencyMinorUnit,
          })),
      ),
    [summary.currencyTotals],
  );
  const hasPositiveBalance = summary.currencyTotals.some((c) => c.balanceMinor > 0);
  const overdueCount = summary.overdueCount;

  const selected: InvoiceListRow[] = table.getSelectedRowModel().rows.map((r: any) => r.original);
  const selectedDrafts = selected.filter((i) => i.documentStatus === "draft");
  const selectedPosted = selected.filter((i) => i.documentStatus === "posted");
  const selectedCount = selected.length;
  const batchContext: InvoiceListBatchContext = { selected, isPending, clearSelection };
  const { one, many } = config.noun;
  const plural = (count: number) => (count === 1 ? one : many);

  const handleBatchPost = () => {
    startTransition(async () => {
      try {
        const draftIds = selectedDrafts.map((i) => i.id);
        const res = await config.actions.post(businessId, draftIds, mustSubmitForApproval ? "submit_approval" : "post");
        const postedCount = res.postedCount ?? (res.pendingApprovalCount ? 0 : res.successCount);
        const pendingCount = res.pendingApprovalCount ?? 0;
        if (postedCount > 0 && pendingCount > 0) {
          toast.success(`Posted ${postedCount} draft ${plural(postedCount)} and submitted ${pendingCount} for approval`);
        } else if (pendingCount > 0) {
          toast.success(`Submitted ${pendingCount} draft ${plural(pendingCount)} for approval`);
        } else if (postedCount > 0) {
          toast.success(config.postedToast(postedCount));
        }
        if (res.successCount > 0) {
          setRowSelection({});
          broadcastLiveRefresh();
          router.refresh();
        }
        if (res.failedCount > 0) {
          const detail = res.errors.map((e) => (e.number ? `${e.number}: ${e.error}` : e.error)).join(", ");
          toast.error(
            detail
              ? `Failed to process ${res.failedCount} ${plural(res.failedCount)}: ${detail}`
              : `Failed to process ${res.failedCount} ${plural(res.failedCount)}.`,
          );
        }
      } catch {
        toast.error(`Could not process the selected ${many}. Try again.`);
      }
    });
  };

  const handleDownloadZip = async () => {
    try {
      toast.loading("Generating batch PDF archive…", { id: "batch-pdf" });
      const res = await fetch(`/api/businesses/${businessId}/documents/${config.pdfKind}/batch-pdf`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ documentIds: selected.map((i) => i.id) }),
      });
      if (!res.ok) throw new Error("Batch download failed");
      const blob = await res.blob();
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = `${config.zipFilePrefix}-${getBusinessTodayIso()}.zip`;
      a.click();
      URL.revokeObjectURL(url);
      toast.success("Download started", { id: "batch-pdf" });
    } catch {
      toast.error("Could not create the PDF archive. Try again.", { id: "batch-pdf" });
    }
  };

  const handleBatchVoid = () =>
    batchRunner.run(() => config.actions.void(businessId, selectedPosted.map((i) => i.id)), {
      noun: { one, many },
      done: "Voided",
      verb: "void",
      onSuccess: () => { setRowSelection({}); setConfirmModal(null); },
    });

  const handleBatchDelete = () =>
    batchRunner.run(() => config.actions.delete(businessId, selectedDrafts.map((i) => i.id)), {
      noun: { one: `draft ${one}`, many: `draft ${many}` },
      done: "Deleted",
      verb: "delete",
      onSuccess: () => { setRowSelection({}); setConfirmModal(null); },
    });

  return (
    <>
      <ListToolbar>
        <SearchInput
          value={query}
          onChange={(value) => {
            void setUrlState({ q: value, page: 1 }, { limitUrlUpdates: value ? debounce(250) : undefined });
          }}
          placeholder={`Search ${config.listName}…`}
          ariaLabel={`Search ${config.listName}`}
        />
        <ToolbarSelect
          value={partyFilter}
          onChange={setPartyFilter}
          ariaLabel={`Filter by ${config.party}`}
          className="min-w-36 max-w-52"
          options={[{ value: "", label: `All ${config.party}s` }, ...partyOptions.map(([id, name]) => ({ value: id, label: name }))]}
        />
        <ToolbarSelect
          value={projectFilter}
          onChange={(value) => void setUrlState({ projectId: value, page: 1 })}
          ariaLabel="Filter by project"
          className="min-w-36 max-w-52"
          options={[{ value: "", label: "All projects" }, ...projectOptions.map(([id, name]) => ({ value: id, label: name }))]}
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(value) => void setUrlState({ from: value, page: 1 })}
          onToChange={(value) => void setUrlState({ to: value, page: 1 })}
          fromAriaLabel={`${config.noun.title} date from`}
          toAriaLabel={`${config.noun.title} date to`}
        />
        <StatusFilterSelect
          value={statusFilter}
          onChange={(value) => void setUrlState({ status: value, page: 1 })}
          ariaLabel="Filter invoices"
          options={[
            { value: "", label: "All statuses" },
            { label: "Document", options: documentStatuses },
            { label: "Payment", options: [
              { value: "payment:open", label: "Open (all unsettled)" },
              { value: "payment:unpaid", label: "Unpaid" },
              { value: "payment:partially_paid", label: "Partially paid" },
              { value: "payment:paid", label: "Paid" },
              { value: "payment:overdue", label: "Overdue" },
            ]},
          ]}
        />

        <div className="ml-auto flex items-center gap-1.5 shrink-0">
          <ExportCsvButton size="sm" filename={config.storageKey} data={rows} totalCount={summary.filteredTotal} columns={csvColumns} />
          {dropdown}
        </div>
      </ListToolbar>

      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {partyFilter && (
            <FilterChip onRemove={() => setPartyFilter("")}>
              {PartyLabel}: {partyOptions.find(([id]) => id === partyFilter)?.[1] ?? partyFilter}
            </FilterChip>
          )}
          {projectFilter && (
            <FilterChip onRemove={() => void setUrlState({ projectId: "", page: 1 })}>
              Project: {projectOptions.find(([id]) => id === projectFilter)?.[1] ?? projectFilter}
            </FilterChip>
          )}
          {fromDate && <FilterChip onRemove={() => void setUrlState({ from: "", page: 1 })}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => void setUrlState({ to: "", page: 1 })}>To: {formatDate(toDate)}</FilterChip>}
          {statusFilter && <FilterChip onRemove={() => void setUrlState({ status: "", page: 1 })}>Status: {config.statusFilterLabel(statusFilter)}</FilterChip>}
          {query && <FilterChip onRemove={() => void setUrlState({ q: "", page: 1 })}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}

      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth={config.minWidth}
          getRowHref={(inv: InvoiceListRow) => `${listHref}/${inv.id}`}
          noResultsMessage={config.noResultsMessage}
          noResultsSubtext={config.noResultsSubtext}
          onClearFilters={clearFilters}
        />

        {summary.filteredTotal > 0 && (
          <TableTotalsBar
            filteredCount={summary.filteredTotal}
            totalCount={summary.unfilteredTotal}
            itemLabel={many}
            metrics={[
              { label: config.totals.totalLabel, value: totalStr, tone: "primary" },
              {
                label: config.totals.balanceLabel,
                value: totalBalanceStr,
                tone: hasPositiveBalance ? "danger" : "default",
              },
              ...(overdueCount > 0
                ? [{ label: "Overdue", value: config.totals.overdueValue(overdueCount), tone: "danger" as const }]
                : []),
            ]}
          />
        )}
        {footer}
      </ListTableCard>

      <BatchActionBar
        selectedCount={selectedCount}
        totalCount={rows.length}
        onClearSelection={clearSelection}
        onSelectAll={() => table.toggleAllRowsSelected(true)}
        onExportSelected={() => exportCsv(`${config.storageKey}-selected-${getBusinessTodayIso()}.csv`, csvColumns, selected)}
        onDeleteSelected={selectedDrafts.length > 0 && selectedDrafts.length === selectedCount ? () => setConfirmModal({ type: "delete", open: true }) : undefined}
        deleteLabel={`Delete drafts (${selectedDrafts.length})`}
        isDeleting={isPending}
      >
        {selectedDrafts.length > 0 && (
          <Button
            permission={mustSubmitForApproval ? "edit" : "post"}
            type="button"
            variant="secondary"
            size="sm"
            onClick={handleBatchPost}
            disabled={isPending}
            className="h-8 gap-1.5 text-xs text-primary font-medium hover:bg-primary/10"
          >
            <CheckCircle2 className="size-3.5" />{" "}
            {mustSubmitForApproval ? `Submit for approval (${selectedDrafts.length})` : `Post drafts (${selectedDrafts.length})`}
          </Button>
        )}

        {renderBatchActions?.(batchContext)}

        <Button
          permission="export"
          type="button"
          variant="secondary"
          size="sm"
          onClick={handleDownloadZip}
          disabled={isPending}
          className="h-8 gap-1.5 text-xs"
        >
          <FileArchive className="size-3.5" /> Download ZIP
        </Button>

        <Button press permission="delete"
          type="button"
          variant="secondary"
          size="sm"
          onClick={() => setConfirmModal({ type: "void", open: true })}
          disabled={isPending || selectedPosted.length === 0}
          className="h-8 gap-1.5 text-xs text-danger hover:text-danger hover:bg-danger/10"
        >
          <Ban className="size-3.5" /> Void selected
        </Button>
      </BatchActionBar>

      {renderBatchDialogs?.(batchContext)}

      {confirmModal && confirmModal.type === "void" && (
        <BatchConfirmModal
          open={confirmModal.open}
          onOpenChange={(open) => setConfirmModal(open ? confirmModal : null)}
          title={config.voidDialog.title}
          description={config.voidDialog.description}
          confirmLabel={config.voidDialog.confirmLabel}
          confirmTone="danger"
          itemCount={selectedPosted.length}
          itemLabel={config.voidDialog.itemLabel}
          onConfirm={handleBatchVoid}
          isPending={isPending || batchRunner.pending}
        />
      )}

      {confirmModal && confirmModal.type === "delete" && (
        <BatchConfirmModal
          open={confirmModal.open}
          onOpenChange={(open) => setConfirmModal(open ? confirmModal : null)}
          title={config.deleteDialog.title}
          description={config.deleteDialog.description}
          confirmLabel="Delete drafts"
          confirmTone="danger"
          itemCount={selectedDrafts.length}
          itemLabel={config.deleteDialog.itemLabel}
          onConfirm={handleBatchDelete}
          isPending={isPending || batchRunner.pending}
        />
      )}

      {cancelTarget && <CancelOrCorrectDialog businessId={businessId} side={isCustomer ? "sales" : "purchases"} invoiceId={cancelTarget.id} invoiceNumber={cancelTarget.number} onClose={() => setCancelTarget(null)} />}

      {paymentTarget ? (
        <RecordPaymentSheet
          businessId={paymentTarget.businessId}
          kind={config.payment.kind}
          documentId={paymentTarget.documentId}
          open
          onOpenChange={(open) => !open && setPaymentTarget(null)}
        />
      ) : null}
    </>
  );
}
