"use client";

import { NoneYet } from "@/components/none-yet";
import { useMemo, useState } from "react";
import { Controller, useWatch } from "react-hook-form";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";
import { AskApprover } from "@/components/documents/ask-approver";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { MonthInput } from "@/components/ui/month-input";
import { FormRevealField } from "@/components/ui/reveal-field";
import { FormSelect } from "@/components/ui/select";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/core/format";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useSaveForm } from "@/hooks/use-save-form";
import { useOpenSaved } from "@/hooks/use-way-back";
import { documentNotice } from "@/lib/saved-notice";
import { actionErrorMessage, saveAnswer } from "@/lib/action-result";
import { applyServerFieldErrors, fieldErrorProps, focusFirstInvalidField } from "@/lib/form-errors";
import { saveAdvanceAction } from "../actions/payroll-actions";
import { deductionPlan, latestPeriod } from "../advance-plan";
import type { PayMethod } from "../payroll-input";
import { closedDateText } from "../payroll-periods";
import { CashShort } from "@/modules/banking/cash-short";
import { amountOf, readAmount } from "./money-text";

export type AdvanceFormValues = {
  /** Of an advance being edited (`recordVersion`). */
  version?: string;
  employeeId: string; date: string; amount: string; bankAccountId: string; monthly: string;
  /** Empty: the usual month. */
  deductFrom: string;
  reference: string; notes: string;
};
/** The "account" of an advance given before the books started here. */
const OPENING = "opening";

export function AdvanceForm({ businessId, advanceId, status = "draft", initial, deductFrom, recoveredMinor, nextSalary, employees: people, bankAccounts, cash, usualAccounts, lockDate, closed, currency, minorUnit, approvalLimit, statementLineId }: {
  businessId: string;
  advanceId?: string;
  status?: "draft" | "posted";
  initial: AdvanceFormValues;
  /** The month deductions start unless another is chosen: this one, or the one an advance being edited has. */
  deductFrom: string;
  /** Already deducted or repaid. */
  recoveredMinor: number;
  /** Employee → the month after their last posted payslip. */
  nextSalary: Record<string, string>;
  employees: { value: string; label: string; description?: string; payMethod: PayMethod; leavingDate: string | null }[];
  bankAccounts: { value: string; label: string }[];
  /** What is in each cash box (`cashInHand`). */
  cash: Record<string, number>;
  /** What an advance starts with, by how the employee is paid. */
  usualAccounts: Record<PayMethod, string>;
  /** The books are closed up to this day. */
  lockDate: string | null;
  /** A posted one in a closed period: what that means, before anything is typed. */
  closed: string | null;
  currency: string;
  minorUnit: number;
  /** From this amount on the person can only save a draft; null: never. */
  approvalLimit: number | null;
  /** The bank statement line it is recorded from. */
  statementLineId?: string;
}) {
  const openSaved = useOpenSaved();
  const [serverError, setServerError] = useState("");
  const [intent, setIntent] = useState<"draft" | "post">("post");
  const form = useSaveForm<AdvanceFormValues>({ defaultValues: { ...initial, bankAccountId: initial.bankAccountId || (advanceId ? OPENING : "") } });
  const { register, control, handleSubmit, setValue, setError, formState: { errors, isSubmitting, dirtyFields } } = form;
  const [employeeId, date, amount, monthly, chosenMonth, account] = useWatch({ control, name: ["employeeId", "date", "amount", "monthly", "deductFrom", "bankAccountId"] });
  const posted = status === "posted";
  const employee = people.find((row) => row.value === employeeId);
  const employees = useMemo(() => people.map(({ value, label, description }) => ({ value, label, description })), [people]);
  const isAccountTyped = Boolean(dirtyFields.bankAccountId);
  // One given before the books started moves no money now.
  const needsApproval = !posted && account !== OPENING && reachesApprovalLimit(approvalLimit, amountOf(amount, minorUnit));
  // Busy until the next page is there: a second click would record it twice.
  const busy = isSubmitting;
  const base = `/b/${businessId}/payroll/advances`;

  const usualMonth = latestPeriod(deductFrom, date.slice(0, 7), advanceId ? undefined : nextSalary[employeeId]);
  const each = amountOf(monthly, minorUnit);
  const plan = monthly.trim() && !each ? "" : deductionPlan({
    amountMinor: amountOf(amount, minorUnit), recoveredMinor, monthlyMinor: each, from: latestPeriod(chosenMonth || usualMonth, nextSalary[employeeId]), leavingDate: employee?.leavingDate,
    money: (minor) => formatMoney(minor, currency, minorUnit),
  });

  async function submit(values: AdvanceFormValues, next: "draft" | "post") {
    setServerError("");
    setIntent(next);
    let input;
    try {
      const amountMinor = readAmount(values.amount, minorUnit, "Amount");
      const monthlyMinor = values.monthly.trim() ? readAmount(values.monthly, minorUnit, "Deduct each month") : null;
      input = {
        id: advanceId, version: values.version, employeeId: values.employeeId, date: values.date, amountMinor,
        // One deduction as large as the advance is all of it.
        monthlyDeductionMinor: monthlyMinor && amountMinor && monthlyMinor >= amountMinor ? null : monthlyMinor,
        deductFrom: values.deductFrom || usualMonth, bankAccountId: values.bankAccountId === OPENING ? "" : values.bankAccountId, reference: values.reference, notes: values.notes, statementLineId,
      };
    } catch (error) {
      return setServerError(actionErrorMessage(error, "Check the amounts."));
    }
    if (!values.bankAccountId) return setError("bankAccountId", { message: "Choose the account it is paid from" }, { shouldFocus: true });
    const result = await saveAnswer(saveAdvanceAction(businessId, input, next));
    if (result.error) {
      const { amountMinor, monthlyDeductionMinor, ...fields } = result.fieldErrors ?? {};
      applyServerFieldErrors(setError, { ...fields, ...(amountMinor ? { amount: amountMinor } : {}), ...(monthlyDeductionMinor ? { monthly: monthlyDeductionMinor } : {}) });
      return setServerError(result.error);
    }
    openSaved({ path: `${base}/${result.id}`, notice: [documentNotice("Advance", advanceId && status, next === "post" ? "posted" : "draft", "given"), result.openedLines].filter(Boolean).join(". "), created: !advanceId });
    return true;
  }

  return (
    <form onSubmit={handleSubmit((values) => submit(values, "post"), focusFirstInvalidField)} className="max-w-xl space-y-5" noValidate>
      <UnfinishedBanner unfinished={form.unfinished} />
      <FormError message={serverError} />
      {closed && <Callout tone="warning">{closed}</Callout>}
      <section className="form-section space-y-5">
      <FormField label="Employee" htmlFor="employeeId" required error={errors.employeeId?.message}>
        <FormSelect control={control} name="employeeId" id="employeeId" searchable options={employees} noneYet={<NoneYet kind="employee" />} placeholder="Choose an employee"
          onValueChange={(id) => { if (!advanceId && !isAccountTyped) setValue("bankAccountId", usualAccounts[people.find((row) => row.value === id)?.payMethod ?? "wps"]); }} />
      </FormField>
      <div className="grid gap-5 sm:grid-cols-2">
        <FormField label={`Amount (${currency})`} htmlFor="amount" required error={errors.amount?.message}>
          <Input id="amount" inputMode="decimal" className="money" {...register("amount")} {...fieldErrorProps("amount", errors.amount)} />
        </FormField>
        <FormField label="Date" htmlFor="date" required error={errors.date?.message ?? (closed ? undefined : closedDateText(date, lockDate))}>
          <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
        </FormField>
      </div>
      <FormField label="Paid from" htmlFor="bankAccountId" required error={errors.bankAccountId?.message}>
        <FormSelect control={control} name="bankAccountId" id="bankAccountId" options={[...bankAccounts, { value: OPENING, label: "Given earlier" }]} placeholder="Choose an account" />
        <CashShort cash={cash} accountId={account} name={bankAccounts.find((entry) => entry.value === account)?.label} amountMinor={amountOf(amount, minorUnit)} ownMinor={posted && account === initial.bankAccountId ? amountOf(initial.amount, minorUnit) : 0} currency={currency} />
      </FormField>
      <div className="space-y-2">
        <div className="grid gap-5 sm:grid-cols-2">
          <FormField label={`Deduct each month (${currency})`} htmlFor="monthly" error={errors.monthly?.message} info="Leave it empty to deduct all of it from the next salary.">
            <Input id="monthly" inputMode="decimal" className="money" {...register("monthly")} {...fieldErrorProps("monthly", errors.monthly)} />
          </FormField>
        </div>
        <p className="min-h-5 text-sm text-muted-foreground" aria-live="polite">{plan}</p>
      </div>
      <FormRevealField control={control} setValue={setValue} names={["deductFrom"]} label="Start in another month" contentClassName={FIELD_WIDTH.sm}>
        <Controller control={control} name="deductFrom" render={({ field }) => <MonthInput id="deductFrom" ariaLabel="Start in" value={field.value || usualMonth} onValueChange={field.onChange} />} />
      </FormRevealField>
      <FormRevealField control={control} setValue={setValue} names={["reference"]} label="Reference" contentClassName={FIELD_WIDTH.md}>
        <Input id="reference" aria-label="Reference" {...register("reference")} />
      </FormRevealField>
      <FormRevealField control={control} setValue={setValue} names={["notes"]} label="Notes">
        <Textarea id="notes" aria-label="Notes" rows={3} {...register("notes")} />
      </FormRevealField>
      </section>
      <DocumentFormFooter cancelHref={advanceId ? `${base}/${advanceId}` : base} status={status}>
        {needsApproval && <AskApprover />}
        {!posted && <Button press permission="save" type="button" variant={needsApproval ? "primary" : "secondary"} loading={busy && intent === "draft"} disabled={busy} onClick={handleSubmit((values) => submit(values, "draft"), focusFirstInvalidField)}>Save draft</Button>}
        {!needsApproval && <Button press permission={["save", "post"]} type="submit" loading={busy && intent === "post"} disabled={busy}>{posted ? "Save changes" : "Give advance"}</Button>}
      </DocumentFormFooter>
    </form>
  );
}
