"use client";

import { useState } from "react";
import { ConfirmDialog } from "@/components/ui/confirm-dialog";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { ASK_ABOVE_MINOR, CLOSE_CHOICES } from "@/modules/settlement/closed-words";

/** What becomes of the rest of an invoice that is paid a little less. */
export function ClosedRestChoice({ side, rest, value, onChange }: { side: "customer" | "supplier"; /** "INV-0012: AED 15.00 left" */ rest: string; value: string; onChange: (value: string) => void }) {
  return (
    <div className="space-y-1.5">
      <p className="text-[13px] font-medium text-foreground" role="status">{rest}</p>
      <SegmentedControl options={[...CLOSE_CHOICES[side]]} value={value} onValueChange={onChange} ariaLabel={rest} size="md" />
    </div>
  );
}

/** Asks once more before more than a few dirhams are given up. */
export function useAskToClose() {
  const [question, setQuestion] = useState<{ amount: string; number: string; answer: (close: boolean) => void } | null>(null);
  const ask = (rest: { as: string; amount: string; number: string; baseMinor: number | null }) =>
    rest.as !== "write_off" || (rest.baseMinor !== null && rest.baseMinor <= ASK_ABOVE_MINOR)
      ? Promise.resolve(true)
      : new Promise<boolean>((resolve) => setQuestion({ ...rest, answer: (close) => { setQuestion(null); resolve(close); } }));
  const dialog = question && (
    <ConfirmDialog
      open
      tone="warning"
      title={`Give up ${question.amount}?`}
      description={`${question.number} then counts as paid.`}
      confirmLabel={`Give up ${question.amount}`}
      cancelLabel="Keep it"
      onOpenChange={(open) => { if (!open) question.answer(false); }}
      onConfirm={() => question.answer(true)}
    />
  );
  return { ask, dialog };
}
