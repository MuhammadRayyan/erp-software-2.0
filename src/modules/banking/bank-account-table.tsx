"use client";

import { useOnlyOwnCurrency } from "@/components/other-currencies-provider";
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
import { formatDate, formatMoney, getBusinessTodayIso, minorToDecimalString } from "@/core/format";
import { LaterBalance } from "@/components/later-balance";
import { BankAccountRowActions } from "./bank-account-row-actions";
import { BANK_LINES_TO_CHECK, BANK_SAID, deactivateQuestion } from "./words";

export type BankAccountRow = {
  id: string;
  name: string;
  is_cash_account: number | boolean;
  bank_name: string | null;
  ledger_name: string;
  currency_code: string;
  book_balance_minor: number;
  later_balance_minor: number;
  /** The same in the ledger's currency. */
  base_balance_minor: number;
  statement_balance_minor: number | null;
  statement_date: string | null;
  unreconciled_count: number;
  open_cheque_count: number;
  is_active: number | boolean;
};

export function BankAccountTable({
  businessId,
  baseCurrency,
  accounts,
  serverSnapshot,
}: {
  businessId: string;
  baseCurrency: string;
  accounts: BankAccountRow[];
  serverSnapshot?: ColumnVisibility;
}) {
  const { density } = useTableDensity();
  const {
    query,
    type: kindFilter,
    status: statusFilter,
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
    return accounts.filter((account) => {
      const isCash = Boolean(account.is_cash_account);
      if (kindFilter === "bank" && isCash) return false;
      if (kindFilter === "cash" && !isCash) return false;
      const isActive = Boolean(account.is_active);
      if (statusFilter === "active" && !isActive) return false;
      if (statusFilter === "inactive" && isActive) return false;
      if (!q) return true;
      return `${account.name} ${account.bank_name ?? ""} ${account.ledger_name} ${account.currency_code}`.toLowerCase().includes(q);
    });
  }, [accounts, query, kindFilter, statusFilter]);

  const onlyOwnCurrency = useOnlyOwnCurrency("currency_code");
  const columns: any[] = useMemo(
    () => [
      {
        accessorKey: "name",
        header: "Account",
        meta: { name: true },
        enableHiding: false,
        cell: ({ row }: { row: { original: BankAccountRow } }) => (
          <Link href={`/b/${businessId}/banking/accounts/${row.original.id}`} className="font-medium text-primary hover:underline">
            {row.original.name}
          </Link>
        ),
      },
      {
        accessorKey: "bank_name",
        header: "Bank",
        cell: ({ row }: { row: { original: BankAccountRow } }) =>
          row.original.is_cash_account ? "—" : row.original.bank_name || "—",
      },
      {
        id: "account_type",
        accessorFn: (row: BankAccountRow) => (row.is_cash_account ? "Cash" : "Bank"),
        header: "Account type",
      },
      ...(onlyOwnCurrency?.(accounts) ? [] : [{ accessorKey: "currency_code", header: "Currency", meta: { className: "tabular" } }]),
      {
        accessorKey: "book_balance_minor",
        header: "Balance",
        meta: { numeric: true },
        cell: ({ row }: { row: { original: BankAccountRow } }) => (
          <>
            <span className="money font-medium">{formatMoney(row.original.book_balance_minor, row.original.currency_code || baseCurrency)}</span>
            <LaterBalance className="ml-auto w-28 whitespace-normal" balanceMinor={row.original.book_balance_minor} laterMinor={row.original.later_balance_minor} currency={row.original.currency_code || baseCurrency} />
          </>
        ),
      },
      {
        accessorKey: "statement_balance_minor",
        header: BANK_SAID,
        meta: { numeric: true },
        cell: ({ row }: { row: { original: BankAccountRow } }) => (
          row.original.statement_balance_minor === null || !row.original.statement_date ? "—" : (
            <>
              <span className="money">{formatMoney(row.original.statement_balance_minor, row.original.currency_code || baseCurrency)}</span>
              <p className="text-xs text-muted-foreground">on {formatDate(row.original.statement_date)}</p>
            </>
          )
        ),
      },
      {
        accessorKey: "unreconciled_count",
        header: BANK_LINES_TO_CHECK,
        meta: { numeric: true },
        cell: ({ row }: { row: { original: BankAccountRow } }) => (
          <span className="tabular">{row.original.is_cash_account ? "—" : row.original.unreconciled_count}</span>
        ),
      },
      {
        accessorKey: "is_active",
        header: "Status",
        cell: ({ row }: { row: { original: BankAccountRow } }) => (
          <StatusBadge status={row.original.is_active ? "active" : "inactive"} />
        ),
      },
      {
        id: "actions",
        header: () => <span className="sr-only">Actions</span>,
        enableSorting: false,
        enableHiding: false,
        meta: { className: "w-16 text-right" },
        cell: ({ row }: { row: { original: BankAccountRow } }) => (
          <BankAccountRowActions
            businessId={businessId}
            accountId={row.original.id}
            accountName={row.original.name}
            isCashAccount={Boolean(row.original.is_cash_account)}
            isActive={Boolean(row.original.is_active)}
            deactivateNote={deactivateQuestion(row.original)}
          />
        ),
      },
    ],
    [businessId, baseCurrency, accounts, onlyOwnCurrency],
  );

  const { pagination, paginationInfo } = buildPagination(rows.length);

  const { columnVisibility, columnOrder, dropdown } = useColumns({ storageKey: "bank-accounts", businessId, serverSnapshot, columns });

  const table = useTable({
    features: clientListTableFeatures,
    data: rows,
    columns,
    state: { sorting, pagination, columnVisibility, columnOrder },
    onSortingChange,
  });

  const clearFilters = resetFilters;
  const hasActiveFilter = Boolean(query || kindFilter || statusFilter);

  // Accounts may be kept in different currencies: the total is their GL value in base.
  const totalBookBalance = useMemo(() => rows.reduce((sum, row) => sum + row.base_balance_minor, 0), [rows]);

  return (
    <>
      <ListToolbar>
        <SearchInput value={query} onChange={(val) => setFilter("q", val)} placeholder="Search bank or cash accounts…" ariaLabel="Search accounts" />
        <ToolbarSelect
          value={kindFilter}
          onChange={(val) => setFilter("type", val)}
          ariaLabel="Filter by account type"
          options={[
            { value: "", label: "All types" },
            { value: "bank", label: "Bank accounts" },
            { value: "cash", label: "Cash accounts" },
          ]}
        />
        <ToolbarSelect
          value={statusFilter}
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
            filename={`accounts-${getBusinessTodayIso()}.csv`}
            data={rows}
            columns={[
              { header: "Account", accessorKey: "name" },
              { header: "Bank", accessorKey: "bank_name" },
              { header: "Account Type", accessorFn: (r: BankAccountRow) => (r.is_cash_account ? "Cash" : "Bank") },
              { header: "Currency", accessorKey: "currency_code", omit: onlyOwnCurrency },
              { header: "Balance", accessorFn: (r: BankAccountRow) => minorToDecimalString(r.book_balance_minor, r.currency_code || baseCurrency) },
              { header: "Balance With Later Entries", accessorFn: (r: BankAccountRow) => minorToDecimalString(r.book_balance_minor + r.later_balance_minor, r.currency_code || baseCurrency) },
              { header: "Status", accessorFn: (r: BankAccountRow) => (r.is_active ? "Active" : "Inactive") },
            ]}
          />
          {dropdown}
        </div>
      </ListToolbar>
      {hasActiveFilter && (
        <ActiveFiltersRow onClearAll={clearFilters}>
          {kindFilter && <FilterChip onRemove={() => setFilter("type", "")}>Type: {kindFilter === "cash" ? "Cash" : "Bank"}</FilterChip>}
          {statusFilter && <FilterChip onRemove={() => setFilter("status", "")}>Status: {statusFilter === "active" ? "Active only" : "Inactive only"}</FilterChip>}
          {query && <FilterChip onRemove={() => setFilter("q", "")}>Search: {query}</FilterChip>}
        </ActiveFiltersRow>
      )}
      <ListTableCard>
        <DataTable
          table={table}
          density={density}
          framed={false}
          minWidth="min-w-table-xl"
          noResultsMessage="No accounts match"
          onClearFilters={clearFilters}
          getRowHref={(row: BankAccountRow) => `/b/${businessId}/banking/accounts/${row.id}`}
        />
        {rows.length > 0 && (
          <TableTotalsBar
            count={rows.length}
            itemLabel="accounts"
            metrics={[{ label: "Total balance", value: formatMoney(totalBookBalance, baseCurrency), tone: "primary" }]}
          />
        )}
        <ClientListPagination info={paginationInfo} onPageChange={setPage} onPageSizeChange={setPageSize} />
      </ListTableCard>
    </>
  );
}
