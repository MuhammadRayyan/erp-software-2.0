"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form-field";
import { SaveBar } from "@/components/ui/save-bar";
import { Select } from "@/components/ui/select";
import { formatDateTime } from "@/core/format";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import type { ActivityLogSettings } from "@/modules/activity-log/activity-log-service";
import { runActivityLogCleanupAction, updateActivityLogSettingsAction } from "@/modules/activity-log/actions";
import { actionErrorMessage } from "@/lib/action-result";

const RETENTION_OPTIONS = [
  { value: "30", label: "30 days" },
  { value: "60", label: "60 days" },
  { value: "90", label: "90 days" },
  { value: "180", label: "180 days" },
  { value: "365", label: "1 year" },
  { value: "730", label: "2 years" },
  { value: "2555", label: "7 years (recommended)" },
];
const periodLabel = (days: number) => RETENTION_OPTIONS.find((option) => option.value === String(days))?.label.replace(" (recommended)", "") ?? `${days} days`;

/** Retention tab of the activity log (administrators only). */
export function RetentionSettingsForm({
  businessId,
  initialSettings,
}: {
  businessId: string;
  initialSettings: ActivityLogSettings;
}) {
  const router = useRouter();
  const { ask, dialog: confirmDialog } = useConfirmDialog();
  const [saved, setSaved] = useState<ActivityLogSettings>(initialSettings);
  const [retentionEnabled, setRetentionEnabled] = useState(initialSettings.retentionEnabled);
  const [retentionDays, setRetentionDays] = useState(initialSettings.retentionDays);
  const [saving, setSaving] = useState(false);
  const [pruning, setPruning] = useState(false);

  const dirty = retentionEnabled !== saved.retentionEnabled || retentionDays !== saved.retentionDays;
  useUnsavedChanges(dirty);

  async function handleSave() {
    setSaving(true);
    try {
      const updated = await updateActivityLogSettingsAction(businessId, { retentionEnabled, retentionDays });
      setSaved(updated);
      setRetentionEnabled(updated.retentionEnabled);
      setRetentionDays(updated.retentionDays);
      toast.success(
        updated.retentionEnabled
          ? `Old activity is deleted after ${periodLabel(updated.retentionDays)}`
          : "Activity is kept until you delete it",
      );
    } catch (err) {
      toast.error(actionErrorMessage(err, "The setting could not be saved."));
    } finally {
      setSaving(false);
    }
  }

  function handleDiscard() {
    setRetentionEnabled(saved.retentionEnabled);
    setRetentionDays(saved.retentionDays);
  }

  function handlePrune() {
    const days = saved.retentionDays;
    ask({
      title: "Delete old activity?",
      description: `Activity older than ${periodLabel(days)} is deleted permanently. What was done to posted documents and the books stays.`,
      confirmLabel: "Delete activity",
      tone: "danger",
      onConfirm: async () => {
        setPruning(true);
        try {
          const result = await runActivityLogCleanupAction(businessId, days);
          toast.success(
            result.deletedCount > 0
              ? `Deleted ${result.deletedCount} activity entries older than ${periodLabel(days)}`
              : `Nothing older than ${periodLabel(days)} to delete`,
          );
          setSaved((prev) => ({ ...prev, lastCleanupAt: result.lastCleanupAt, lastCleanupCount: result.deletedCount }));
          router.refresh();
        } finally {
          setPruning(false);
        }
      },
    });
  }

  return (
    <div className="max-w-3xl space-y-5">
      <section className="space-y-4 rounded-lg border border-border bg-surface-raised p-4">
        <CheckboxField
          id="retentionEnabled"
          checked={retentionEnabled}
          onCheckedChange={(checked) => setRetentionEnabled(checked === true)}
          label="Delete old activity automatically"
        />
        <FormField label="Keep activity for" htmlFor="retentionDays" className="max-w-xs">
          <Select
            id="retentionDays"
            ariaLabel="Keep activity for"
            value={String(retentionDays)}
            onValueChange={(value) => setRetentionDays(Number(value))}
            options={RETENTION_OPTIONS.some((option) => option.value === String(saved.retentionDays)) ? RETENTION_OPTIONS : [...RETENTION_OPTIONS, { value: String(saved.retentionDays), label: periodLabel(saved.retentionDays) }]}
          />
        </FormField>
      </section>

      <section className="flex flex-col gap-3 rounded-lg border border-border bg-surface-raised p-4 sm:flex-row sm:items-center sm:justify-between">
        <div className="text-sm">
          <p className="font-medium text-foreground">Last cleanup</p>
          <p className="text-muted-foreground">
            {saved.lastCleanupAt
              ? `${formatDateTime(saved.lastCleanupAt)} · ${saved.lastCleanupCount} removed`
              : "Never"}
          </p>
        </div>
        <Button
          variant="secondary"
          size="sm"
          onClick={handlePrune}
          loading={pruning}
          className="gap-1.5 self-start text-danger hover:bg-danger/10 hover:text-danger sm:self-auto"
        >
          <Trash2 className="size-3.5" />
          Delete old activity now
        </Button>
      </section>

      <SaveBar dirty={dirty} saving={saving} onSave={handleSave} onDiscard={handleDiscard} />
      {confirmDialog}
    </div>
  );
}
