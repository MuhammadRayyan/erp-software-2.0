"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { useActionPermission } from "@/components/permissions-provider";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { toast } from "@/lib/toast";
import { setOptionalFieldsAsTickBoxesAction } from "./actions";
import { saveAnswer } from "@/lib/action-result";

/** Settings → Document defaults → Form defaults: optional fields behind tick boxes, or always shown. */
export function OptionalFieldsSettings({ businessId, enabled }: { businessId: string; enabled: boolean }) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [on, setOn] = useState(enabled);
  const [saving, setSaving] = useState(false);

  async function change(next: boolean) {
    setOn(next);
    setSaving(true);
    const result = await saveAnswer(setOptionalFieldsAsTickBoxesAction(businessId, next));
    setSaving(false);
    if (result.error) {
      setOn(!next);
      toast.error(result.error);
      return;
    }
    toast.success(next ? "Optional fields shown as tick boxes" : "Optional fields always shown");
    router.refresh();
  }

  return (
    <div className="flex max-w-xl items-center justify-between gap-4 rounded-lg border border-border bg-surface p-4">
      <Label htmlFor="optionalFieldsAsTickBoxes">Optional fields as tick boxes</Label>
      <Switch id="optionalFieldsAsTickBoxes" checked={on} disabled={!canEdit || saving} onCheckedChange={change} />
    </div>
  );
}
