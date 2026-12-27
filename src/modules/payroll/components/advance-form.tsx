"use client";

import { useState } from "react";
import { useRouter } from "next/navigation";
import { Controller, useForm, useWatch } from "react-hook-form";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";
import { Button } from "@/components/ui/button";
import { FIELD_WIDTH, FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { MonthInput } from "@/components/ui/month-input";
import { FormRevealField } from "@/components/ui/reveal-field";
import { FormSelect } from "@/components/ui/select";
import { SegmentedControl } from "@/components/ui/segmented-control";
import { Textarea } from "@/components/ui/textarea";
import { formatMoney } from "@/core/format";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { actionErrorMessage } from "@/lib/action-result";
import { applyServerFieldErrors, fieldErrorProps, focusFirstInvalidField } from "@/lib/form-errors";
import { saveAdvanceAction } from "../actions/payroll-actions";
import { periodLabel, shiftPeriod } from "../payroll-periods";
import { amountOf, readAmount } from "./money-text";

export type AdvanceFormValues = {
  employeeId: string; date: string; amount: string; bankAccountId: string; repay: "next" | "monthly"; monthly: string; deductFrom: string; reference: string; notes: string;
};
/** The "account" of an advance given before the books started here. */
const OPENING = "opening";

export function AdvanceForm({ businessId, advanceId, status = "draft", initial, employees, bankAccounts, currency, minorUnit }: {
  businessId: string;
  advanceId?: string;
  status?: "draft" | "posted";
  initial: AdvanceFormValues;
  employees: { value: string; label: string; description?: string }[];
  bankAccounts: { value: string; label: string }[];
  currency: string;
  minorUnit: number;
}) {
  const router = useRouter();
  const [serverError, setServerError] = useState("");
  const [saved, setSaved] = useState(false);
  const [intent, setIntent] = useState<"draft" | "post">("post");
  const { register, control, handleSubmit, setValue, setError, formState: { errors, isDirty, isSubmitting } } = useForm<AdvanceFormValues>({ defaultValues: { ...initial, bankAccountId: initial.bankAccountId || (advanceId ? OPENING : "") } });
  useUnsavedChanges(isDirty && !saved);
  const [repay, amount, monthly, deductFrom] = useWatch({ control, name: ["repay", "amount", "monthly", "deductFrom"] });
  const posted = status === "posted";
  const base = `/b/${businessId}/payroll/advances`;

  const total = amountOf(amount, minorUnit);
  const each = amountOf(monthly, minorUnit);
  const months = repay === "monthly" && total > 0 && each > 0 ? Math.ceil(total / each) : 0;
  const last = total - each * (months - 1);

  async function submit(values: AdvanceFormValues, next: "draft" | "post") {
    setServerError("");
    setIntent(next);
    let input;
    try {
      input = {
        id: advanceId, employeeId: values.employeeId, date: values.date, amountMinor: readAmount(values.amount, minorUnit, "Amount"),
        monthlyDeductionMinor: values.repay === "monthly" ? readAmount(values.monthly, minorUnit, "Each month") : null,
        deductFrom: values.deductFrom, bankAccountId: values.bankAccountId === OPENING ? "" : values.bankAccountId, reference: values.reference, notes: values.notes,
      };
    } catch (error) {
      return setServerError(actionErrorMessage(error, "Check the amounts."));
    }
    if (!values.bankAccountId) return setError("bankAccountId", { message: "Choose the account it is paid from" }, { shouldFocus: true });
    const result = await saveAdvanceAction(businessId, input, next);
    if (result.error) {
      const { amountMinor, monthlyDeductionMinor, ...fields } = result.fieldErrors ?? {};
      applyServerFieldErrors(setError, { ...fields, ...(amountMinor ? { amount: amountMinor } : {}), ...(monthlyDeductionMinor ? { monthly: monthlyDeductionMinor } : {}) });
      return setServerError(result.error);
    }
    setSaved(true);
    router.push(`${base}/${result.id}?notice=${next === "draft" ? "Draft saved" : advanceId ? "Advance updated" : "Advance recorded"}`);
  }

  return (
    <form onSubmit={handleSubmit((values) => submit(values, "post"), focusFirstInvalidField)} className="max-w-3xl space-y-7" noValidate>
      <FormError message={serverError} reveal />
      <section className="border-b border-border pb-7">
        <div className="grid gap-5 sm:grid-cols-2">
          <FormField label="Employee" htmlFor="employeeId" required error={errors.employeeId?.message}>
            <FormSelect control={control} name="employeeId" id="employeeId" searchable options={employees} placeholder="Choose an employee" />
          </FormField>
          <FormField label="Date" htmlFor="date" required error={errors.date?.message}>
            <Input id="date" type="date" className={FIELD_WIDTH.sm} {...register("date")} {...fieldErrorProps("date", errors.date)} />
          </FormField>
          <FormField label={`Amount (${currency})`} htmlFor="amount" required error={errors.amount?.message}>
            <Input id="amount" inputMode="decimal" className={`money ${FIELD_WIDTH.sm}`} {...register("amount")} {...fieldErrorProps("amount", errors.amount)} />
          </FormField>
          <FormField label="Paid from" htmlFor="bankAccountId" required error={errors.bankAccountId?.message}>
            <FormSelect control={control} name="bankAccountId" id="bankAccountId" options={[...bankAccounts, { value: OPENING, label: "Given earlier" }]} placeholder="Choose an account" />
          </FormField>
        </div>
      </section>
      <section className="border-b border-border pb-7">
        <h2 className="text-base font-semibold">Taken back from the salary</h2>
        <div className="mt-5 space-y-5">
          <Controller control={control} name="repay" render={({ field }) => (
            <SegmentedControl ariaLabel="How it is taken back" value={field.value} onValueChange={field.onChange} options={[{ value: "next", label: "All at once" }, { value: "monthly", label: "Every month" }]} />
          )} />
          <div className="grid gap-5 sm:grid-cols-2">
            {repay === "monthly" && (
              <FormField label={`Each month (${currency})`} htmlFor="monthly" required error={errors.monthly?.message}>
                <Input id="monthly" inputMode="decimal" className={`money ${FIELD_WIDTH.sm}`} {...register("monthly")} {...fieldErrorProps("monthly", errors.monthly)} />
              </FormField>
            )}
            <FormField label={repay === "monthly" ? "Starting with" : "From the salary of"} htmlFor="deductFrom" required info="The payslip fills it in by itself. You can still change the amount there, or leave it out for a month.">
              <Controller control={control} name="deductFrom" render={({ field }) => <MonthInput id="deductFrom" className={FIELD_WIDTH.sm} value={field.value} onValueChange={field.onChange} />} />
            </FormField>
          </div>
          {months > 0 && months < 600 && (
            <p className="text-sm text-muted-foreground">
              {months === 1 ? `All of it in ${periodLabel(deductFrom)}` : `${months} months, until ${periodLabel(shiftPeriod(deductFrom, months - 1))}`}
              {months > 1 && last !== each ? `; the last one ${formatMoney(last, currency, minorUnit)}` : ""}.
            </p>
          )}
        </div>
      </section>
      <section className="space-y-5">
        <FormRevealField control={control} setValue={setValue} names={["reference"]} label="Reference" contentClassName={FIELD_WIDTH.md}>
          <Input id="reference" aria-label="Reference" {...register("reference")} />
        </FormRevealField>
        <FormRevealField control={control} setValue={setValue} names={["notes"]} label="Notes" contentClassName={FIELD_WIDTH.lg}>
          <Textarea id="notes" aria-label="Notes" rows={3} {...register("notes")} />
        </FormRevealField>
      </section>
      <DocumentFormFooter cancelHref={advanceId ? `${base}/${advanceId}` : base} status={status}>
        {!posted && <Button press permission="save" type="button" variant="secondary" loading={isSubmitting && intent === "draft"} onClick={handleSubmit((values) => submit(values, "draft"), focusFirstInvalidField)}>Save draft</Button>}
        <Button press permission={["save", "post"]} type="submit" loading={isSubmitting && intent === "post"}>{posted ? "Save changes" : "Record advance"}</Button>
      </DocumentFormFooter>
    </form>
  );
}
