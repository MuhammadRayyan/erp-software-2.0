"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Undo2, Wallet } from "lucide-react";
import { AskApprover } from "@/components/documents/ask-approver";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { useConfirmDialog } from "@/components/ui/confirm-dialog";
import { DialogContent, DialogRoot, DialogTitle } from "@/components/ui/dialog";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { formatMoney } from "@/core/format";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { toast } from "@/lib/toast";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { recordAdvanceRepaymentAction, voidAdvanceRepaymentAction } from "../actions/payroll-actions";
import { closedDateText, openDate } from "../payroll-periods";
import { amountOf, amountText, readAmount } from "./money-text";

/** The employee hands the money back instead of having it deducted. */
export function RecordRepaymentButton({ businessId, advanceId, balanceMinor, minorUnit, currency, today, bankAccounts, startAccount, lockDate, approvalLimit }: {
  businessId: string;
  advanceId: string;
  balanceMinor: number;
  minorUnit: number;
  currency: string;
  today: string;
  bankAccounts: { value: string; label: string }[];
  /** The account the advance came from. */
  startAccount: string;
  /** The books are closed up to this day. */
  lockDate: string | null;
  /** From this amount on someone else has to record it; null: never. */
  approvalLimit: number | null;
}) {
  const router = useRouter();
  const [open, setOpen] = useState(false);
  const [date, setDate] = useState(openDate(today, today, lockDate));
  const [amount, setAmount] = useState(amountText(balanceMinor, minorUnit));
  const [bankAccountId, setBankAccountId] = useState(startAccount);
  const [reference, setReference] = useState("");
  const [error, setError] = useState("");
  const [saving, setSaving] = useState(false);

  async function save() {
    setError("");
    let amountMinor: number;
    try {
      amountMinor = readAmount(amount, minorUnit, "Amount");
    } catch (problem) {
      return setError(actionErrorMessage(problem, "Check the amount."));
    }
    setSaving(true);
    const result = await saveAnswer(recordAdvanceRepaymentAction(businessId, advanceId, { date, amountMinor, bankAccountId, reference }));
    setSaving(false);
    if (result.error) return setError(result.error);
    toast.success("Repayment recorded");
    setOpen(false);
    router.refresh();
  }

  return (
    <>
      <Button permission="post" variant="secondary" onClick={() => { setAmount(amountText(balanceMinor, minorUnit)); setError(""); setOpen(true); }}><Wallet className="size-4" /> Record repayment</Button>
      <DialogRoot open={open} onOpenChange={setOpen}>
        <DialogContent className="max-w-md" aria-describedby={undefined}>
          <DialogTitle>Record repayment</DialogTitle>
          <div className="mt-5 space-y-4">
            <FormField label="Date" htmlFor="repayment-date" required error={closedDateText(date, lockDate)}><Input id="repayment-date" type="date" value={date} onChange={(event) => setDate(event.target.value)} /></FormField>
            <FormField label={`Amount (${currency})`} htmlFor="repayment-amount" required error={amountOf(amount, minorUnit) > balanceMinor ? `${formatMoney(balanceMinor, currency, minorUnit)} is left on this advance.` : undefined}><Input id="repayment-amount" inputMode="decimal" className="money" value={amount} onChange={(event) => setAmount(event.target.value)} /></FormField>
            <FormField label="Paid into" htmlFor="repayment-account" required><Select id="repayment-account" value={bankAccountId} onValueChange={setBankAccountId} options={bankAccounts} placeholder="Choose an account" /></FormField>
            <FormField label="Reference" htmlFor="repayment-reference"><Input id="repayment-reference" value={reference} onChange={(event) => setReference(event.target.value)} /></FormField>
            <FormError message={error} />
          </div>
          <div className="mt-5 flex justify-end gap-2">
            <Button press variant="ghost" onClick={() => setOpen(false)}>Cancel</Button>
            {reachesApprovalLimit(approvalLimit, amountOf(amount, minorUnit)) ? <AskApprover /> : <Button press loading={saving} onClick={() => void save()}>Record repayment</Button>}
          </div>
        </DialogContent>
      </DialogRoot>
    </>
  );
}

export function VoidRepaymentButton({ businessId, repaymentId, held }: {
  businessId: string;
  repaymentId: string;
  /** Why it can't be voided now. */
  held?: string;
}) {
  const router = useRouter();
  const { ask, dialog } = useConfirmDialog();
  return (
    <>
      <Button permission="delete" type="button" variant="ghost" size="sm" className="h-7 text-xs" onClick={() => ask(held ? { title: "This repayment can't be cancelled now", description: held, tone: "warning" } : {
        title: "Cancel this repayment?",
        description: "The amount is owed again.",
        confirmLabel: "Cancel repayment",
        tone: "danger",
        record: repaymentId,
        onConfirm: async () => {
          const result = await saveAnswer(voidAdvanceRepaymentAction(businessId, repaymentId));
          if (result.error) throw new Error(result.error);
          toast.success("Repayment cancelled");
          router.refresh();
        },
      })}><Undo2 className="size-3.5" /> Cancel</Button>
      {dialog}
    </>
  );
}
