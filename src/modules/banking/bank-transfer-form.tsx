"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { ArrowRight } from "lucide-react";
import { Controller, useWatch } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { createBankTransferAction, updateBankTransferAction } from "./actions";
import { getCurrencyMinorUnit } from "@/core/format";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { CashShort } from "./cash-short";
import { bankTransferInputSchema, type BankTransferInput } from "./bank-transfer-input";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { saveAnswer } from "@/lib/action-result";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";
import { Callout } from "@/components/ui/callout";
import { InfoTip } from "@/components/ui/info-tip";

/** What was typed, in the smallest unit; nothing while it is no amount yet. */
function minorOf(amount: string | undefined, currency: string) {
  try {
    return currency ? parseCurrencyAmountToMinor(amount ?? "", getCurrencyMinorUnit(currency)) : 0;
  } catch {
    return 0;
  }
}

export function BankTransferForm({ businessId, currency, accounts, cash, initial, transferId, editLock }: { businessId: string; /** What is in each cash box (`cashInHand`). */ cash: Record<string, number>; /** The posted transfer being edited. */ transferId?: string; /** What of it can't be changed any more (`bankTransferEditLock`); a refusal says it itself. */ editLock?: string | null; currency: string; accounts: { id: string; name: string; /** Null in the business's own currency. */ currencyCode: string | null }[]; initial: BankTransferInput }) {
  const [serverError, setServerError] = useState("");
  const form = useSaveForm<BankTransferInput>({ resolver: zodResolver(bankTransferInputSchema), defaultValues: initial });
  const { register, control, handleSubmit, setError, setValue, formState: { errors, isSubmitting } } = form;
  const accountOptions = accounts.map((a) => ({ value: a.id, label: a.currencyCode ? `${a.name} · ${a.currencyCode}` : a.name }));
  const fromId = useWatch({ control, name: "fromBankAccountId" });
  const toId = useWatch({ control, name: "toBankAccountId" });
  const currencyOf = (id: string) => { const account = accounts.find((a) => a.id === id); return account ? account.currencyCode ?? currency : ""; };
  const [fromCurrency, toCurrency] = [currencyOf(fromId), currencyOf(toId)];
  const amountMinor = minorOf(useWatch({ control, name: "amount" }), fromCurrency);
  const crossCurrency = Boolean(fromCurrency && toCurrency && fromCurrency !== toCurrency);
  async function save(values: BankTransferInput) {
    setServerError(""); const result = await saveAnswer(transferId ? updateBankTransferAction(businessId, transferId, values) : createBankTransferAction(businessId, values));
    if (result.fieldErrors) applyServerFieldErrors(setError, result.fieldErrors);
    if (result.error) setServerError(result.error);
  }
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-7" noValidate>
    <UnfinishedBanner unfinished={form.unfinished} />
    {serverError ? <FormError message={serverError} /> : editLock && <Callout>{editLock}</Callout>}
    <section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Transfer details</h2><div className="mt-5 grid items-start gap-4 md:grid-cols-[1fr_auto_1fr]">
      <div className="space-y-1.5"><Label htmlFor="fromBankAccountId" required>From account</Label><Controller control={control} name="fromBankAccountId" render={({ field }) => <Combobox ref={field.ref} id="fromBankAccountId" options={accountOptions} value={field.value ?? ""} onValueChange={field.onChange} placeholder="Choose source…" searchPlaceholder="Search accounts…" emptyText="No accounts found." ariaInvalid={!!errors.fromBankAccountId} ariaDescribedBy={errors.fromBankAccountId ? fieldErrorId("fromBankAccountId") : undefined} />} /><FieldError name="fromBankAccountId" message={errors.fromBankAccountId?.message} /><CashShort cash={cash} accountId={fromId} name={accounts.find((account) => account.id === fromId)?.name} amountMinor={amountMinor} ownMinor={transferId && fromId === initial.fromBankAccountId ? minorOf(initial.amount, fromCurrency) : 0} currency={fromCurrency} /></div><ArrowRight className="mt-9 hidden size-5 text-muted-foreground md:block" /><div className="space-y-1.5"><Label htmlFor="toBankAccountId" required>To account</Label><Controller control={control} name="toBankAccountId" render={({ field }) => <Combobox ref={field.ref} id="toBankAccountId" options={accountOptions} value={field.value ?? ""} onValueChange={field.onChange} placeholder="Choose destination…" searchPlaceholder="Search accounts…" emptyText="No accounts found." ariaInvalid={!!errors.toBankAccountId} ariaDescribedBy={errors.toBankAccountId ? fieldErrorId("toBankAccountId") : undefined} />} /><FieldError name="toBankAccountId" message={errors.toBankAccountId?.message} /></div>
    </div><div className="mt-5 grid gap-5 sm:grid-cols-3">
      <div className="space-y-1.5">
        <Label htmlFor="date" required>Date</Label>
        <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
        <FieldError name="date" message={errors.date?.message} />
      </div>
      <div className="space-y-1.5">
        <Label htmlFor="amount" required>{crossCurrency ? `Amount sent (${fromCurrency})` : `Amount${fromCurrency ? ` (${fromCurrency})` : ""}`}</Label>
        <Input id="amount" inputMode="decimal" {...register("amount")} {...fieldErrorProps("amount", errors.amount)} />
        <FieldError name="amount" message={errors.amount?.message} />
      </div>
      {crossCurrency && (
        <div className="space-y-1.5">
          <div className="flex items-center gap-1.5">
            <Label htmlFor="toAmount" required>Amount received ({toCurrency})</Label>
            <InfoTip label="About amount received">The amount sent and the amount received set the exchange rate for this transfer. Any difference from your saved rates is booked as a currency gain or loss.</InfoTip>
          </div>
          <Input id="toAmount" inputMode="decimal" {...register("toAmount")} {...fieldErrorProps("toAmount", errors.toAmount)} />
          <FieldError name="toAmount" message={errors.toAmount?.message} />
        </div>
      )}
      <FormRevealField control={control} setValue={setValue} names={["reference"]} label="Reference" className="sm:col-span-3" contentClassName={FIELD_WIDTH.md}>
        <Input id="reference" aria-label="Reference" {...register("reference")} {...fieldErrorProps("reference", errors.reference)} />
        <FieldError name="reference" message={errors.reference?.message} />
      </FormRevealField>
      <FormRevealField control={control} setValue={setValue} names={["description"]} label="Description" className="sm:col-span-3" contentClassName={FIELD_WIDTH.lg}>
        <Input id="description" aria-label="Description" {...register("description")} {...fieldErrorProps("description", errors.description)} />
        <FieldError name="description" message={errors.description?.message} />
      </FormRevealField>
    </div></section>
    <DocumentFormFooter cancelHref={transferId ? `/b/${businessId}/banking/transfers/${transferId}` : `/b/${businessId}/banking/accounts`}><Button permission={transferId ? ["edit", "post"] : "create"} type="submit" loading={isSubmitting}>{transferId ? "Save changes" : "Post transfer"}</Button></DocumentFormFooter>
  </form>;
}
