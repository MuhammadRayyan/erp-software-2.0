"use client";

import { useMemo } from "react";
import { useStatusOptions } from "@/components/permissions-provider";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import Link from "@/components/ui/link";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import { useOnlyOwnCurrency } from "@/components/other-currencies-provider";
import type { CsvColumn } from "@/lib/export-csv";
import type { CashMovement } from "./cash-movement-service";

const searchText = (row: CashMovement) => `${row.number} ${row.description} ${row.reference ?? ""} ${row.account} ${row.toAccount}`;
const dateOf = (row: CashMovement) => row.date;
const STATUSES = ["posted", "void"].map((value) => ({ value, label: statusLabel(value) }));

const csvColumns = (onlyOwnCurrency: CsvColumn<CashMovement>["omit"]): CsvColumn<CashMovement>[] => [
  { header: "Number", accessorKey: "number" },
  { header: "Date", accessorKey: "date" },
  { header: "Paid from", accessorKey: "account" },
  { header: "Paid into", accessorKey: "toAccount" },
  { header: "Description", accessorKey: "description" },
  { header: "Reference", accessorFn: (row: CashMovement) => row.reference ?? "" },
  { header: "Currency", accessorKey: "currency", omit: onlyOwnCurrency },
  { header: "Amount", accessorFn: (row: CashMovement) => minorToDecimalString(row.amountMinor, row.currency, row.currencyMinorUnit) },
  { header: "Status", accessorFn: (row: CashMovement) => statusLabel(row.status) },
];

/** The transfers of every bank and cash account. */
export function CashMovementTable({ businessId, rows, accounts, serverSnapshot }: { businessId: string; rows: CashMovement[]; accounts: { id: string; name: string }[]; serverSnapshot?: ColumnVisibility }) {
  const statusOptions = useStatusOptions(STATUSES);
  const onlyOwnCurrency = useOnlyOwnCurrency("currency");
  const csv = useMemo(() => csvColumns(onlyOwnCurrency), [onlyOwnCurrency]);
  const filters = useMemo<SimpleListFilter<CashMovement>[]>(() => [
    { key: "accountId", label: "Account", all: "All accounts", options: accounts.map((account) => ({ value: account.id, label: account.name })), matches: (row, value) => row.accountId === value || row.toAccountId === value },
    { key: "status", label: "Status", all: "All statuses", options: statusOptions, matches: (row, value) => row.status === value },
  ], [accounts, statusOptions]);
  const columns = useMemo(() => {
    type Cell = { row: { original: CashMovement } };
    return [
      { accessorKey: "number", header: "Number", enableHiding: false, cell: ({ row: { original: row } }: Cell) => <Link href={`/b/${businessId}/banking/transfers/${row.id}`} className="font-medium text-primary hover:underline">{row.number}</Link> },
      { accessorKey: "date", header: "Date", cell: ({ row: { original: row } }: Cell) => formatDate(row.date) },
      { id: "account", accessorKey: "account", header: "Paid from" },
      { id: "to_account", accessorKey: "toAccount", header: "Paid into" },
      { accessorKey: "description", header: "Description", meta: { name: true }, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{row.description || "—"}</span> },
      { accessorKey: "reference", header: "Reference", meta: { defaultHidden: true }, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
      { id: "amount", accessorKey: "amountMinor", header: "Amount", meta: { numeric: true }, cell: ({ row: { original: row } }: Cell) => <span className="money">{formatMoney(row.amountMinor, row.currency, row.currencyMinorUnit)}</span> },
      { accessorKey: "status", header: "Status", cell: ({ row: { original: row } }: Cell) => <StatusBadge status={row.status} /> },
    ];
  }, [businessId]);

  return (
    <SimpleList
      storageKey="cash-movements"
      businessId={businessId}
      serverSnapshot={serverSnapshot}
      rows={rows}
      columns={columns}
      noun="account transfers"
      searchText={searchText}
      filters={filters}
      dateOf={dateOf}
      defaultSort="date"
      defaultDir="desc"
      csv={csv}
      rowHref={(row) => `/b/${businessId}/banking/transfers/${row.id}`}
      minWidth="min-w-table-xl"
    />
  );
}
