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
import { InfoTip } from "@/components/ui/info-tip";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { cn } from "@/lib/cn";
import { saveBankAccountAction } from "./actions";
import { bankAccountInputSchema, type BankAccountInput } from "./bank-account-input";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";

export function BankAccountForm({ businessId, accountId, initial, currencies, baseCurrency, currencyLocked = false, deactivateNote = null, dayIsShared = false }: {
  businessId: string; accountId?: string;
  /** `isCashAccount` decides which kind of account this form edits; it is fixed once created. */
  initial: BankAccountInput;
  /** The currencies the account can be kept in; with only one nothing asks for it. */
  currencies: { code: string; name: string }[];
  baseCurrency: string;
  /** The currency is fixed once the account has transactions. */
  currencyLocked?: boolean;
  /** What stands on it (`deactivateQuestion`), said before it is made inactive here. */
  deactivateNote?: string | null;
  /** Other accounts have a starting balance: its day is changed in Settings > Opening balances. */
  dayIsShared?: boolean;
}) {
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<BankAccountInput>({
    resolver: zodResolver(bankAccountInputSchema),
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
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-5 max-w-4xl" noValidate>
    <UnfinishedBanner unfinished={form.unfinished} />
    {question}
    {serverError && <FormError message={serverError} />}
    <section className="form-section"><h2 className="text-base font-semibold">Account details</h2><div className="mt-5 space-y-5">
      <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="name" required>Account name</Label><Input id="name" {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
      {(currencies.length > 1 || currencyCode !== baseCurrency) && <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="currencyCode" required={!currencyLocked}>Currency</Label>{currencyLocked
        ? <Input id="currencyCode" readOnly className="bg-surface-muted" {...register("currencyCode")} />
        : <Controller control={control} name="currencyCode" render={({ field }) => <Combobox ref={field.ref} id="currencyCode" ariaLabel="Currency" options={currencyOptions} value={field.value ?? ""} onValueChange={field.onChange} placeholder="Choose currency" searchPlaceholder="Search currency…" />} />}
        <p className="text-xs text-muted-foreground">{currencyLocked
          ? "The currency cannot change once the account has transactions."
          : currencyCode && currencyCode !== baseCurrency
            ? `Kept in ${currencyCode} and converted to ${baseCurrency} for reports.`
            : "Fixed once the account has transactions."}</p>
        <FieldError name="currencyCode" message={errors.currencyCode?.message} /></div>}
      {initial.startingBalance && (
        <div className="space-y-1.5">
          <div className="flex flex-wrap items-end gap-4">
            <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}>
              <div className="flex items-center gap-1.5"><Label htmlFor="startingAmount">Starting balance{currencies.length > 1 || currencyCode !== baseCurrency ? ` (${currencyCode || baseCurrency})` : ""}</Label><InfoTip label="About the starting balance">What was in it on that day. Type money you owed, as on a credit card, with a minus.</InfoTip></div>
              <Input id="startingAmount" inputMode="decimal" {...register("startingBalance.amount")} {...fieldErrorProps("startingAmount", errors.startingBalance?.amount)} />
            </div>
            <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}>
              <Label htmlFor="startingDate">On</Label>
              <Input id="startingDate" type="date" readOnly={dayIsShared} className={dayIsShared ? "bg-surface-muted" : undefined} title={dayIsShared ? "The day of all starting balances. Change it in Settings > Opening balances." : undefined} {...register("startingBalance.date")} {...fieldErrorProps("startingDate", errors.startingBalance?.date)} />
            </div>
            {currencyCode && currencyCode !== baseCurrency && (
              <div className={cn("space-y-1.5", FIELD_WIDTH.sm)}>
                <Label htmlFor="startingRate">Rate to {baseCurrency}</Label>
                <Input id="startingRate" inputMode="decimal" {...register("startingBalance.rate")} />
              </div>
            )}
          </div>
          <FieldError name="startingAmount" message={errors.startingBalance?.amount?.message} />
          <FieldError name="startingDate" message={errors.startingBalance?.date?.message} />
        </div>
      )}
      {!isCash && (
        <>
          <div className={cn("space-y-1.5", FIELD_WIDTH.md)}><Label htmlFor="iban">IBAN</Label><Input id="iban" {...register("iban")} {...fieldErrorProps("iban", errors.iban)} /><FieldError name="iban" message={errors.iban?.message} /></div>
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
      <div className="flex flex-wrap gap-5"><Controller control={control} name="isActive" render={({ field }) => <CheckboxField checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} label="Active" />} /></div>
    </div></section>
    <DocumentFormFooter cancelHref={accountId ? `/b/${businessId}/banking/accounts/${accountId}` : `/b/${businessId}/banking/accounts`}><Button permission={"save"} type="submit" loading={isSubmitting}>{accountId ? "Save changes" : isCash ? "Create cash account" : "Create bank account"}</Button></DocumentFormFooter>
  </form>;
}
