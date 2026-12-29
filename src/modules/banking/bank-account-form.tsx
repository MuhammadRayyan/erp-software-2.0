"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Controller, useWatch } from "react-hook-form";
import { useQuestion } from "@/hooks/use-question";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { CheckboxField } from "@/components/ui/checkbox-field";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { cn } from "@/lib/cn";
import { saveBankAccountAction } from "./actions";
import { bankAccountFormSchema, type BankAccountInput } from "./bank-account-input";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

export function BankAccountForm({ businessId, accountId, initial, currencies, baseCurrency, currencyLocked = false, deactivateNote = null }: {
  businessId: string; accountId?: string;
  /** `isCashAccount` decides which kind of account this form edits; it is fixed once created. */
  initial: BankAccountInput;
  /** Enabled currencies the account can be kept in. */
  currencies: { code: string; name: string }[];
  baseCurrency: string;
  /** The currency is fixed once the account has transactions. */
  currencyLocked?: boolean;
  /** What stands on it (`deactivateQuestion`), said before it is made inactive here. */
  deactivateNote?: string | null;
}) {
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<BankAccountInput>({
    resolver: zodResolver(bankAccountFormSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, setError, setValue, formState: { errors, isSubmitting } } = form;
  const { confirmed, question } = useQuestion();
  const isCash = Boolean(initial.isCashAccount);
  const currencyCode = useWatch({ control, name: "currencyCode" });
  const currencyOptions = currencies.map((currency) => ({
    value: currency.code,
    label: `${currency.code} · ${currency.name}${currency.code === baseCurrency ? " (base)" : ""}`,
  }));
  async function save(values: BankAccountInput) {
    setServerError("");
    if (deactivateNote && initial.isActive && !values.isActive && !await confirmed({ title: `Deactivate ${initial.name}?`, description: deactivateNote, confirmLabel: "Deactivate", tone: "warning" })) return;
    const send = (sure: boolean) => saveAnswer(saveBankAccountAction(businessId, accountId ?? null, { ...values, isCashAccount: isCash }, sure));
    let result = await send(false);
    if ("sameName" in result && result.sameName) {
      if (!await confirmed({ title: `You already have an account called ${result.sameName}`, confirmLabel: accountId ? "Save anyway" : "Create anyway", tone: "warning" })) return;
      result = await send(true);
    }
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-7 max-w-4xl" noValidate>
    <UnfinishedBanner unfinished={form.unfinished} />
    {question}
    {serverError && <FormError message={serverError} />}
    <section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Account details</h2><div className="mt-5 space-y-5">
      <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="name" required>Account name</Label><Input id="name" {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
      <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="currencyCode" required={!currencyLocked}>Currency</Label>{currencyLocked
        ? <Input id="currencyCode" readOnly className="bg-surface-muted" {...register("currencyCode")} />
        : <Controller control={control} name="currencyCode" render={({ field }) => <Combobox ref={field.ref} id="currencyCode" ariaLabel="Currency" options={currencyOptions} value={field.value ?? ""} onValueChange={field.onChange} placeholder="Choose currency" searchPlaceholder="Search currency…" />} />}
        <p className="text-xs text-muted-foreground">{currencyLocked
          ? "The currency cannot change once the account has transactions."
          : currencyCode && currencyCode !== baseCurrency
            ? `Kept in ${currencyCode} and converted to ${baseCurrency} for reports.`
            : "Fixed once the account has transactions."}</p>
        <FieldError name="currencyCode" message={errors.currencyCode?.message} /></div>
      {!isCash && (
        <>
          <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="iban" required>IBAN</Label><Input id="iban" {...register("iban")} {...fieldErrorProps("iban", errors.iban)} /><FieldError name="iban" message={errors.iban?.message} /></div>
          <FormRevealField control={control} setValue={setValue} names={["bankName"]} label="Bank name" contentClassName={FIELD_WIDTH.md}>
            <Input id="bankName" aria-label="Bank name" {...register("bankName")} />
          </FormRevealField>
          <FormRevealField control={control} setValue={setValue} names={["accountNumberMasked"]} label="Account number" contentClassName={FIELD_WIDTH.md}>
            <Input id="accountNumberMasked" aria-label="Account number" {...register("accountNumberMasked")} />
          </FormRevealField>
          <FormRevealField control={control} setValue={setValue} names={["swiftBic"]} label="SWIFT/BIC" contentClassName={FIELD_WIDTH.sm}>
            <Input id="swiftBic" aria-label="SWIFT/BIC" {...register("swiftBic")} {...fieldErrorProps("swiftBic", errors.swiftBic)} /><FieldError name="swiftBic" message={errors.swiftBic?.message} />
          </FormRevealField>
        </>
      )}
    </div></section>
    <div className="flex flex-wrap gap-5"><Controller control={control} name="isActive" render={({ field }) => <CheckboxField checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} label="Active" />} /></div>
    <DocumentFormFooter cancelHref={accountId ? `/b/${businessId}/banking/accounts/${accountId}` : `/b/${businessId}/banking/accounts`}><Button permission={"save"} type="submit" loading={isSubmitting}>{accountId ? "Save changes" : isCash ? "Create cash account" : "Create bank account"}</Button></DocumentFormFooter>
  </form>;
}
