"use client";

import { useMemo } from "react";
import { useStatusOptions } from "@/components/permissions-provider";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { StatusBadge, statusLabel } from "@/components/status-badge";
import Link from "@/components/ui/link";
import type { ColumnVisibility } from "@/components/use-column-visibility";
import { formatDate, formatMoney, minorToDecimalString } from "@/core/format";
import type { CashMovement } from "./cash-movement-service";

const KINDS = { money_in: "Money in", money_out: "Money out", transfer: "Transfer" };
const kindOf = (row: CashMovement) => KINDS[row.kind];
const accountOf = (row: CashMovement) => (row.toAccount ? `${row.account} → ${row.toAccount}` : row.account);
/** Money out is negative; a transfer only changes place. */
const signed = (row: CashMovement) => (row.kind === "money_out" ? -row.amountMinor : row.amountMinor);
const searchText = (row: CashMovement) => `${row.number} ${row.contactName ?? ""} ${row.description} ${row.reference ?? ""} ${accountOf(row)}`;
const dateOf = (row: CashMovement) => row.date;
const STATUSES = ["draft", "pending_approval", "posted", "void"].map((value) => ({ value, label: statusLabel(value) }));

const CSV = [
  { header: "Number", accessorKey: "number" },
  { header: "Type", accessorFn: kindOf },
  { header: "Date", accessorKey: "date" },
  { header: "Account", accessorFn: accountOf },
  { header: "Name", accessorFn: (row: CashMovement) => row.contactName ?? "" },
  { header: "Description", accessorKey: "description" },
  { header: "Reference", accessorFn: (row: CashMovement) => row.reference ?? "" },
  { header: "Currency", accessorKey: "currency" },
  { header: "Amount", accessorFn: (row: CashMovement) => minorToDecimalString(signed(row), row.currency, row.currencyMinorUnit) },
  { header: "Status", accessorFn: (row: CashMovement) => statusLabel(row.status) },
];

/** Money in, money out and transfers of every bank and cash account in one list. */
export function CashMovementTable({ businessId, rows, accounts, serverSnapshot }: { businessId: string; rows: CashMovement[]; accounts: { id: string; name: string }[]; serverSnapshot?: ColumnVisibility }) {
  const statusOptions = useStatusOptions(STATUSES);
  const filters = useMemo<SimpleListFilter<CashMovement>[]>(() => [
    { key: "type", label: "Type", all: "All types", options: Object.entries(KINDS).map(([value, label]) => ({ value, label })), matches: (row, value) => row.kind === value },
    { key: "accountId", label: "Account", all: "All accounts", options: accounts.map((account) => ({ value: account.id, label: account.name })), matches: (row, value) => row.accountId === value || row.toAccountId === value },
    { key: "status", label: "Status", all: "All statuses", options: statusOptions, matches: (row, value) => row.status === value },
  ], [accounts, statusOptions]);
  const columns = useMemo(() => {
    type Cell = { row: { original: CashMovement } };
    return [
      { accessorKey: "number", header: "Number", enableHiding: false, cell: ({ row: { original: row } }: Cell) => <Link href={`/b/${businessId}${row.path}`} className="font-medium text-primary hover:underline">{row.number}</Link> },
      { accessorKey: "date", header: "Date", cell: ({ row: { original: row } }: Cell) => formatDate(row.date) },
      { id: "type", accessorFn: kindOf, header: "Type" },
      { id: "account", accessorFn: accountOf, header: "Account" },
      { id: "contact_name", accessorFn: (row: CashMovement) => row.contactName ?? "", header: "Name", meta: { defaultHidden: true, wrap: true }, cell: ({ row: { original: row } }: Cell) => row.contactName || <span className="text-muted-foreground">—</span> },
      { accessorKey: "description", header: "Description", meta: { wrap: true }, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{row.description || "—"}</span> },
      { accessorKey: "reference", header: "Reference", meta: { defaultHidden: true }, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{row.reference || "—"}</span> },
      { id: "amount", accessorFn: signed, header: "Amount", meta: { numeric: true }, cell: ({ row: { original: row } }: Cell) => <span className="money">{formatMoney(signed(row), row.currency, row.currencyMinorUnit)}</span> },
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
      csv={CSV}
      rowHref={(row) => `/b/${businessId}${row.path}`}
      minWidth="min-w-table-xl"
    />
  );
}
