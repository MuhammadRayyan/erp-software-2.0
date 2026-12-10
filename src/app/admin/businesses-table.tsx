"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { ArchiveRestore, ExternalLink, MoreHorizontal, PauseCircle, PlayCircle, Trash2 } from "lucide-react";
import Link from "@/components/ui/link";
import { toast } from "@/lib/toast";
import { ListToolbar, SearchInput, StatusFilterSelect } from "@/components/list-toolbar";
import { ListTableCard } from "@/components/ui/data-table";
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
import { formatRelativeOpened } from "@/core/format";
import type { AdminBusinessSummaryRow } from "@/core/admin/tenant-service";
import { deleteArchivedBusinessAction, toggleBusinessSuspensionAction, unarchiveBusinessAction } from "./actions";
import { DeleteBusinessDialog } from "../businesses/delete-business-dialog";

type Row = AdminBusinessSummaryRow;
type Filter = "" | "active" | "suspended" | "archived";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "suspended", label: "Suspended" },
  { value: "archived", label: "Archived" },
];

function statusOf(row: Row): "active" | "suspended" | "archived" {
  if (row.archived) return "archived";
  return row.status === "suspended" ? "suspended" : "active";
}

const STATUS_BADGE = {
  active: { tone: "success", label: "Active" },
  suspended: { tone: "warning", label: "Suspended" },
  archived: { tone: "neutral", label: "Archived" },
} as const;

function BusinessActions({ row }: { row: Row }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<null | "suspend" | "reactivate" | "restore">(null);
  const [deleteOpen, setDeleteOpen] = useState(false);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");
  const state = statusOf(row);

  async function run() {
    setPending(true);
    setError("");
    const result =
      confirm === "restore"
        ? await unarchiveBusinessAction(row.id)
        : await toggleBusinessSuspensionAction(row.id, confirm === "suspend" ? "suspended" : "active");
    setPending(false);
    if (result.error) return setError(result.error);
    toast.success(
      confirm === "restore" ? `${row.name} unarchived.` : confirm === "suspend" ? `${row.name} suspended.` : `${row.name} reactivated.`,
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
          {state !== "archived" && (
            <DropdownMenuItem asChild>
              <Link href={`/b/${row.id}/overview`} prefetch={false}>
                <ExternalLink className="size-4" /> Open business
              </Link>
            </DropdownMenuItem>
          )}
          {state !== "archived" && <DropdownMenuSeparator />}
          {state === "archived" ? (
            <>
              <DropdownMenuItem onSelect={() => setConfirm("restore")}>
                <ArchiveRestore className="size-4" /> Unarchive
              </DropdownMenuItem>
              <DropdownMenuSeparator />
              <DropdownMenuItem className="text-danger focus:text-danger" onSelect={() => setDeleteOpen(true)}>
                <Trash2 className="size-4" /> Delete permanently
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
      <DeleteBusinessDialog
        business={row}
        open={deleteOpen}
        onOpenChange={setDeleteOpen}
        onDelete={deleteArchivedBusinessAction}
        onDeleted={() => {
          toast.success(`${row.name} deleted.`);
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

export function BusinessesTable({ rows, compact = false }: { rows: Row[]; compact?: boolean }) {
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState<Filter>("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter((r) => {
      if (status && statusOf(r) !== status) return false;
      if (!q) return true;
      return [r.name, r.ownerName ?? "", r.ownerEmail ?? ""].some((v) => v.toLowerCase().includes(q));
    });
  }, [rows, query, status]);

  return (
    <div>
      {!compact && (
        <ListToolbar>
          <SearchInput value={query} onChange={setQuery} placeholder="Search businesses or owners…" />
          <StatusFilterSelect value={status} onChange={(v) => setStatus(v as Filter)} options={STATUS_OPTIONS} />
        </ListToolbar>
      )}
      <ListTableCard>
        {filtered.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted-foreground">
            {rows.length === 0 ? "No businesses yet." : "No businesses match your filters."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-lg">
              <thead>
                <tr>
                  <th>Business</th>
                  {!compact && <th>Owner</th>}
                  <th>Status</th>
                  <th className="col-numeric">Members</th>
                  <th className="col-numeric">Storage</th>
                  <th>Last opened</th>
                  <th className="w-12" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => {
                  const badge = STATUS_BADGE[statusOf(row)];
                  return (
                    <tr key={row.id}>
                      <td className="py-2">
                        <p className="font-medium text-foreground">{row.name}</p>
                        <p className="text-xs text-muted-foreground">{row.country} · {row.currency}</p>
                      </td>
                      {!compact && (
                        <td className="py-2">
                          {row.ownerUserId ? (
                            <Link href={`/admin/tenants/${row.ownerUserId}`} className="hover:underline">
                              {row.ownerName ?? "—"}
                            </Link>
                          ) : (
                            <span>{row.ownerName ?? "—"}</span>
                          )}
                          <p className="text-xs text-muted-foreground">{row.ownerEmail}</p>
                        </td>
                      )}
                      <td><Badge tone={badge.tone}>{badge.label}</Badge></td>
                      <td className="col-numeric">{row.memberCount}</td>
                      <td className="col-numeric text-muted-foreground">{row.storageFormatted}</td>
                      <td className="text-muted-foreground">{formatRelativeOpened(row.lastOpenedAt)}</td>
                      <td><BusinessActions row={row} /></td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </ListTableCard>
    </div>
  );
}
