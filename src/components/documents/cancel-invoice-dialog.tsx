"use client";

import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { FormError } from "@/components/form-error";
import { LinkedText } from "@/components/linked-text";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { actionErrorMessage } from "@/lib/action-result";
import type { DocumentLink } from "@/lib/document-links";
import { toast } from "@/lib/toast";
import { CORRECTED_COPY, KEEP_IT, VOID } from "@/lib/undo-words";
import { SUPPLIER_NOTE_NUMBER } from "@/modules/debit-notes/debit-note-input";
import { cancelInvoiceAction, getCancelPlanAction } from "@/modules/documents/cancel-invoice-actions";
import type { CancelPlan, InvoiceSide } from "@/modules/documents/engine/cancel-or-correct";

/**
 * "Cancel" on a posted sales or purchase invoice. The server says which way it
 * goes (taken out, or a note for all of it) and what happens; a tick makes the
 * corrected copy. A part of it is the ordinary credit (debit) note, and money
 * that is unused afterwards is used or refunded where it stands. Mount it when
 * it opens.
 */
export function CancelInvoiceDialog({ businessId, side, invoiceId, invoiceNumber, copy: startsWithCopy = false, onClose }: {
  businessId: string;
  side: InvoiceSide;
  invoiceId: string;
  invoiceNumber: string;
  /** Opens with the tick for the corrected copy. */
  copy?: boolean;
  onClose: () => void;
}) {
  const router = useRouter();
  const [plan, setPlan] = useState<CancelPlan | null>(null);
  const [copy, setCopy] = useState(startsWithCopy);
  const [customerHasIt, setCustomerHasIt] = useState(true);
  const [reason, setReason] = useState("");
  const [reference, setReference] = useState("");
  /** Null until it is changed: then it follows the way. */
  const [typedDay, setTypedDay] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; links?: readonly DocumentLink[] } | null>(null);

  useEffect(() => {
    let current = true;
    getCancelPlanAction(businessId, side, invoiceId)
      .catch((cause) => ({ plan: undefined, error: actionErrorMessage(cause, "This could not be checked. Try again.") }))
      .then((result) => {
        if (!current) return;
        setRefusal(result.error ? { message: result.error } : null);
        if (!result.plan) return;
        setCustomerHasIt(result.plan.question?.yes ?? true);
        setPlan(result.plan);
      });
    return () => { current = false; };
  }, [businessId, side, invoiceId]);

  // Its notes cancelled it already: only the copy is left to make.
  const onlyCopy = Boolean(plan?.outcomes.length && plan.outcomes.every((outcome) => outcome.choice === "copy"));
  const wantsCopy = copy || onlyCopy;
  const ways = plan?.outcomes.filter((outcome) => outcome.choice === (wantsCopy ? "copy" : "cancel")) ?? [];
  const asks = Boolean(plan?.question && ways.length > 1);
  const outcome = asks ? ways.find((entry) => entry.way === (customerHasIt ? "note" : "void")) : ways[0] ?? plan?.outcomes[0];
  const ready = Boolean(outcome && !outcome.blocked);
  const day = outcome?.day && (typedDay ?? outcome.day.day);
  const canCopy = !onlyCopy && plan?.outcomes.some((entry) => entry.choice === "copy");

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || !outcome) return;
    if (!reason.trim() && outcome.reasonRequired) return setRefusal({ message: "Enter a reason." });
    setPending(true);
    setRefusal(null);
    try {
      const result = await cancelInvoiceAction(businessId, side, invoiceId, { choice: outcome.choice, way: outcome.way, reason, reference, day });
      if (result.error) return setRefusal({ message: result.error, links: result.links });
      toast.success(result.done || "Done");
      broadcastLiveRefresh();
      onClose();
      if (result.href) router.push(result.href);
      else router.refresh();
    } catch (cause) {
      setRefusal({ message: actionErrorMessage(cause, "This could not be saved.") });
    } finally {
      setPending(false);
    }
  }

  return (
    <DialogRoot open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-lg overflow-y-auto" aria-describedby={undefined}>
        <DialogTitle className="pr-8">{onlyCopy ? "Make a corrected copy of" : VOID} {invoiceNumber}</DialogTitle>
        <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
          {refusal && <FormError message={refusal.message} links={refusal.links} />}
          {!plan && !refusal && <LoaderCircle className="mx-auto my-6 size-5 animate-spin text-muted-foreground" aria-label="Loading" />}
          {asks && (
            <div className="flex flex-wrap items-center justify-between gap-2">
              <span className="text-sm font-medium">Does the customer have this invoice?</span>
              <SegmentedControl ariaLabel="Does the customer have this invoice?" size="md" value={customerHasIt ? "yes" : "no"} onValueChange={(value) => { setCustomerHasIt(value === "yes"); setTypedDay(null); }} options={[{ value: "yes", label: "Yes" }, { value: "no", label: "No" }]} />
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
          {ready && outcome && (
            <div className={outcome.day ? "grid gap-4 sm:grid-cols-2" : ""}>
              {outcome.day && (
                <FormField label="Day" htmlFor="cancel-day" required>
                  <Input id="cancel-day" type="date" min={outcome.day.earliest} max={outcome.day.latest} value={day} onChange={(event) => setTypedDay(event.target.value)} />
                </FormField>
              )}
              <FormField label="Reason" htmlFor="cancel-reason" required={outcome.reasonRequired}>
                <Input id="cancel-reason" maxLength={300} value={reason} onChange={(event) => setReason(event.target.value)} />
              </FormField>
              {outcome.way === "note" && side === "purchases" && (
                <FormField label={SUPPLIER_NOTE_NUMBER} htmlFor="their-note">
                  <Input id="their-note" maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} />
                </FormField>
              )}
            </div>
          )}
          {canCopy && <CheckboxField label={CORRECTED_COPY} checked={copy} onCheckedChange={(value) => { setCopy(value === true); setTypedDay(null); setRefusal(null); }} />}
          <div className="flex flex-wrap items-center justify-end gap-2">
            <Button type="button" press variant="secondary" disabled={pending} onClick={onClose}>{ready && !onlyCopy ? KEEP_IT : "Close"}</Button>
            {ready && <Button type="submit" variant={wantsCopy ? "primary" : "danger"} loading={pending}>{wantsCopy ? CORRECTED_COPY : outcome?.way === "note" ? `${VOID} with ${side === "sales" ? "credit" : "debit"} note` : `${VOID} invoice`}</Button>}
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
