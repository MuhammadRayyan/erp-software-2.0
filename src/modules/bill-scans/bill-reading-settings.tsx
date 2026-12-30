"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useActionPermission } from "@/components/permissions-provider";
import { InfoTip } from "@/components/ui/info-tip";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";
import { setBillReadingEnabledAction } from "./actions";
import { saveAnswer } from "@/lib/action-result";

/** Settings → Defaults: the per-business switch for Upload bill. */
export function BillReadingSettings({ businessId, enabled }: { businessId: string; enabled: boolean }) {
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
    <div className="flex items-center justify-between gap-4 border-t border-border pt-5">
      <span className="flex items-center gap-1.5">
        <Label htmlFor="aiBillReading">Read uploaded bills with AI</Label>
        <InfoTip label="About reading bills">Adds Upload bill to Purchase invoices. The bill is sent to Google Gemini to be read, and you check the draft before saving.</InfoTip>
      </span>
      <Switch id="aiBillReading" checked={on} disabled={!canEdit || saving} onCheckedChange={change} />
    </div>
  );
}
