"use client";

import { LinkedText } from "@/components/linked-text";
import { REFUND_OR_CANCEL, KEEP_IT, VOID } from "@/lib/undo-words";
import { useEffect, useState } from "react";
import { useRouter } from "next/navigation";
import { LoaderCircle } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
import { previewPart } from "@/components/documents/refund-or-cancel-preview";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { ChoiceCard, ChoiceCardGroup } from "@/components/ui/choice-card";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Select } from "@/components/ui/select";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { formatMoney } from "@/core/format";
import { actionErrorMessage } from "@/lib/action-result";
import type { DocumentLink } from "@/lib/document-links";
import { toast } from "@/lib/toast";
import { hasSeveralRates } from "@/modules/accounting/calculations/note-part";
import { SUPPLIER_NOTE_NUMBER } from "@/modules/debit-notes/debit-note-input";
import { getRefundOrCancelPlanAction, refundOrCancelInvoiceAction } from "@/modules/documents/refund-or-cancel-actions";
import type { InvoiceSide } from "@/modules/documents/engine/cancel-or-correct";
import type { MoneyChoice, RefundAnswer, RefundOrCancelPlan } from "@/modules/documents/engine/refund-or-cancel";
import { PayBackFields, type PayBack } from "@/modules/settlement/pay-back-fields";
import { useCanRefund } from "@/modules/settlement/unused-money";

const SIDE = {
  sales: {
    party: "customer", note: "credit note", newNote: (id: string) => `/sales/credit-notes/new?invoiceId=${id}`, voids: `${VOID} invoice`,
    answers: { cancelled: "The job is cancelled", goods: "Goods came back", price: "The price is lower", wrong: "The invoice was wrong" },
    reasons: { cancelled: "Job cancelled", goods: "Goods returned", price: "Price lowered", wrong: "Invoice corrected" },
    paid: (party: string) => `${party} has paid.`, refund: "Refund it now", refunds: "refund",
  },
  purchases: {
    party: "supplier", note: "debit note", newNote: (id: string) => `/purchases/debit-notes/new?invoiceId=${id}`, voids: `${VOID} purchase invoice`,
    answers: { cancelled: "The order is cancelled", goods: "Goods went back", price: "The price is lower", wrong: "The invoice was wrong" },
    reasons: { cancelled: "Order cancelled", goods: "Goods returned", price: "Price lowered", wrong: "Invoice corrected" },
    paid: (party: string) => `You have paid ${party}.`, refund: "They paid it back", refunds: "receive",
  },
} as const;
const ANSWERS = ["cancelled", "goods", "price", "wrong"] as const satisfies readonly RefundAnswer[];

/**
 * The one way to give money back on a posted sales or purchase invoice, to
 * credit a part of it, to cancel it or to correct it: what happened, and what
 * becomes of the money. What it offers is worked out on the server when it
 * opens (`getRefundOrCancelPlan`). Mount it when it opens.
 */
export function RefundOrCancelDialog({ businessId, side, invoiceId, invoiceNumber, start = "cancelled", onClose }: { businessId: string; side: InvoiceSide; invoiceId: string; invoiceNumber: string; /** What is chosen when it opens. */ start?: RefundAnswer; onClose: () => void }) {
  const router = useRouter();
  const text = SIDE[side];
  const mayRefund = useCanRefund(side);
  const [plan, setPlan] = useState<RefundOrCancelPlan | null>(null);
  const [chosen, setChosen] = useState<RefundAnswer>(start);
  const [customerHasIt, setCustomerHasIt] = useState(true);
  const [quantities, setQuantities] = useState<string[]>([]);
  const [amounts, setAmounts] = useState<string[]>([]);
  /** Null until it is typed: then it follows what happened. */
  const [typedReason, setTypedReason] = useState<string | null>(null);
  const [reference, setReference] = useState("");
  const [moneyTo, setMoneyTo] = useState<MoneyChoice["to"] | null>(null);
  const [documentId, setDocumentId] = useState("");
  const [payBack, setPayBack] = useState<PayBack>({ date: "", bankAccountId: "" });
  /** Null until it is changed: then it follows what happened. */
  const [typedDay, setTypedDay] = useState<string | null>(null);
  const [pending, setPending] = useState(false);
  const [refusal, setRefusal] = useState<{ message: string; links?: readonly DocumentLink[] } | null>(null);

  useEffect(() => {
    let current = true;
    getRefundOrCancelPlanAction(businessId, side, invoiceId)
      .catch((cause) => ({ plan: undefined, error: actionErrorMessage(cause, "This could not be checked. Try again.") }))
      .then((result) => {
        if (!current) return;
        setRefusal(result.error ? { message: result.error } : null);
        if (!result.plan) return;
        setCustomerHasIt(result.plan.question?.yes ?? true);
        setDocumentId(result.plan.money.documents[0]?.id ?? "");
        setPayBack({ date: result.plan.money.date, bankAccountId: result.plan.money.startAccountId });
        setPlan(result.plan);
      });
    return () => { current = false; };
  }, [businessId, side, invoiceId]);

  // Notes cancelled it already: only its corrected copy is left to make.
  const answers = !plan ? [] : plan.part ? ANSWERS : plan.outcomes.some((outcome) => outcome.choice === "copy") ? (["wrong"] as const) : (["cancelled"] as const);
  const answer = answers.find((entry) => entry === chosen) ?? answers[0];
  const isPart = answer === "goods" || answer === "price";
  const outcomes = answer && !isPart ? plan?.outcomes.filter((outcome) => outcome.choice === (answer === "wrong" ? "copy" : "cancel")) ?? [] : [];
  const asks = Boolean(plan?.question && outcomes.length > 1);
  // Something stands in the way of cancelling it at all: then there is no copy either.
  const outcome = asks ? outcomes.find((entry) => entry.way === (customerHasIt ? "note" : "void")) : outcomes[0] ?? (isPart ? undefined : plan?.outcomes[0]);
  const partBlocked = isPart ? plan?.part?.blocked : null;
  const preview = plan && isPart && !partBlocked ? previewPart(plan, answer, quantities, amounts) : null;
  const ready = preview ? preview.noteMinor > 0 && !preview.error : Boolean(outcome && !outcome.blocked);
  const freedMinor = !ready || answer === "wrong" ? 0 : preview?.freedMinor ?? outcome?.freedMinor ?? 0;
  const reason = typedReason ?? (answer ? text.reasons[answer] : "");
  const days = isPart ? plan?.partDay : outcome?.day;
  const day = days && (typedDay ?? days.day);
  const issues = isPart || outcome?.way === "note";

  const money = (minor: number) => formatMoney(minor, plan!.money.currencyCode, plan!.money.minorUnit);
  const target = plan?.money.documents.find((row) => row.id === documentId);
  const offersRefund = mayRefund && Boolean(plan?.money.bankAccounts.length);
  // A supplier's money mostly comes later; a customer is waiting for his.
  const to = moneyTo ?? (side === "sales" && offersRefund ? "refund" : "keep");
  const choice: MoneyChoice = freedMinor <= 0 || to === "keep" ? { to: "keep" } : to === "use" ? { to, documentId } : { to, ...payBack };

  const label = () => {
    if (answer === "wrong") return "Make corrected copy";
    const first = issues ? `Issue ${text.note}` : text.voids;
    return choice.to === "refund" ? `${first} and ${text.refunds} ${money(freedMinor)}` : choice.to === "use" ? `${first} and use it` : first;
  };

  async function submit(event: React.FormEvent) {
    event.preventDefault();
    if (!ready || !answer) return;
    if (!reason.trim() && (preview || outcome?.reasonRequired)) return setRefusal({ message: "Enter a reason." });
    setPending(true);
    setRefusal(null);
    try {
      const result = await refundOrCancelInvoiceAction(businessId, side, invoiceId, {
        answer, way: outcome?.way ?? "note", quantities, amounts, startKey: plan?.part?.startKey ?? "", reason, reference,
        noteMinor: preview?.noteMinor ?? 0, freedMinor, money: choice, day,
      });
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

  const rows = plan?.part?.start.lines ?? [];
  const byPieces = answer === "goods" && Boolean(plan?.part?.start.inPieces);
  const byLine = byPieces || hasSeveralRates(rows);
  const cells = byPieces ? quantities : amounts;
  const typeCell = (index: number, value: string) => {
    const next = Array.from({ length: Math.max(cells.length, index + 1) }, (_, at) => (at === index ? value : cells[at] ?? ""));
    if (byPieces) setQuantities(next);
    else setAmounts(next);
  };
  const cellLabel = byPieces ? (side === "sales" ? "Came back" : "Went back") : "Lower by, incl. VAT";

  return (
    <DialogRoot open onOpenChange={(open) => !open && !pending && onClose()}>
      <DialogContent className="max-h-[90vh] max-w-xl overflow-y-auto" aria-describedby={undefined}>
        <DialogTitle className="pr-8">{answers.length === 1 && answer === "wrong" ? "Make a corrected copy of" : REFUND_OR_CANCEL} {invoiceNumber}</DialogTitle>
        <form onSubmit={submit} className="mt-4 space-y-4" noValidate>
          {refusal && <FormError message={refusal.message} links={refusal.links} />}
          {!plan && !refusal && <LoaderCircle className="mx-auto my-6 size-5 animate-spin text-muted-foreground" aria-label="Loading" />}
          {answers.length > 1 && (
            <div className="space-y-1.5">
              <p className="text-sm font-medium">What happened?</p>
              <ChoiceCardGroup ariaLabel="What happened?" className="grid-cols-2 sm:grid-cols-2">
                {answers.map((entry) => <ChoiceCard key={entry} selected={answer === entry} onSelect={() => { setChosen(entry); setTypedDay(null); setRefusal(null); }} title={text.answers[entry]} />)}
              </ChoiceCardGroup>
            </div>
          )}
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
          {partBlocked && <Callout tone="warning"><LinkedText text={partBlocked.message} links={partBlocked.links} /></Callout>}

          {isPart && !partBlocked && byLine && (
            <div className="overflow-x-auto rounded-lg border border-border">
              <table className="data-table">
                <thead><tr><th>Line</th><th className="col-numeric">{byPieces ? "Quantity" : "Amount"}</th><th className="col-numeric w-36">{cellLabel}</th></tr></thead>
                <tbody>
                  {rows.map((line, index) => (
                    <tr key={index}>
                      <td>{line.description}</td>
                      <td className="col-numeric tabular">{byPieces ? Number(line.quantity) : line.unitPrice && Number(line.quantity) === 1 ? line.unitPrice : `${Number(line.quantity)} × ${line.unitPrice}`}</td>
                      <td><Input type="number" className="money h-8 text-right" aria-label={`${cellLabel}: ${line.description}`} value={cells[index] ?? ""} onChange={(event) => typeCell(index, event.target.value)} /></td>
                    </tr>
                  ))}
                </tbody>
              </table>
            </div>
          )}
          {isPart && !partBlocked && !byLine && (
            <FormField label={`${answer === "goods" ? "Worth" : "Lower by"}, incl. VAT (${plan!.money.currencyCode})`} htmlFor="lower-by" required className={FIELD_WIDTH.sm}>
              <Input id="lower-by" type="number" className="money text-right" value={amounts[0] ?? ""} onChange={(event) => typeCell(0, event.target.value)} />
            </FormField>
          )}
          {preview?.error && <p role="status" className="text-sm text-danger">{preview.error}</p>}
          {byPieces && ready && <p role="status" className="text-right text-sm">{text.note.charAt(0).toUpperCase() + text.note.slice(1)} <span className="money font-semibold">{money(preview!.noteMinor)}</span></p>}

          {(isPart ? !partBlocked : outcome && !outcome.blocked) && (
            <div className={days ? "grid gap-4 sm:grid-cols-2" : ""}>
              {days && (
                <FormField label="Day" htmlFor="cancel-day" required>
                  <Input id="cancel-day" type="date" min={days.earliest} max={days.latest} value={day} onChange={(event) => setTypedDay(event.target.value)} />
                </FormField>
              )}
              <FormField label="Reason" htmlFor="cancel-reason" required={isPart || outcome?.reasonRequired}>
                <Input id="cancel-reason" maxLength={300} value={reason} onChange={(event) => setTypedReason(event.target.value)} />
              </FormField>
              {issues && side === "purchases" && (
                <FormField label={SUPPLIER_NOTE_NUMBER} htmlFor="their-note">
                  <Input id="their-note" maxLength={100} value={reference} onChange={(event) => setReference(event.target.value)} />
                </FormField>
              )}
            </div>
          )}

          {freedMinor > 0 && (
            <div className="space-y-3">
              <p className="text-sm font-medium">{text.paid(plan!.money.partyName)} What about the <span className="money">{money(freedMinor)}</span>?</p>
              <SegmentedControl ariaLabel="What about the money?" size="md" value={to} onValueChange={setMoneyTo} options={[
                { value: "keep", label: "Leave it unused" },
                ...(target ? [{ value: "use" as const, label: "Use it on an invoice" }] : []),
                ...(offersRefund ? [{ value: "refund" as const, label: text.refund }] : []),
              ]} />
              {to === "use" && target && (
                <FormField label={side === "sales" ? "Invoice" : "Purchase invoice"} htmlFor="use-on" required>
                  <Select searchable id="use-on" ariaLabel="Invoice" value={documentId} onValueChange={setDocumentId} options={plan!.money.documents.map((row) => ({ value: row.id, label: `${row.number} · ${money(row.openMinor)} open` }))} />
                </FormField>
              )}
              {to === "refund" && <div className="grid gap-4 sm:grid-cols-2"><PayBackFields side={side === "sales" ? "customer" : "supplier"} id="pay-back" accounts={plan!.money.bankAccounts} value={payBack} onChange={setPayBack} /></div>}
            </div>
          )}

          <div className="flex flex-wrap items-center justify-end gap-2">
            {isPart && <DetourLink back="cancel" href={`/b/${businessId}${text.newNote(invoiceId)}`} className="mr-auto text-[13px] font-medium text-primary hover:underline">Open full form</DetourLink>}
            <Button type="button" press variant="secondary" disabled={pending} onClick={onClose}>{ready && answer === "cancelled" ? KEEP_IT : "Close"}</Button>
            {(ready || isPart) && !partBlocked && answer && (
              <Button type="submit" variant={answer === "cancelled" && outcome?.way === "void" ? "danger" : "primary"} disabled={!ready} loading={pending}>{label()}</Button>
            )}
          </div>
        </form>
      </DialogContent>
    </DialogRoot>
  );
}
