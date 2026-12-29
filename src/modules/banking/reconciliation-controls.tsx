"use client";

import { useState, useTransition } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { CheckCircle2, RotateCcw } from "lucide-react";
import { useRouter } from "next/navigation";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { completeReconciliationAction, deleteOpenReconciliationAction, startReconciliationAction } from "./actions";
import { reconciliationInputSchema, type ReconciliationInput } from "./reconciliation-input";
import { FormError } from "@/components/form-error";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";
import { toast } from "@/lib/toast";

/** The bank's balance is typed from the statement: one filled in from the books would always agree with them. */
export function ReconciliationStartForm({ businessId, accountId, statementDate }: { businessId: string; accountId: string; statementDate: string }) {
  const [serverError, setServerError] = useState(""); const form = useSaveForm<ReconciliationInput>({ resolver: zodResolver(reconciliationInputSchema), defaultValues: { statementDate, statementEndingBalance: "" } });
  const { register, handleSubmit, setError, formState: { errors, isSubmitting } } = form;
  async function start(values: ReconciliationInput) { setServerError(""); const result = await saveAnswer(startReconciliationAction(businessId, accountId, values)); if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors); if (result.error) setServerError(result.error); }
  return <form onSubmit={handleSubmit(start, focusFirstInvalidField)} className="max-w-2xl rounded-lg border border-border bg-surface-raised p-5" noValidate><h2 className="text-base font-semibold">Start reconciliation</h2><UnfinishedBanner unfinished={form.unfinished} />{serverError && <FormError message={serverError} />}<div className="mt-5 grid gap-5 sm:grid-cols-2"><div className="space-y-1.5"><Label htmlFor="statementDate" required>Statement date</Label><Input id="statementDate" type="date" {...register("statementDate")} /><FieldError name="statementDate" message={errors.statementDate?.message} /></div><div className="space-y-1.5"><Label htmlFor="statementEndingBalance" required>Balance on the bank statement</Label><Input id="statementEndingBalance" type="number" inputMode="text" {...register("statementEndingBalance")} /><FieldError name="statementEndingBalance" message={errors.statementEndingBalance?.message} /></div></div><div className="mt-5 flex justify-end"><Button permission="create" type="submit" loading={isSubmitting}>Continue</Button></div></form>;
}

/** Deletes the open reconciliation, which holds only a date and a balance: the form asks for both again. */
export function StartAgainButton({ businessId, accountId }: { businessId: string; accountId: string }) {
  const [pending, startTransition] = useTransition(); const router = useRouter();
  function again() {
    startTransition(async () => {
      const result = await saveAnswer(deleteOpenReconciliationAction(businessId, accountId));
      if (result.error) return void toast.error(result.error);
      router.replace(`/b/${businessId}/banking/accounts/${accountId}/reconcile`);
    });
  }
  return <Button permission="create" variant="secondary" loading={pending} onClick={again}><RotateCcw className="size-4" /> Start again</Button>;
}

export function CompleteReconciliationButton({ businessId, accountId, reconciliationId, notYet, disabled }: { businessId: string; accountId: string; reconciliationId: string; /** Entries from before the first statement the bank had not paid by then. */ notYet: string[]; disabled: boolean }) {
  const [error, setError] = useState(""); const [pending, startTransition] = useTransition(); const router = useRouter();
  function complete() { setError(""); startTransition(async () => { const result = await saveAnswer(completeReconciliationAction(businessId, accountId, reconciliationId, notYet)); if (result.error) setError(result.error); else router.push(`/b/${businessId}/banking/accounts/${accountId}?section=reconciliation&notice=Reconciliation completed`); }); }
  return <div className="sm:text-right"><Button permission="post" loading={pending} disabled={disabled} onClick={complete}><CheckCircle2 className="size-4" /> Complete reconciliation</Button>{disabled && <p className="mt-1.5 text-xs text-muted-foreground">The difference must be zero to complete.</p>}{error && <p className="mt-1.5 text-xs text-danger">{error}</p>}</div>;
}
