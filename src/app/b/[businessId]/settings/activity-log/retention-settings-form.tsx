"use client";

import { useState } from "react";
import { Trash2 } from "lucide-react";
import { toast } from "@/lib/toast";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { FormField } from "@/components/ui/form-field";
import { SaveBar } from "@/components/ui/save-bar";
import { Select } from "@/components/ui/select";
import { formatDateTime } from "@/core/format";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import type { ActivityLogSettings } from "@/modules/activity-log/activity-log-service";
import {
  runActivityLogCleanupAction,
  updateActivityLogSettingsAction,
} from "@/modules/activity-log/actions";

const RETENTION_OPTIONS = [
  { value: "30", label: "30 days (1 month)" },
  { value: "60", label: "60 days (2 months)" },
  { value: "90", label: "90 days (recommended)" },
  { value: "180", label: "180 days (6 months)" },
  { value: "365", label: "365 days (1 year)" },
  { value: "730", label: "730 days (2 years)" },
  { value: "2555", label: "2,555 days (7 years · statutory tax)" },
];

/** Retention tab of the activity log (administrators only). */
export function RetentionSettingsForm({
  businessId,
  initialSettings,
  onPruned,
}: {
  businessId: string;
  initialSettings: ActivityLogSettings;
  /** Reloads the Log tab after old entries are removed. */
  onPruned?: () => Promise<void> | void;
}) {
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
          ? `Automated retention cleanup on (${updated.retentionDays} days).`
          : "Automated retention cleanup off. Activity is kept indefinitely.",
      );
    } catch (err) {
      toast.error(err instanceof Error ? err.message : "Failed to update retention policy.");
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
      title: "Purge old activity logs?",
      description: `Permanently purge all activity logs older than ${days} days? This action cannot be undone.`,
      confirmLabel: "Purge logs",
      tone: "danger",
      onConfirm: async () => {
        setPruning(true);
        try {
          const result = await runActivityLogCleanupAction(businessId, days);
          toast.success(
            result.deletedCount > 0
              ? `Pruned ${result.deletedCount} activity logs older than ${days} days (${result.cutoffDate.slice(0, 10)}).`
              : `No activity logs older than ${days} days to prune.`,
          );
          setSaved((prev) => ({ ...prev, lastCleanupAt: result.lastCleanupAt, lastCleanupCount: result.deletedCount }));
          await onPruned?.();
        } finally {
          setPruning(false);
        }
      },
    });
  }

  return (
    <div className="max-w-3xl space-y-5">
      <section className="space-y-4 rounded-lg border border-border bg-surface-raised p-4">
        <div className="flex items-center gap-3">
          <Checkbox
            id="retentionEnabled"
            checked={retentionEnabled}
            onCheckedChange={(checked) => setRetentionEnabled(checked === true)}
          />
          <label htmlFor="retentionEnabled" className="cursor-pointer text-sm font-medium text-foreground">
            Delete old activity automatically
          </label>
        </div>
        <FormField label="Keep activity for" htmlFor="retentionDays" className="max-w-xs">
          <Select
            id="retentionDays"
            ariaLabel="Keep activity for"
            value={String(retentionDays)}
            onValueChange={(value) => setRetentionDays(Number(value))}
            options={RETENTION_OPTIONS}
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
          Prune expired logs now
        </Button>
      </section>

      <SaveBar dirty={dirty} saving={saving} onSave={handleSave} onDiscard={handleDiscard} />
      {confirmDialog}
    </div>
  );
}
