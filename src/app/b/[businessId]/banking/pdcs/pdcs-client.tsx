"use client";

import type { ColumnVisibility } from "@/components/use-column-visibility";
import { useMemo } from "react";
import { ArrowDownLeft, ArrowUpRight } from "lucide-react";
import { useTable } from "@tanstack/react-table";
import { clientListTableFeatures } from "@/components/ui/table-features";
import Link from "@/components/ui/link";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import { DataTable, ListTableCard } from "@/components/ui/data-table";
import { useColumns } from "@/components/columns-dropdown";
import { DensityToggle } from "@/components/density-toggle";
import { ExportCsvButton } from "@/components/export-csv-button";
import { useTableDensity } from "@/components/use-table-density";
import { ClientListPagination } from "@/components/list-pagination";
import { renderMultiCurrencyString, TableTotalsBar } from "@/components/table-totals-bar";
import { ActiveFiltersRow, DateRangeFilter, FilterChip, ListToolbar, SearchInput, ToolbarSelect } from "@/components/list-toolbar";
import { useUrlListState } from "@/hooks/use-url-list-state";
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import type { PdcMaturitySummary, PdcRecord } from "@/modules/banking/pdc-service";
import { CHEQUE_TYPE_LABELS, type ChequeType } from "@/modules/banking/pdc-input";
import { ChequeActions } from "@/modules/banking/cheque-actions";

interface PdcsClientProps {
  serverSnapshot?: ColumnVisibility;
  businessId: string;
  currency: string;
  initialPdcs: PdcRecord[];
  summary: PdcMaturitySummary;
}

export function PdcsClient({
  businessId,
  currency,
  initialPdcs,
  summary,
  serverSnapshot,
}: PdcsClientProps) {
  const { density } = useTableDensity();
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
        enableHiding: false,
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <Link href={`/b/${businessId}/banking/pdcs/${row.original.id}`} className="tabular font-medium text-primary hover:underline">
            {row.original.pdcNumber}
          </Link>
        ),
      },
      {
        id: "party",
        header: "Party",
        accessorFn: (r: PdcRecord) => r.customerName || r.supplierName || "—",
        meta: { wrap: true },
      },
      {
        accessorKey: "maturityDate",
        header: "Cheque date",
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
        accessorKey: "chequeNumber",
        header: "Cheque # / bank",
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <div>
            <div className="tabular">{row.original.chequeNumber}</div>
            {row.original.chequeBankName && (
              <div className="text-xs text-muted-foreground">{row.original.chequeBankName}</div>
            )}
          </div>
        ),
      },
      {
        accessorKey: "direction",
        header: "Received / issued",
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <span className="inline-flex items-center gap-1">
            {row.original.direction === "receivable" ? (
              <>
                <ArrowDownLeft className="size-3.5 text-success" /> Received
              </>
            ) : (
              <>
                <ArrowUpRight className="size-3.5 text-warning-foreground" /> Issued
              </>
            )}
          </span>
        ),
      },
      {
        accessorKey: "chequeType",
        header: "Cheque type",
        cell: ({ row }: { row: { original: PdcRecord } }) => CHEQUE_TYPE_LABELS[row.original.chequeType],
      },
      {
        accessorKey: "bankAccountName",
        header: "Bank account",
      },
      {
        accessorKey: "amountMinor",
        header: "Amount",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: PdcRecord } }) => (
          <span className="money">{formatMoney(row.original.amountMinor, row.original.currencyCode)}</span>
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

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "banking-pdcs", businessId, serverSnapshot, columns });

  const table = useTable({
    features: clientListTableFeatures,
    data: filtered,
    columns,
    state: { sorting, pagination, columnVisibility, columnOrder },
    onSortingChange,
  });

  const clearFilters = resetFilters;
  const hasActiveFilter = Boolean(query || directionFilter || typeFilter || statusFilter || fromDate || toDate);

  // Amounts in different currencies are never added: one total per currency.
  const openTotal = useMemo(() => {
    const open = filtered.filter((p) => p.status === "held" || p.status === "deposited");
    return open.length ? renderMultiCurrencyString(open.map((p) => ({ amount: p.amountMinor, currency: p.currencyCode }))) : formatMoney(0, currency);
  }, [filtered, currency]);

  return (
    <>
      <div className="mb-5 grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">To receive</p>
          <p className="money mt-1 text-lg font-semibold text-foreground">
            {formatMoney(summary.heldReceivableMinor, currency)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">To pay</p>
          <p className="money mt-1 text-lg font-semibold text-foreground">
            {formatMoney(summary.heldPayableMinor, currency)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">Maturing within 30 days</p>
          <p className="mt-1 text-lg font-semibold tabular-nums">{summary.dueSoonCount}</p>
          <p className="mt-0.5 text-xs text-muted-foreground">
            Rec: {formatMoney(summary.dueSoonReceivableMinor, currency)} · Pay:{" "}
            {formatMoney(summary.dueSoonPayableMinor, currency)}
          </p>
        </div>
        <div className="rounded-lg border border-border bg-surface-raised p-4">
          <p className="text-xs text-muted-foreground">Overdue / bounced</p>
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
          ariaLabel="Filter by received or issued"
          options={[
            { value: "", label: "Received and issued" },
            { value: "receivable", label: "Received" },
            { value: "payable", label: "Issued" },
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
            filename={`cheques-${today}.csv`}
            data={filtered}
            columns={[
              { header: "Number", accessorKey: "pdcNumber" },
              { header: "Party", accessorFn: (r) => r.customerName || r.supplierName || "" },
              { header: "Cheque Date", accessorKey: "maturityDate" },
              { header: "Cheque #", accessorKey: "chequeNumber" },
              { header: "Bank", accessorFn: (r) => r.chequeBankName ?? "" },
              { header: "Direction", accessorFn: (r) => (r.direction === "receivable" ? "Received" : "Issued") },
              { header: "Cheque Type", accessorFn: (r) => CHEQUE_TYPE_LABELS[r.chequeType] },
              { header: "Bank Account", accessorKey: "bankAccountName" },
              { header: "Amount", accessorFn: (r) => minorToDecimalString(r.amountMinor, r.currencyCode) },
              { header: "Currency", accessorFn: (r) => r.currencyCode },
              { header: "Status", accessorFn: (r) => statusLabel(r.status) },
            ]}
          />
          <DensityToggle />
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
              {directionFilter === "receivable" ? "Received" : "Issued"}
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
          noResultsMessage="No cheques match"
          onClearFilters={hasActiveFilter ? clearFilters : undefined}
          getRowHref={(pdc: PdcRecord) => `/b/${businessId}/banking/pdcs/${pdc.id}`}
        />
        {filtered.length > 0 && (
          <TableTotalsBar
            filteredCount={filtered.length}
            totalCount={initialPdcs.length}
            itemLabel="cheques"
            metrics={[
              {
                label: "Open",
                value: openTotal,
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
    </>
  );
}
