"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { DatabaseBackup, Download, RotateCcw } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { ListRowActions } from "@/components/list-row-actions";
import { Button } from "@/components/ui/button";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { ListTableCard } from "@/components/ui/data-table";
import { DropdownMenuItem } from "@/components/ui/dropdown-menu";
import { countLabel, formatBytes, formatDateTime } from "@/core/format";
import { toast } from "@/lib/toast";
import type { RestorePoint } from "@/core/businesses/restore-point-service";
import { createRestorePointAction, deleteRestorePointAction, restoreBusinessAction } from "./restore-point-actions";

const KIND_LABEL: Record<RestorePoint["kind"], string> = { manual: "Manual", daily: "Daily", before_restore: "Before a restore" };

export function BackUpNowButton({ businessId, disabled }: { businessId: string; disabled?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  async function backUp() {
    setPending(true);
    const result = await createRestorePointAction(businessId).catch(() => ({ error: "The backup could not be made." }));
    setPending(false);
    if (result.error) return toast.error(result.error);
    toast.success("Backup made");
    router.refresh();
  }
  return (
    <Button onClick={backUp} disabled={disabled || pending}>
      <DatabaseBackup className="size-4" /> {pending ? "Backing up…" : "Back up now"}
    </Button>
  );
}

/** The backups a business can be put back to. The same list for its administrators and the platform admin. */
export function RestorePoints({ businessId, businessName, points, canChange }: { businessId: string; businessName: string; points: RestorePoint[]; canChange: boolean }) {
  const router = useRouter();
  const [confirm, setConfirm] = useState<{ kind: "restore" | "delete"; point: RestorePoint } | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  async function run() {
    if (!confirm) return;
    setPending(true);
    setError("");
    try {
      if (confirm.kind === "restore") {
        const result = await restoreBusinessAction(businessId, confirm.point.id);
        if (result.error !== undefined) return setError(result.error);
        toast.success(`Restored${result.eInvoicesHeld ? ` · ${countLabel(result.eInvoicesHeld, "e-invoice")} on hold` : ""}`);
      } else {
        const result = await deleteRestorePointAction(businessId, confirm.point.id);
        if (result.error !== undefined) return setError(result.error);
        toast.success("Backup deleted");
      }
      setConfirm(null);
      router.refresh();
    } catch {
      setError("Something went wrong. Try again.");
    } finally {
      setPending(false);
    }
  }

  if (points.length === 0) return <EmptyState title="No backups yet" />;
  const when = confirm ? formatDateTime(confirm.point.createdAt) : "";
  return (
    <>
      <ListTableCard>
        <div className="overflow-x-auto">
          <table className="data-table min-w-table-sm">
            <thead>
              <tr>
                <th>Date</th>
                <th>Type</th>
                <th>By</th>
                <th className="col-numeric">Size</th>
                <th className="w-24" aria-label="Actions" />
              </tr>
            </thead>
            <tbody>
              {points.map((point) => (
                <tr key={point.id}>
                  <td className="font-medium">{formatDateTime(point.createdAt)}</td>
                  <td>{KIND_LABEL[point.kind]}</td>
                  <td className="text-muted-foreground">{point.createdBy ?? "Automatic"}</td>
                  <td className="col-numeric text-muted-foreground">{formatBytes(point.sizeBytes)}</td>
                  <td>
                    <ListRowActions
                      name={formatDateTime(point.createdAt)}
                      menu={
                        <>
                          {canChange && (
                            <DropdownMenuItem onSelect={() => setConfirm({ kind: "restore", point })}>
                              <RotateCcw className="size-4" /> Restore
                            </DropdownMenuItem>
                          )}
                          <DropdownMenuItem asChild>
                            <a href={`/api/businesses/${businessId}/restore-points/${point.id}`}>
                              <Download className="size-4" /> Download
                            </a>
                          </DropdownMenuItem>
                        </>
                      }
                      canDelete={canChange}
                      deletePermission="backup"
                      onDelete={() => setConfirm({ kind: "delete", point })}
                    />
                  </td>
                </tr>
              ))}
            </tbody>
          </table>
        </div>
      </ListTableCard>
      {confirm && (
        <ConfirmDialog
          open
          onOpenChange={(open) => {
            if (open || pending) return;
            setConfirm(null);
            setError("");
          }}
          title={confirm.kind === "restore" ? `Restore ${businessName} to ${when}?` : "Delete this backup?"}
          description={
            confirm.kind === "restore"
              ? "Everything entered after that time is removed. A backup of the business as it is now is made first, so you can undo this."
              : when
          }
          confirmLabel={confirm.kind === "restore" ? "Restore" : "Delete"}
          pending={pending}
          error={error}
          onConfirm={run}
        />
      )}
    </>
  );
}
