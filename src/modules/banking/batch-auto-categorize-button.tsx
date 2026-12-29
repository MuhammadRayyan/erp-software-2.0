"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { Sparkles, Wand2 } from "lucide-react";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { batchApplyBankRulesAction } from "./actions";
import { saveAnswer } from "@/lib/action-result";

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
  const [error, setError] = useState("");
  const router = useRouter();

  if (matchesCount === 0) return null;

  function handleBatchApply() {
    setError("");
    startTransition(async () => {
      const res = await saveAnswer(batchApplyBankRulesAction(businessId, accountId));
      if (res.error) {
        setError(res.error);
      } else {
        router.refresh();
      }
    });
  }

  return (
    <Callout tone="info" icon={Sparkles}>
      <div className="flex flex-col items-start justify-between gap-3 sm:flex-row sm:items-center">
        <p className="font-medium text-foreground">
          {matchesCount} unmatched statement {matchesCount === 1 ? "line matches" : "lines match"} your bank rules
        </p>
        <div className="flex items-center gap-2">
          {error && <span className="text-xs text-danger">{error}</span>}
          <Button permission="edit" size="sm" loading={pending} onClick={handleBatchApply}>
            <Wand2 className="size-3.5" />
            Apply rules ({matchesCount})
          </Button>
        </div>
      </div>
    </Callout>
  );
}
