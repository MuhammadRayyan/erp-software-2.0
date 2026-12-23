"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { ArchiveRestore, DatabaseBackup, Download, ExternalLink, MoreHorizontal, PauseCircle, PlayCircle, RotateCcw, Trash2 } from "lucide-react";
import Link from "@/components/ui/link";
import { toast } from "@/lib/toast";
import { SimpleList, type SimpleListFilter } from "@/components/simple-list";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from "@/components/ui/dropdown-menu";
import { countLabel, formatDate, formatRelativeOpened, getBusinessDateIso } from "@/core/format";
import type { AdminBusinessSummaryRow } from "@/core/admin/tenant-service";
import {
  deleteArchivedBusinessAction,
  purgeDeletedBusinessAction,
  restoreDeletedBusinessAction,
  toggleBusinessSuspensionAction,
  unarchiveBusinessAction,
} from "./actions";
import { PurgeBusinessDialog } from "./purge-business-dialog";
import { useUnsentEInvoiceWarning } from "@/app/businesses/use-unsent-einvoices";

type Row = AdminBusinessSummaryRow;

const STATUS_OPTIONS = [
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
  { value: "archived", label: "Archived" },
  { value: "deleted", label: "Deleted" },
];

function statusOf(row: Row): "active" | "suspended" | "archived" | "deleted" {
  if (row.status === "trash") return "deleted";
  if (row.archived) return "archived";
  return row.status === "suspended" ? "suspended" : "active";
}

const STATUS_BADGE = {
  active: { tone: "success", label: "Active" },
  suspended: { tone: "warning", label: "Suspended" },
  archived: { tone: "neutral", label: "Archived" },
  deleted: { tone: "danger", label: "Deleted" },
} as const;

function BusinessActions({ row }: { row: Row }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<null | "suspend" | "reactivate" | "restore" | "delete" | "undelete">(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const state = statusOf(row);
  const unsentWarning = useUnsentEInvoiceWarning(row.id, confirm === "delete");

  async function run() {
    setPending(true);
    setError("");
    let result: { error?: string; einvoicesHeld?: number };
    try {
      result =
        confirm === "restore"
          ? await unarchiveBusinessAction(row.id)
          : confirm === "delete"
            ? await deleteArchivedBusinessAction(row.id)
            : confirm === "undelete"
              ? await restoreDeletedBusinessAction(row.id)
              : await toggleBusinessSuspensionAction(row.id, confirm === "suspend" ? "suspended" : "active");
    } catch {
      result = { error: "Something went wrong. Try again." };
    }
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(
      {
        restore: `${row.name} unarchived`,
        delete: `${row.name} deleted`,
        undelete: `${row.name} restored${result.einvoicesHeld ? ` · ${countLabel(result.einvoicesHeld, "e-invoice")} on hold` : ""}`,
        suspend: `${row.name} suspended`,
        reactivate: `${row.name} reactivated`,
      }[confirm!],
    );
    setConfirm(null);
    router.refresh();
  }

  const copy = {
    suspend: {
      title: `Suspend ${row.name}?`,
      description: "Its users can't open it until you reactivate it. No data is deleted.",
      label: "Suspend business",
      tone: "danger" as const,
    },
    reactivate: { title: `Reactivate ${row.name}?`, description: "Its users can open it again.", label: "Reactivate", tone: "primary" as const },
    restore: { title: `Unarchive ${row.name}?`, description: "It shows up again for its owner and team.", label: "Unarchive", tone: "primary" as const },
    delete: {
      title: `Delete ${row.name}?`,
      description: (
        <>
          It stays under Deleted, where you can restore it.
          {unsentWarning && <span className="mt-2 block text-warning">{unsentWarning}</span>}
        </>
      ),
      label: "Delete",
      tone: "danger" as const,
    },
    undelete: {
      title: `Restore ${row.name}?`,
      description: row.archived ? "It comes back archived, with its team." : "It comes back for its owner and team.",
      label: "Restore",
      tone: "primary" as const,
    },
  };
  const current = confirm ? copy[confirm] : null;

  return (
    <>
      <DropdownMenu>
        <DropdownMenuTrigger asChild>
          <Button variant="ghost" size="icon" className="size-8" aria-label={`Actions for ${row.name}`}>
            <MoreHorizontal className="size-4" />
          </Button>
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end" className="w-52">
          {(state === "active" || state === "suspended") && (
            <DropdownMenuItem asChild>
              <Link href={`/b/${row.id}/overview`} prefetch={false}>
                <ExternalLink className="size-4" /> Open business
              </Link>
            </DropdownMenuItem>
          )}
          {(state === "active" || state === "suspended") && (
            <DropdownMenuItem asChild>
              <Link href={`/admin/businesses/${row.id}/backups`} prefetch={false}>
                <DatabaseBackup className="size-4" /> Backups
              </Link>
            </DropdownMenuItem>
          )}
          <DropdownMenuItem asChild>
            <a href={`/api/admin/businesses/${row.id}/backup`}>
              <Download className="size-4" /> Download backup
            </a>
          </DropdownMenuItem>
          <DropdownMenuSeparator />
          {state === "deleted" ? (
            <>
              <DropdownMenuItem onSelect={() => setConfirm("undelete")}>
                <RotateCcw className="size-4" /> Restore
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setDeleteOpen(true)}>
                <Trash2 className="size-4" /> Delete permanently
              </DropdownMenuItem>
            </>
          ) : state === "archived" ? (
            <>
              <DropdownMenuItem onSelect={() => setConfirm("restore")}>
                <ArchiveRestore className="size-4" /> Unarchive
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setConfirm("delete")}>
                <Trash2 className="size-4" /> Delete
              </DropdownMenuItem>
            </>
          ) : state === "active" ? (
            <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setConfirm("suspend")}>
              <PauseCircle className="size-4" /> Suspend
            </DropdownMenuItem>
          ) : (
            <DropdownMenuItem onSelect={() => setConfirm("reactivate")}>
              <PlayCircle className="size-4" /> Reactivate
            </DropdownMenuItem>
          )}
        </DropdownMenuContent>
      </DropdownMenu>
      <PurgeBusinessDialog
        business={row}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDelete={purgeDeletedBusinessAction}
        onDeleted={() => {
          toast.success(`${row.name} permanently deleted`);
          router.refresh();
        }}
      />
      {current && (
        <ConfirmDialog
          open
          onOpenChange={(next) => {
            if (!next && !pending) {
              setConfirm(null);
              setError("");
            }
          }}
          title={current.title}
          description={current.description}
          confirmLabel={current.label}
          tone={current.tone}
          pending={pending}
          error={error}
          onConfirm={run}
        />
      )}
    </>
  );
}

const FILTERS: SimpleListFilter<Row>[] = [{ key: "status", label: "Status", all: "All statuses", options: STATUS_OPTIONS, matches: (row, value) => statusOf(row) === value }];
const searchText = (row: Row) => `${row.name} ${row.ownerName ?? ""} ${row.ownerEmail ?? ""}`;
const lastOpened = (row: Row) => (row.deletedAt ? `Deleted ${formatDate(getBusinessDateIso(new Date(row.deletedAt)))}` : formatRelativeOpened(row.lastOpenedAt));

type Cell = { row: { original: Row } };
const COLUMNS = [
  {
    accessorKey: "name",
    header: "Business",
    enableHiding: false,
    cell: ({ row: { original: row } }: Cell) => (
      <div className="py-1.5">
        <p className="font-medium text-foreground">{row.name}</p>
        <p className="text-xs text-muted-foreground">{row.country} · {row.currency}</p>
      </div>
    ),
  },
  {
    id: "owner",
    accessorFn: (row: Row) => row.ownerName ?? "",
    header: "Owner",
    cell: ({ row: { original: row } }: Cell) => (
      <div className="py-1.5">
        {row.ownerUserId ? <Link href={`/admin/tenants/${row.ownerUserId}`} className="text-primary hover:underline">{row.ownerName ?? "—"}</Link> : <span>{row.ownerName ?? "—"}</span>}
        <p className="text-xs text-muted-foreground">{row.ownerEmail}</p>
      </div>
    ),
  },
  {
    id: "status",
    accessorFn: (row: Row) => STATUS_BADGE[statusOf(row)].label,
    header: "Status",
    cell: ({ row: { original: row } }: Cell) => (
      <>
        <Badge tone={STATUS_BADGE[statusOf(row)].tone}>{STATUS_BADGE[statusOf(row)].label}</Badge>
        {row.maintenanceReason && <span className="ml-1.5" title={row.maintenanceReason}><Badge tone="danger">Closed</Badge></span>}
      </>
    ),
  },
  { accessorKey: "memberCount", header: "Members", meta: { numeric: true } },
  { accessorKey: "storageBytes", header: "Storage", meta: { numeric: true }, cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{row.storageFormatted}</span> },
  { id: "lastOpened", accessorFn: (row: Row) => row.deletedAt ?? row.lastOpenedAt ?? "", header: "Last opened", cell: ({ row: { original: row } }: Cell) => <span className="text-muted-foreground">{lastOpened(row)}</span> },
  {
    id: "actions",
    header: () => <span className="sr-only">Actions</span>,
    enableSorting: false,
    enableHiding: false,
    meta: { className: "w-12 text-right" },
    cell: ({ row: { original: row } }: Cell) => <BusinessActions row={row} />,
  },
];

const CSV = [
  { header: "Business", accessorKey: "name" },
  { header: "Country", accessorKey: "country" },
  { header: "Currency", accessorKey: "currency" },
  { header: "Owner", accessorFn: (row: Row) => row.ownerName ?? "" },
  { header: "Owner email", accessorFn: (row: Row) => row.ownerEmail ?? "" },
  { header: "Status", accessorFn: (row: Row) => STATUS_BADGE[statusOf(row)].label },
  { header: "Members", accessorKey: "memberCount" },
  { header: "Storage", accessorKey: "storageFormatted" },
  { header: "Last opened", accessorFn: lastOpened },
];

/** `ofAccount`: one account's businesses on its page, without the owner. */
export function BusinessesTable({ rows, ofAccount = false }: { rows: Row[]; ofAccount?: boolean }) {
  if (ofAccount && rows.length === 0) return <EmptyState title="No businesses yet" />;
  return (
    <SimpleList
      storageKey={ofAccount ? "admin-account-businesses" : "admin-businesses"}
      rows={rows}
      columns={ofAccount ? COLUMNS.filter((column) => column.id !== "owner") : COLUMNS}
      noun="businesses"
      searchText={searchText}
      filters={FILTERS}
      csv={CSV}
    />
  );
}
