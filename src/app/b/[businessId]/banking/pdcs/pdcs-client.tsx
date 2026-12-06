"use client";

import { useMemo } from "react";
import { ArrowDownLeft, ArrowUpRight, Plus } from "lucide-react";
import {
  useLegacyTable as useTable,
  getCoreRowModel as createCoreRowModel,
  getPaginationRowModel as createPaginationRowModel,
  getSortedRowModel as createSortedRowModel,
} from "@tanstack/react-table/legacy";
import Link from "@/components/ui/link";
import { PageHeader } from "@/components/page-header";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { Button } from "@/components/ui/button";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useColumns } from "@/components/columns-dropdown";
import { DensityToggle } from "@/components/density-toggle";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useTableDensity } from "@/components/use-table-density";
import { ClientListPagination } from "@/components/list-pagination";
import { TableTotalsBar } from "@/components/table-totals-bar";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import type { PdcMaturitySummary, PdcRecord } from "@/modules/banking/pdc-service";
import { CHEQUE_TYPE_LABELS, type ChequeType } from "@/modules/banking/pdc-input";
import { ChequeActions } from "@/modules/banking/cheque-actions";

interface PdcsClientProps {
  businessId: string;
  currency: string;
  initialPdcs: PdcRecord[];
  summary: PdcMaturitySummary;
}

const PDC_COLUMN_LABELS: Record<string, string> = {
  chequeType: "Cheque Type",
  direction: "Direction",
  chequeNumber: "Cheque #",
  party: "Party",
  bankAccountName: "Bank Account",
  maturityDate: "Cheque Date",
  amountMinor: "Amount",
  status: "Status",
};

export function PdcsClient({
  businessId,
  currency,
  initialPdcs,
  summary,
}: PdcsClientProps) {
  const { density } = useTableDensity(businessId);
  const {
    query,
    direction: directionFilter,
    type: typeFilter,
    status: statusFilter,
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

  const today = getBusinessTodayIso();

  const initialColumns = useMemo(
    () => ({
      chequeType: true,
      direction: true,
      chequeNumber: true,
      party: true,
      bankAccountName: true,
      maturityDate: true,
      amountMinor: true,
      status: true,
    }),
    [],
  );

  const { columns: colVisibility, dropdown } = useColumns({
    storageKey: "banking-pdcs",
    businessId,
    initial: initialColumns,
    labels: PDC_COLUMN_LABELS,
  });

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return initialPdcs.filter((pdc) => {
      if (directionFilter && pdc.direction !== directionFilter) return false;
      if (typeFilter && pdc.chequeType !== typeFilter) return false;
      if (statusFilter && pdc.status !== statusFilter) return false;
      if (fromDate && pdc.maturityDate < fromDate) return false;
      if (toDate && pdc.maturityDate > toDate) return false;
      if (!q) return true;
      return (
        pdc.pdcNumber.toLowerCase().includes(q) ||
        pdc.chequeNumber.toLowerCase().includes(q) ||
        (pdc.customerName?.toLowerCase().includes(q) ?? false) ||
        (pdc.supplierName?.toLowerCase().includes(q) ?? false) ||
        (pdc.chequeBankName?.toLowerCase().includes(q) ?? false)
      );
    });
  }, [initialPdcs, query, directionFilter, typeFilter, statusFilter, fromDate, toDate]);

  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "pdcNumber",
        header: "Number",
        meta: { className: "font-mono text-xs font-semibold" },
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <Link href={`/b/${businessId}/banking/pdcs/${row.original.id}`} className="text-primary hover:underline">
            {row.original.pdcNumber}
          </Link>
        ),
      },
      {
        accessorKey: "chequeType",
        header: "Cheque Type",
        cell: ({ row }: { row: { original: PdcRecord } }) => CHEQUE_TYPE_LABELS[row.original.chequeType],
      },
      {
        accessorKey: "direction",
        header: "Direction",
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <span className="inline-flex items-center gap-1 text-xs font-medium">
            {row.original.direction === "receivable" ? (
              <>
                <ArrowDownLeft className="size-3.5 text-success" /> Receivable
              </>
            ) : (
              <>
                <ArrowUpRight className="size-3.5 text-warning-foreground" /> Payable
              </>
            )}
          </span>
        ),
      },
      {
        accessorKey: "chequeNumber",
        header: "Cheque # / Bank",
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <div>
            <div className="font-medium">{row.original.chequeNumber}</div>
            {row.original.chequeBankName && (
              <div className="text-xs text-muted-foreground">{row.original.chequeBankName}</div>
            )}
          </div>
        ),
      },
      {
        id: "party",
        header: "Party",
        accessorFn: (r: PdcRecord) => r.customerName || r.supplierName || "—",
      },
      {
        accessorKey: "bankAccountName",
        header: "Bank Account",
        meta: { className: "text-xs text-muted-foreground" },
      },
      {
        accessorKey: "maturityDate",
        header: "Cheque Date",
        cell: ({ row }: { row: { original: PdcRecord } }) => {
          const pdc = row.original;
          // Same rule as the summary cards: past its date and not yet cleared.
          const isOverdue = (pdc.status === "held" || pdc.status === "deposited") && pdc.maturityDate < today;
          return (
            <div>
              <div className={isOverdue ? "font-medium text-danger" : ""}>{formatDate(pdc.maturityDate)}</div>
              {isOverdue && <span className="text-[11px] text-danger">Overdue</span>}
            </div>
          );
        },
      },
      {
        accessorKey: "amountMinor",
        header: "Amount",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <span className="money font-medium">{formatMoney(row.original.amountMinor, row.original.currencyCode)}</span>
        ),
      },
      {
        accessorKey: "status",
        header: "Status",
        cell: ({ row }: { row: { original: PdcRecord } }) => {
          const pdc = row.original;
          return (
            <div>
              <StatusBadge status={pdc.status} />
              {pdc.bounceReason && (
                <div className="mt-1 text-[11px] text-danger max-w-[180px] truncate" title={pdc.bounceReason}>
                  {pdc.bounceReason}
                </div>
              )}
            </div>
          );
        },
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "text-right" },
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <ChequeActions businessId={businessId} pdc={row.original} variant="menu" />
        ),
      },
    ],
    [businessId, today],
  );

  const { pagination, paginationInfo } = buildPagination(filtered.length);

  const table = useTable({
    data: filtered,
    columns,
    state: { sorting, pagination, columnVisibility: colVisibility },
    onSortingChange,
    getCoreRowModel: createCoreRowModel(),
    getSortedRowModel: createSortedRowModel(),
    getPaginationRowModel: createPaginationRowModel(),
  });

  const clearFilters = resetFilters;
  const hasActiveFilter = Boolean(query || directionFilter || typeFilter || statusFilter || fromDate || toDate);

  const totalPdcMinor = useMemo(
    () => filtered.filter((p) => p.status === "held" || p.status === "deposited").reduce((sum, p) => sum + p.amountMinor, 0),
    [filtered],
  );

  return (
    <div className="page-container space-y-6">
      <PageHeader title="Cheques">
        <Button permission="create" asChild>
          <Link href={`/b/${businessId}/banking/pdcs/new`}>
            <Plus className="size-4" /> Register Cheque
          </Link>
        </Button>
      </PageHeader>

      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">To Receive</p>
          <p className="money mt-1 text-lg font-semibold text-foreground">
            {formatMoney(summary.heldReceivableMinor, currency)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">To Pay</p>
          <p className="money mt-1 text-lg font-semibold text-foreground">
            {formatMoney(summary.heldPayableMinor, currency)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">Maturing Within 30 Days</p>
          <p className="mt-1 text-lg font-semibold tabular-nums">{summary.dueSoonCount}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Rec: {formatMoney(summary.dueSoonReceivableMinor, currency)} · Pay:{" "}
            {formatMoney(summary.dueSoonPayableMinor, currency)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">Overdue / Bounced</p>
          <p className="mt-1 text-lg font-semibold tabular-nums text-danger">
            {summary.overdueCount} overdue · {summary.bouncedCount} bounced
          </p>
        </div>
      </div>

      <ListToolbar>
        <SearchInput
          value={query}
          onChange={(v) => setFilter("q", v)}
          ariaLabel="Search cheques"
        />
        <ToolbarSelect
          value={typeFilter}
          onChange={(v) => setFilter("type", v)}
          ariaLabel="Filter by cheque type"
          options={[
            { value: "", label: "All types" },
            { value: "post_dated", label: "Post-dated" },
            { value: "current", label: "Current" },
          ]}
        />
        <ToolbarSelect
          value={directionFilter}
          onChange={(v) => setFilter("direction", v)}
          ariaLabel="Filter by direction"
          options={[
            { value: "", label: "All directions" },
            { value: "receivable", label: "Receivable (Customer)" },
            { value: "payable", label: "Payable (Supplier)" },
          ]}
        />
        <DateRangeFilter
          fromDate={fromDate}
          toDate={toDate}
          onFromChange={(v) => setFilter("from", v)}
          onToChange={(v) => setFilter("to", v)}
          fromAriaLabel="Maturity date from"
          toAriaLabel="Maturity date to"
        />
        <ToolbarSelect
          value={statusFilter}
          onChange={(v) => setFilter("status", v)}
          ariaLabel="Filter by status"
          options={[
            { value: "", label: "All statuses" },
            { value: "held", label: "Held" },
            { value: "deposited", label: "Deposited" },
            { value: "cleared", label: "Cleared" },
            { value: "bounced", label: "Bounced" },
            { value: "cancelled", label: "Cancelled" },
          ]}
        />
        <div className="ml-auto flex items-center gap-2">
          <ExportCsvButton
            size="sm"
            filename="post-dated-cheques"
            data={filtered}
            columns={[
              { header: "Number", accessorKey: "pdcNumber" },
              { header: "Cheque Type", accessorFn: (r) => CHEQUE_TYPE_LABELS[r.chequeType] },
              { header: "Direction", accessorKey: "direction" },
              { header: "Cheque #", accessorKey: "chequeNumber" },
              { header: "Party", accessorFn: (r) => r.customerName ?? r.supplierName ?? "" },
              { header: "Bank Account", accessorKey: "bankAccountName" },
              { header: "Cheque Date", accessorKey: "maturityDate" },
              { header: "Amount", accessorFn: (r) => minorToDecimalString(r.amountMinor, r.currencyCode) },
              { header: "Currency", accessorFn: (r) => r.currencyCode },
              { header: "Status", accessorKey: "status" },
            ]}
          />
          <DensityToggle businessId={businessId} />
          {dropdown}
        </div>
      </ListToolbar>

      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
          {typeFilter && (
            <FilterChip onRemove={() => setFilter("type", "")}>
              Type: {CHEQUE_TYPE_LABELS[typeFilter as ChequeType] ?? typeFilter}
            </FilterChip>
          )}
          {directionFilter && (
            <FilterChip onRemove={() => setFilter("direction", "")}>
              Direction: {directionFilter === "receivable" ? "Receivable" : "Payable"}
            </FilterChip>
          )}
          {fromDate && <FilterChip onRemove={() => setFilter("from", "")}>From: {formatDate(fromDate)}</FilterChip>}
          {toDate && <FilterChip onRemove={() => setFilter("to", "")}>To: {formatDate(toDate)}</FilterChip>}
          {statusFilter && (
            <FilterChip onRemove={() => setFilter("status", "")}>
              Status: {statusLabel(statusFilter)}
            </FilterChip>
          )}
        </ActiveFiltersRow>
      )}

      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-2xl"
          noResultsMessage={initialPdcs.length === 0 ? "No cheques yet." : "No cheques match"}
          onClearFilters={hasActiveFilter ? clearFilters : undefined}
        />
        {filtered.length > 0 && (
          <TableTotalsBar
            filteredCount={filtered.length}
            totalCount={initialPdcs.length}
            itemLabel="cheques"
            metrics={[
              {
                label: "Open",
                value: formatMoney(totalPdcMinor, currency),
                tone: "primary",
              },
            ]}
          />
        )}
        <ClientListPagination
          info={paginationInfo}
          onPageChange={setPage}
          onPageSizeChange={setPageSize}
        />
      </ListTableCard>

    </div>
  );
}
