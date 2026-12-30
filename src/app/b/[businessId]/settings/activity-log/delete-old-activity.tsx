"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form-field";
import { Select } from "@/components/ui/select";
import { formatDateTime } from "@/core/format";
import type { ActivityLogSettings } from "@/modules/activity-log/activity-log-service";
import { runActivityLogCleanupAction } from "@/modules/activity-log/actions";
import { actionErrorMessage } from "@/lib/action-result";

const PERIODS = [
  { value: "30", label: "30 days" },
  { value: "60", label: "60 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "180 days" },
  { value: "365", label: "1 year" },
  { value: "730", label: "2 years" },
  { value: "2555", label: "7 years" },
];

/** Deletes old activity when an administrator asks for it. Nothing is deleted by itself. */
export function DeleteOldActivity({ businessId, last }: { businessId: string; last: ActivityLogSettings }) {
  const router = useRouter();
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [days, setDays] = useState("2555");
  const [pending, setPending] = useState(false);
  const period = PERIODS.find((option) => option.value === days)!.label;

  function remove() {
    ask({
      title: "Delete old activity?",
      description: `Activity older than ${period} is deleted permanently. What was done to posted documents and the books stays.`,
      confirmLabel: "Delete activity",
      tone: "danger",
      onConfirm: async () => {
        setPending(true);
        try {
          const { deletedCount } = await runActivityLogCleanupAction(businessId, Number(days));
          toast.success(deletedCount > 0 ? `Deleted ${deletedCount} activity entries older than ${period}` : `Nothing older than ${period} to delete`);
          router.refresh();
        } catch (error) {
          toast.error(actionErrorMessage(error, "Old activity could not be deleted."));
        } finally {
          setPending(false);
        }
      },
    });
  }

  return (
    <section className="max-w-3xl space-y-4 rounded-lg border border-border bg-surface-raised p-4">
      <FormField label="Delete activity older than" htmlFor="olderThan" className="max-w-xs">
        <Select id="olderThan" ariaLabel="Delete activity older than" value={days} onValueChange={setDays} options={PERIODS} />
      </FormField>
      <div className="flex flex-wrap items-center gap-x-4 gap-y-2">
        <Button variant="secondary" size="sm" onClick={remove} loading={pending} className="gap-1.5 text-danger hover:bg-danger/10 hover:text-danger">
          <Trash2 className="size-3.5" />
          Delete
        </Button>
        {last.lastCleanupAt ? (
          <p className="text-sm text-muted-foreground">Last: {formatDateTime(last.lastCleanupAt)} · {last.lastCleanupCount} deleted</p>
        ) : null}
      </div>
      {confirmDialog}
    </section>
  );
}
