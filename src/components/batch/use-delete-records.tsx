"use client";

import { useCallback } from "react";
import { Trash2 } from "lucide-react";
import { DropdownMenuItem, DropdownMenuSeparator } from "@/components/ui/dropdown-menu";
import { useActionPermission } from "@/components/permissions-provider";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DELETABLE_RECORDS, type DeletableKind } from "@/modules/shared/deletable-records";
import { deleteRecordsAction } from "@/modules/shared/delete-records-action";
import { useBatchRunner } from "./use-batch-runner";

type Row = { id: string; name: string };

/** Asks, then deletes the records nothing uses. One in use stays, and the message says what uses it. Render `dialog` outside the menu. */
export function useDeleteRecords(businessId: string, kind: DeletableKind) {
  const { ask, dialog } = useConfirmDialog();
  const { report } = useBatchRunner();

  const askDelete = useCallback((rows: readonly Row[], onDone?: () => void) => {
    const { noun } = DELETABLE_RECORDS[kind];
    const single = rows.length === 1 ? rows[0] : null;
    ask({
      title: single ? `Delete ${single.name}?` : `Delete ${rows.length} ${noun.many}?`,
      description: single ? "This can't be undone." : `Any ${noun.one} in use is kept. This can't be undone.`,
      confirmLabel: `Delete ${single ? noun.one : noun.many}`,
      onConfirm: async () => {
        const result = await deleteRecordsAction(businessId, kind, rows.map((row) => row.id));
        if (single && result.failedCount) throw new Error(result.errors[0].error);
        report(result, { noun, done: "Deleted", verb: "delete", onSuccess: onDone });
      },
    });
  }, [ask, report, businessId, kind]);
  return { askDelete, dialog };
}

/** "Delete" at the end of a row's menu. */
export function RowDeleteMenuItem({ onSelect }: { onSelect: () => void }) {
  if (!useActionPermission("delete")) return null;
  return (
    <>
      <DropdownMenuSeparator />
      <DropdownMenuItem permission="delete" className="text-danger focus:text-danger" onSelect={onSelect}>
        <Trash2 className="size-4" /> Delete
      </DropdownMenuItem>
    </>
  );
}
RowDeleteMenuItem.rights = () => ({ permission: "delete" as const });
