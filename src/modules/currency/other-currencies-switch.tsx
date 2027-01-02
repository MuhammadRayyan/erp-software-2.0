"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { InfoTip } from "@/components/ui/info-tip";
import { Label } from "@/components/ui/label";
import { Switch } from "@/components/ui/switch";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { setOtherCurrenciesAction } from "./actions";

/** Settings → Currencies: the one switch for every currency besides the business's own. */
export function OtherCurrenciesSwitch({ businessId, baseCode, enabled, isAdmin }: { businessId: string; baseCode: string; enabled: boolean; isAdmin: boolean }) {
  const router = useRouter();
  const [on, setOn] = useState(enabled);
  const [saving, setSaving] = useState(false);

  async function change(next: boolean) {
    setOn(next);
    setSaving(true);
    const result = await saveAnswer(setOtherCurrenciesAction(businessId, next));
    setSaving(false);
    if (result.error) {
      setOn(!next);
      toast.error(result.error);
      return;
    }
    toast.success(next ? "Other currencies turned on" : "Other currencies turned off");
    router.refresh();
  }

  return (
    <div className="flex items-center justify-between gap-4 rounded-lg border border-border bg-surface-raised p-4">
      <span className="flex items-center gap-1.5">
        <Label htmlFor="otherCurrencies">Other currencies</Label>
        <InfoTip label="About other currencies">Off: everything new is in {baseCode}. What already is in another currency keeps it, and can still be edited and paid.</InfoTip>
      </span>
      <Switch id="otherCurrencies" checked={on} disabled={!isAdmin || saving} onCheckedChange={change} />
    </div>
  );
}
