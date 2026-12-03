"use client";
import { FormError } from "@/components/form-error";

import Link from "@/components/ui/link";
import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { LoaderCircle } from "lucide-react";
import { Controller, useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Checkbox } from "@/components/ui/checkbox";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { saveBankAccountAction } from "./actions";
import { bankAccountFormSchema, type BankAccountInput } from "./bank-account-input";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";


export function BankAccountForm({ businessId, accountId, initial, currencies, baseCurrency, currencyLocked = false }: {
  businessId: string; accountId?: string;
  /** `isCashAccount` decides which kind of account this form edits; it is fixed once created. */
  initial: BankAccountInput;
  /** Enabled currencies the account can be kept in. */
  currencies: { code: string; name: string }[];
  baseCurrency: string;
  /** The currency is fixed once the account has transactions. */
  currencyLocked?: boolean;
}) {
  const [serverError, setServerError] = useState("");
  const form = useForm<BankAccountInput>({
    resolver: zodResolver(bankAccountFormSchema),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });
  const { register, control, handleSubmit, setError, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  const isCash = Boolean(initial.isCashAccount);
  const currencyCode = useWatch({ control, name: "currencyCode" });
  const currencyOptions = currencies.map((currency) => ({
    value: currency.code,
    label: `${currency.code} · ${currency.name}${currency.code === baseCurrency ? " (base)" : ""}`,
  }));
  async function save(values: BankAccountInput) {
    setServerError("");
    const result = await saveBankAccountAction(businessId, accountId ?? null, { ...values, isCashAccount: isCash });
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }
  const optional = <span className="font-normal text-muted-foreground">(optional)</span>;
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-7 max-w-4xl" noValidate>
    {serverError && <FormError message={serverError} />}
    <section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Account details</h2><div className="mt-5 grid gap-5 sm:grid-cols-2">
      <div className="space-y-1.5"><Label htmlFor="name">Account name</Label><Input id="name" autoFocus={!accountId} {...register("name")} {...fieldErrorProps("name", errors.name)} /><FieldError name="name" message={errors.name?.message} /></div>
      {!isCash && (
        <>
          <div className="space-y-1.5"><Label htmlFor="bankName">Bank name {optional}</Label><Input id="bankName" {...register("bankName")} /></div>
          <div className="space-y-1.5"><Label htmlFor="accountNumberMasked">Account number {optional}</Label><Input id="accountNumberMasked" {...register("accountNumberMasked")} /></div>
          <div className="space-y-1.5"><Label htmlFor="iban">IBAN</Label><Input id="iban" {...register("iban")} {...fieldErrorProps("iban", errors.iban)} /><FieldError name="iban" message={errors.iban?.message} /></div>
        </>
      )}
      <div className="space-y-1.5"><Label htmlFor="currencyCode">Currency</Label>{currencyLocked
        ? <Input id="currencyCode" readOnly className="bg-surface-muted" {...register("currencyCode")} />
        : <Controller control={control} name="currencyCode" render={({ field }) => <Combobox ref={field.ref} id="currencyCode" ariaLabel="Currency" options={currencyOptions} value={field.value ?? ""} onValueChange={field.onChange} placeholder="Choose currency" searchPlaceholder="Search currency..." />} />}
        <p className="text-xs text-muted-foreground">{currencyLocked
          ? "The currency cannot change once the account has transactions."
          : currencyCode && currencyCode !== baseCurrency
            ? `Amounts are kept in ${currencyCode}; the ledger stays in ${baseCurrency}.`
            : "Fixed once the account has transactions."}</p>
        <FieldError name="currencyCode" message={errors.currencyCode?.message} /></div>
    </div></section>
    <div className="flex flex-wrap gap-5"><label className="flex items-center gap-2 text-sm cursor-pointer select-none"><Controller control={control} name="isActive" render={({ field }) => <Checkbox checked={Boolean(field.value)} onCheckedChange={(c) => field.onChange(Boolean(c))} aria-label="Active" />} /> Active</label></div>
    <div className="sticky bottom-0 z-20 -mx-4 flex justify-between border-t border-border bg-surface/95 px-4 py-3 backdrop-blur-sm sm:mx-0 sm:rounded-t-lg sm:border-x"><Button press asChild variant="ghost"><Link href={accountId ? `/b/${businessId}/banking/accounts/${accountId}` : `/b/${businessId}/banking/accounts`}>Cancel</Link></Button><Button permission={"save"} type="submit" disabled={isSubmitting}>{isSubmitting && <LoaderCircle className="size-4 animate-spin" />} {accountId ? "Save changes" : isCash ? "Create cash account" : "Create bank account"}</Button></div>
  </form>;
}
