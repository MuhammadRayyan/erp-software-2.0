"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { batchApplyBankRulesAction } from "./actions";
import { ruleRunMessage } from "./bank-rule-message";

export function BatchAutoCategorizeButton({
  businessId,
  accountId,
  matchesCount,
}: {
  businessId: string;
  accountId: string;
  matchesCount: number;
}) {
  const [pending, startTransition] = useTransition();
  const router = useRouter();

  if (matchesCount === 0) return null;

  function handleBatchApply() {
    startTransition(async () => {
      const { error, run } = await saveAnswer(batchApplyBankRulesAction(businessId, accountId));
      if (!run) {
        toast.error(error ?? "The bank rules could not be applied.");
        return;
      }
      const { complete, title, reasons } = ruleRunMessage(run);
      const recorded = run.appliedCount ? { action: { label: "View", onClick: () => router.push(`/b/${businessId}/banking/accounts/${accountId}?section=imported&status=created`) } } : {};
      if (complete) toast.success(title, recorded);
      // Reasons take longer to read than a "done".
      else toast.warning(title, { ...recorded, description: reasons.map((reason) => <p key={reason}>{reason}</p>), duration: 20_000 });
      router.refresh();
    });
  }

  return (
    <Callout tone="info">
      <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <p className="font-medium text-foreground">
          {matchesCount} unmatched {matchesCount === 1 ? "line fits" : "lines fit"} your bank rules
        </p>
        <Button permission="edit" size="sm" loading={pending} onClick={handleBatchApply}>
          <Wand2 className="size-3.5" />
          Apply rules ({matchesCount})
        </Button>
      </div>
    </Callout>
  );
}
