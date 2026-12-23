"use client";

import Link from "@/components/ui/link";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { Badge } from "@/components/ui/badge";
import { moduleKeys } from "@/core/permissions/module-access";
import type { TenantSummaryRow } from "@/core/admin/tenant-service";
import { AccountActionsMenu } from "./account-actions";
import { AccountStatusBadge, accountStatusOf, trialSummary } from "./admin-ui";

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "invited", label: "Invited" },
  { value: "not_invited", label: "Not invited" },
  { value: "read_only", label: "Read-only" },
  { value: "suspended", label: "Suspended" },
];

/** "2 / 3"; a platform admin's own account has no limit, so just "2". */
function usage(used: number, max: number | null) {
  return (
    <span className="tabular-nums">
      {used}
      {max !== null && <span className="text-muted-foreground"> / {max}</span>}
    </span>
  );
}

const FILTERS: SimpleListFilter<TenantSummaryRow>[] = [
  { key: "status", label: "Status", all: "All statuses", options: STATUS_OPTIONS, matches: (row, value) => accountStatusOf(row) === value },
];

const searchText = (row: TenantSummaryRow) => `${row.name} ${row.email}`;
const statusLabel = (row: TenantSummaryRow) => STATUS_OPTIONS.find((option) => option.value === accountStatusOf(row))?.label ?? "";
const modulesOf = (row: TenantSummaryRow) => (row.allowedModuleCount === null ? "All" : `${row.allowedModuleCount} of ${moduleKeys.length}`);

type Cell = { row: { original: TenantSummaryRow } };
const COLUMNS = [
  {
    accessorKey: "name",
    header: "Account",
    enableHiding: false,
    cell: ({ row: { original: row } }: Cell) => (
      <div className="py-1.5">
        <Link href={`/admin/tenants/${row.id}`} className="font-medium text-primary hover:underline">{row.name}</Link>
        {row.isSuperAdmin && <Badge tone="info" className="ml-2">Platform admin</Badge>}
        <p className="text-xs text-muted-foreground">{row.email}</p>
      </div>
    ),
  },
  {
    id: "status",
    accessorFn: statusLabel,
    header: "Status",
    cell: ({ row: { original: row } }: Cell) => (
      <>
        <AccountStatusBadge status={accountStatusOf(row)} />
        {trialSummary(row.plan) && <span className="ml-2 text-xs text-muted-foreground">{trialSummary(row.plan)}</span>}
      </>
    ),
  },
  { accessorKey: "businessCount", header: "Businesses", meta: { numeric: true }, cell: ({ row: { original: row } }: Cell) => usage(row.businessCount, row.isSuperAdmin ? null : row.maxBusinesses) },
  { accessorKey: "subUsersCount", header: "Users", meta: { numeric: true }, cell: ({ row: { original: row } }: Cell) => usage(row.subUsersCount, row.isSuperAdmin ? null : row.maxUsers) },
  { id: "modules", accessorFn: (row: TenantSummaryRow) => row.allowedModuleCount ?? moduleKeys.length, header: "Modules", cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{modulesOf(row)}</span> },
  { accessorKey: "storageBytes", header: "Storage", meta: { numeric: true }, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{row.storageFormatted}</span> },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    enableSorting: false,
    enableHiding: false,
    meta: { className: "w-12 text-right" },
    // A platform admin is managed on the admins page.
    cell: ({ row: { original: row } }: Cell) => row.isSuperAdmin ? null : (
      <AccountActionsMenu account={{ id: row.id, name: row.name, email: row.email, status: row.status, invited: row.invited, inviteSent: row.inviteSent, accountStatus: row.plan.status }} />
    ),
  },
];

const CSV = [
  { header: "Account", accessorKey: "name" as const },
  { header: "Email", accessorKey: "email" as const },
  { header: "Status", accessorFn: statusLabel },
  { header: "Businesses", accessorKey: "businessCount" as const },
  { header: "Users", accessorKey: "subUsersCount" as const },
  { header: "Modules", accessorFn: modulesOf },
  { header: "Storage", accessorKey: "storageFormatted" as const },
];

export function AccountsTable({ rows }: { rows: TenantSummaryRow[] }) {
  return (
    <SimpleList
      storageKey="admin-accounts"
      rows={rows}
      columns={COLUMNS}
      noun="accounts"
      searchText={searchText}
      filters={FILTERS}
      csv={CSV}
      rowHref={(row) => `/admin/tenants/${row.id}`}
      minWidth="min-w-table-xl"
    />
  );
}
