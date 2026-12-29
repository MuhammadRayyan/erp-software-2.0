"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useActionPermission } from "@/components/permissions-provider";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";
import { setBillReadingEnabledAction } from "./actions";
import { saveAnswer } from "@/lib/action-result";

/** Settings → Document defaults → Bill reading: the per-business switch for Upload bill. */
export function BillReadingSettings({ businessId, enabled, configured }: { businessId: string; enabled: boolean; configured: boolean }) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [on, setOn] = useState(enabled);
  const [saving, setSaving] = useState(false);

  async function change(next: boolean) {
    setOn(next);
    setSaving(true);
    const result = await saveAnswer(setBillReadingEnabledAction(businessId, next));
    setSaving(false);
    if (result.error) {
      setOn(!next);
      toast.error(result.error);
      return;
    }
    toast.success(next ? "Bill reading turned on" : "Bill reading turned off");
    router.refresh();
  }

  return (
    <div className="max-w-xl space-y-3 rounded-lg border border-border bg-surface p-5">
      <div className="flex items-center justify-between gap-4">
        <Label htmlFor="aiBillReading">Read uploaded bills with AI</Label>
        <Switch id="aiBillReading" checked={on} disabled={!canEdit || saving || (!configured && !on)} onCheckedChange={change} />
      </div>
      <p className="text-sm text-muted-foreground">
        Adds <strong className="font-medium text-foreground">Upload bill</strong> to Purchases → Purchase invoices. The bill is sent to
        Google Gemini to be read, and you check the filled-in draft before saving.
      </p>
      {!configured && <p className="text-sm text-warning">Not available: this server has no reader key (GEMINI_API_KEY).</p>}
    </div>
  );
}
