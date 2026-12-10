"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash2 } from "lucide-react";
import { Controller, useFieldArray, useForm, useWatch } from "react-hook-form";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { formatMoney, getCurrencyMinorUnit, minorToDecimalString } from "@/core/format";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { saveBankTransactionAction } from "./actions";
import { bankTransactionInputSchema, type BankTransactionInput } from "./bank-transaction-input";
import { emirateLabels, emirates, isSelfAssessedVatCategory } from "@/modules/tax/uae-vat-config";
import { FormSelect } from "@/components/ui/select";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import { DraftRecoveryBanner } from "@/components/documents/draft-recovery-banner";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";
import { Callout } from "@/components/ui/callout";

const DIRECTION_OPTIONS = [
  { value: "money_out", label: "Money out" },
  { value: "money_in", label: "Money in" },
];
const SUPPLY_EMIRATE_OPTIONS = [
  { value: "", label: "Use business default" },
  ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] })),
];

export function BankTransactionForm({ businessId, transactionId, bankAccounts, counterAccounts, taxCodes, projects, initial, currency: baseCurrency }: {
  businessId: string; transactionId?: string;
  /** Base currency; amounts are entered in the selected bank account's currency. */
  currency: string;
  bankAccounts: { id: string; name: string; is_cash_account: number; currency_code?: string }[];
  counterAccounts: { id: string; name: string; type: string; subtype: string }[];
  taxCodes: { id: string; name: string; rateBasisPoints: number; direction: string; vatCategory: string | null }[];
  projects: { id: string; name: string }[];
  initial: BankTransactionInput;
}) {
  const [serverError, setServerError] = useState("");
  const [intent, setIntent] = useState<"draft" | "post">("post");
  const form = useForm<BankTransactionInput>({ resolver: zodResolver(bankTransactionInputSchema), defaultValues: initial });
  const { register, control, handleSubmit, setError, formState: { errors, isSubmitting, isDirty, isSubmitSuccessful } } = form;
  useUnsavedChanges(isDirty && !isSubmitSuccessful);
  // New transactions keep a recoverable draft per bank account; one matched to a statement line starts fresh.
  const draftRecovery = useFormDraftRecovery({
    storageKey: `erp-draft:${businessId}:bank-transaction:${initial.bankAccountId}:new`,
    enabled: !transactionId && !initial.statementLineId,
    watch: form.watch,
    reset: form.reset,
    isDirty,
    isSubmitSuccessful,
  });
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const type = useWatch({ control, name: "type" });
  const watchedLines = useWatch({ control, name: "lines" });
  const selectedBankAccountId = useWatch({ control, name: "bankAccountId" });
  const currency = bankAccounts.find((account) => account.id === selectedBankAccountId)?.currency_code ?? baseCurrency;
  const minorUnit = getCurrencyMinorUnit(currency);
  const totalMinor = watchedLines.reduce((sum, line) => {
    try {
      return sum + parseCurrencyAmountToMinor(line?.amount ?? "0", minorUnit);
    } catch {
      return sum;
    }
  }, 0);
  async function save(values: BankTransactionInput) {
    setServerError("");
    draftRecovery.clearDraft();
    const result = await saveBankTransactionAction(businessId, transactionId ?? null, intent, values);
    if (result.error || result.fieldErrors) draftRecovery.preserveDraft(values);
    if (result.fieldErrors) {
      const { lines: _lines, ...headerErrors } = result.fieldErrors;
      void _lines;
      applyServerFieldErrors(setError, headerErrors);
    }
    if (result.error) setServerError(result.error);
  }
  const accountOptions = counterAccounts.filter((account) => !["bank", "cash", "accounts_receivable", "accounts_payable"].includes(account.subtype));
  const defaultTax = taxCodes.find((tax) => tax.vatCategory === "out_of_scope")?.id ?? taxCodes[0]?.id ?? "";
  const availableTaxCodes = taxCodes.filter((tax) => [type === "money_in" ? "sales" : "purchases", "both"].includes(tax.direction) && !isSelfAssessedVatCategory(tax.vatCategory));
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-7" noValidate>
    {initial.statementLineId && <Callout tone="info">This transaction is linked to an imported statement line. Its direction and total must remain an exact match.</Callout>}
    <DraftRecoveryBanner hasDraft={draftRecovery.hasDraft} savedAt={draftRecovery.savedAt} onRestore={draftRecovery.restoreDraft} onDiscard={draftRecovery.discardDraft} />
    {serverError && <FormError message={serverError} />}
    <input type="hidden" {...register("statementLineId")} />
    <section className="border-b border-border pb-7"><h2 className="text-base font-semibold">Transaction details</h2><div className="mt-5 grid gap-5 md:grid-cols-3">
      <div className="space-y-1.5">
        <Label htmlFor="bankAccountId" required>Bank account</Label>
        <Controller
          control={control}
          name="bankAccountId"
          render={({ field }) => (
            <Combobox ref={field.ref}
              id="bankAccountId"
              options={bankAccounts.map((account) => ({ value: account.id, label: account.currency_code && account.currency_code !== baseCurrency ? `${account.name} · ${account.currency_code}` : account.name }))}
              value={field.value ?? ""}
              onValueChange={field.onChange}
              placeholder="Choose account…"
              searchPlaceholder="Search accounts…"
              emptyText="No accounts found."
              ariaInvalid={!!errors.bankAccountId} ariaDescribedBy={errors.bankAccountId ? fieldErrorId("bankAccountId") : undefined}
            />
          )}
        />
        <FieldError name="bankAccountId" message={errors.bankAccountId?.message} />
      </div>
      <div className="space-y-1.5"><Label htmlFor="type" required>Direction</Label><FormSelect control={control} name="type" id="type" ariaLabel="Direction" options={DIRECTION_OPTIONS} /></div>
      <div className="space-y-1.5"><Label htmlFor="date" required>Date</Label><Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} /><FieldError name="date" message={errors.date?.message} /></div>
      <div className="space-y-1.5"><Label htmlFor="taxDate">VAT tax date</Label><Input id="taxDate" type="date" {...register("taxDate")} {...fieldErrorProps("taxDate", errors.taxDate)} /><FieldError name="taxDate" message={errors.taxDate?.message} /></div>
      {type === "money_in" && <div className="space-y-1.5"><Label htmlFor="supplyEmirate">Supply emirate</Label><FormSelect control={control} name="supplyEmirate" id="supplyEmirate" ariaLabel="Supply emirate" options={SUPPLY_EMIRATE_OPTIONS} /></div>}
      <div className="space-y-1.5"><Label htmlFor="reference">Reference <span className="font-normal text-muted-foreground">(optional)</span></Label><Input id="reference" {...register("reference")} /></div>
      <div className="space-y-1.5 md:col-span-2"><Label htmlFor="description" required>Description</Label><Input id="description" {...register("description")} {...fieldErrorProps("description", errors.description)} /><FieldError name="description" message={errors.description?.message} /></div>
    </div></section>
    <section><div className="flex items-start justify-between gap-4"><div><h2 className="text-base font-semibold">{type === "money_in" ? "Income allocation" : "Expense allocation"}</h2><p className="mt-1 text-sm text-muted-foreground">Amounts include tax. Project is applied only to the counter-account P&amp;L line.</p></div><Button press type="button" variant="secondary" size="sm" onClick={() => append({ accountId: "", taxCodeId: defaultTax, projectId: "", description: "", amount: minorToDecimalString(0, currency) })}><Plus className="size-4" /> Add line</Button></div>
      <div className="mt-4 space-y-3">{fields.map((field, index) => <div key={field.id} className="grid gap-3 rounded-md border border-border bg-surface px-3 py-3 md:grid-cols-[1.3fr_1.3fr_0.9fr_0.9fr_auto]">
        <div className="space-y-1"><Label className="text-xs" required>Description</Label><Input {...register(`lines.${index}.description`)} aria-invalid={!!errors.lines?.[index]?.description} />{errors.lines?.[index]?.description && <p className="field-error">{errors.lines[index].description?.message}</p>}</div>
        <div className="space-y-1">
          <Label className="text-xs" required>Counter account</Label>
          <Controller
            control={control}
            name={`lines.${index}.accountId`}
            render={({ field: lineField }) => (
              <Combobox
                size="sm"
                ariaLabel={`Line ${index + 1} counter account`}
                options={accountOptions.map((account) => ({ value: account.id, label: account.name }))}
                value={lineField.value ?? ""}
                onValueChange={lineField.onChange}
                placeholder="Choose account…"
                searchPlaceholder="Search accounts…"
                emptyText="No accounts found."
                ariaInvalid={!!errors.lines?.[index]?.accountId}
              />
            )}
          />
          {errors.lines?.[index]?.accountId && <p className="field-error">{errors.lines[index].accountId?.message}</p>}
        </div>
        <div className="space-y-1">
          <Label className="text-xs" required>Tax</Label>
          <Controller
            control={control}
            name={`lines.${index}.taxCodeId`}
            render={({ field: lineField }) => (
              <Combobox
                size="sm"
                ariaLabel={`Line ${index + 1} tax code`}
                options={availableTaxCodes.map((tax) => ({ value: tax.id, label: tax.name }))}
                value={lineField.value ?? ""}
                onValueChange={lineField.onChange}
                placeholder="Choose tax…"
                searchPlaceholder="Search tax codes…"
                emptyText="No tax codes found."
              />
            )}
          />
        </div>
        <div className="space-y-1">
          <Label className="text-xs">Project</Label>
          <Controller
            control={control}
            name={`lines.${index}.projectId`}
            render={({ field: lineField }) => (
              <Combobox
                size="sm"
                ariaLabel={`Line ${index + 1} project`}
                options={projects.map((project) => ({ value: project.id, label: project.name }))}
                value={lineField.value ?? ""}
                onValueChange={lineField.onChange}
                allowClear
                clearLabel="No project"
                placeholder="No project"
                searchPlaceholder="Search projects…"
                emptyText="No projects found."
              />
            )}
          />
        </div>
        <div className="flex items-end gap-1"><div className="space-y-1"><Label className="text-xs" required>Amount incl. tax</Label><Input className="w-32 text-right tabular" inputMode="decimal" {...register(`lines.${index}.amount`)} aria-invalid={!!errors.lines?.[index]?.amount} />{errors.lines?.[index]?.amount && <p className="field-error">{errors.lines[index].amount?.message}</p>}</div><Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${index + 1}`} disabled={fields.length === 1} onClick={() => remove(index)}><Trash2 className="size-4" /></Button></div>
      </div>)}</div>
      {errors.lines?.root?.message && <p className="field-error">{errors.lines.root.message}</p>}
      <div className="mt-4 flex justify-end"><div className="min-w-64 border-t border-border pt-3 text-sm"><div className="flex justify-between gap-6"><span className="text-muted-foreground">Transaction total{currency !== baseCurrency ? ` (${currency}, converted to ${baseCurrency} at the stored rate)` : ""}</span><span className="money font-semibold">{formatMoney(totalMinor, currency)}</span></div></div></div>
    </section>
    <DocumentFormFooter cancelHref={transactionId ? `/b/${businessId}/banking/transactions/${transactionId}` : `/b/${businessId}/banking/accounts/${initial.bankAccountId}`}><div className="flex gap-2"><Button press permission={"save"} type="submit" variant="secondary" disabled={isSubmitting || !!initial.statementLineId} onClick={() => setIntent("draft")}>Save draft</Button><Button permission={["save", "post"]} type="submit" loading={isSubmitting} onClick={() => setIntent("post")}>Post transaction</Button></div></DocumentFormFooter>
  </form>;
}
