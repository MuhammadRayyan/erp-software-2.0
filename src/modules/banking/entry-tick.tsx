"use client";

import { useOptimistic, useTransition } from "react";
import { useRouter } from "next/navigation";
import { useActionPermission } from "@/components/permissions-provider";
import { Checkbox } from "@/components/ui/checkbox";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { tickEntriesAction } from "./actions";

/** "On the statement": ticks an entry of the open reconciliation, or all of them (`ids`), as seen on a paper statement. */
export function EntryTick({ businessId, accountId, reconciliationId, ids, ticked, label }: { businessId: string; accountId: string; reconciliationId: string; ids: string[]; ticked: boolean; label: string }) {
  const router = useRouter();
  const canEdit = useActionPermission("edit");
  const [pending, startTransition] = useTransition();
  const [checked, setChecked] = useOptimistic(ticked);
  return (
    <Checkbox
      checked={checked}
      disabled={!canEdit || pending || !ids.length}
      aria-label={label}
      onCheckedChange={(value) => startTransition(async () => {
        setChecked(value === true);
        const result = await saveAnswer(tickEntriesAction(businessId, accountId, reconciliationId, ids, value === true));
        if (result.error) toast.error(result.error);
        router.refresh();
      })}
    />
  );
}
