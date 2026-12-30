"use client";

import { LinkedText } from "@/components/linked-text";
import { CANCEL_OR_CORRECT, KEEP_IT, VOID } from "@/lib/undo-words";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { actionErrorMessage } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { cancelOrCorrectInvoiceAction, getCancelPlanAction } from "@/modules/documents/cancel-or-correct-actions";
import type { CancelChoice, CancelPlan, InvoiceSide } from "@/modules/documents/engine/cancel-or-correct";

const CONFIRM = {
  sales: { void: `${VOID} invoice`, note: "Issue credit note" },
  purchases: { void: `${VOID} purchase invoice`, note: "Issue debit note" },
} as const;

/**
 * The one way to cancel or correct a posted sales or purchase invoice. What it
 * offers, and every sentence about what will happen, is worked out on the
 * server when it opens (`getCancelPlan`). Mount it when it opens.
 */
export function CancelOrCorrectDialog({ businessId, side, invoiceId, invoiceNumber, start = "cancel", onClose }: { businessId: string; side: InvoiceSide; invoiceId: string; invoiceNumber: string; /** What is chosen when it opens. */ start?: CancelChoice; onClose: () => void }) {
  const router = useRouter();
  const [plan, setPlan] = useState<CancelPlan | null>(null);
  const [choice, setChoice] = useState<CancelChoice>(start);
  const [customerHasIt, setCustomerHasIt] = useState(true);
  const [reason, setReason] = useState("");
  const [reasonError, setReasonError] = useState("");
  const [pending, setPending] = useState(false);
  const [error, setError] = useState("");

  useEffect(() => {
    let current = true;
    getCancelPlanAction(businessId, side, invoiceId)
      .catch((cause) => ({ plan: undefined, error: actionErrorMessage(cause, "This could not be checked. Try again.") }))
      .then((result) => {
        if (!current) return;
        setError(result.error ?? "");
        if (!result.plan) return;
        setCustomerHasIt(result.plan.question?.yes ?? true);
        setPlan(result.plan);
      });
    return () => { current = false; };
  }, [businessId, side, invoiceId]);

  const choices = new Set(plan?.outcomes.map((outcome) => outcome.choice));
  const chosen = choices.has(choice) ? choice : plan?.outcomes[0]?.choice;
  const outcomes = plan?.outcomes.filter((outcome) => outcome.choice === chosen) ?? [];
  const outcome = plan?.question ? outcomes.find((entry) => entry.way === (customerHasIt ? "note" : "void")) : outcomes[0];

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!outcome || outcome.blocked) return;
    if (outcome.reasonRequired && !reason.trim()) return setReasonError("Enter a reason.");
    setPending(true);
    setError("");
    try {
      const result = await cancelOrCorrectInvoiceAction(businessId, side, invoiceId, { choice: outcome.choice, way: outcome.way, reason });
      if (result.error) return setError(result.error);
      toast.success(result.done ?? "Done");
      broadcastLiveRefresh();
      onClose();
      if (result.href) router.push(result.href);
      else router.refresh();
    } catch (cause) {
      setError(actionErrorMessage(cause, "The invoice could not be cancelled."));
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogRoot open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto" aria-describedby={undefined}>
        <DialogTitle className="pr-8">{choices.size === 1 && chosen === "copy" ? "Make a corrected copy of" : CANCEL_OR_CORRECT} {invoiceNumber}</DialogTitle>
        <form onSubmit={submit} className="mt-4 space-y-4">
          {error && <FormError message={error} />}
          {!plan && !error && <LoaderCircle className="mx-auto my-6 size-5 animate-spin text-muted-foreground" aria-label="Loading" />}
          {choices.size > 1 && (
            <ChoiceCardGroup ariaLabel="What to do" className="sm:grid-cols-2">
              <ChoiceCard selected={chosen === "cancel"} onSelect={() => setChoice("cancel")} title="Cancel it" />
              <ChoiceCard selected={chosen === "copy"} onSelect={() => setChoice("copy")} title="Cancel it and make a corrected copy" />
            </ChoiceCardGroup>
          )}
          {plan?.question && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">Does the customer have this invoice?</span>
              <SegmentedControl ariaLabel="Does the customer have this invoice?" size="md" value={customerHasIt ? "yes" : "no"} onValueChange={(value) => setCustomerHasIt(value === "yes")} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} />
            </div>
          )}
          {outcome && (
            <Callout tone={outcome.blocked ? "warning" : "info"}>
              <div className="space-y-1.5" aria-live="polite">
                {outcome.lines.map((line) => <p key={line}><LinkedText text={line} links={outcome.links} /></p>)}
                {outcome.blocked && <p><LinkedText text={outcome.blocked} links={outcome.links} /></p>}
              </div>
            </Callout>
          )}
          {outcome && !outcome.blocked && (
            <FormField label="Reason" htmlFor="cancel-reason" required={outcome.reasonRequired} error={reasonError}>
              <Input id="cancel-reason" maxLength={300} value={reason} onChange={(event) => { setReason(event.target.value); setReasonError(""); }} />
            </FormField>
          )}
          <div className="flex justify-end gap-2">
            <Button type="button" press variant="secondary" disabled={pending} onClick={onClose}>{outcome && !outcome.blocked && chosen === "cancel" ? KEEP_IT : "Close"}</Button>
            {outcome && !outcome.blocked && (
              <Button type="submit" variant={outcome.choice !== "copy" && outcome.way === "void" ? "danger" : "primary"} loading={pending}>{outcome.choice === "copy" ? "Make corrected copy" : CONFIRM[side][outcome.way === "void" ? "void" : "note"]}</Button>
            )}
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
