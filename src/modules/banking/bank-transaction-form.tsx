"use client";

import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";

import { useRef, useState } from "react";
import { zodResolver } from "@hookform/resolvers/zod";
import { Plus, Trash2 } from "lucide-react";
import { Controller, useFieldArray, useWatch } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { Button } from "@/components/ui/button";
import { Combobox } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { formatMoney, getCurrencyMinorUnit, minorToDecimalString } from "@/core/format";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { DocumentCurrencyFields, type DocumentCurrencyFieldsHandle, type DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { saveAnswer } from "@/lib/action-result";
import { saveBankTransactionAction } from "./actions";
import { bankTransactionInputSchema, type BankTransactionInput } from "./bank-transaction-input";
import { emirateLabels, emirates, isSelfAssessedVatCategory } from "@/modules/tax/uae-vat-config";
import { FormSelect } from "@/components/ui/select";
import { AskApprover } from "@/components/documents/ask-approver";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { MoneyKindSwitch, type MoneyKindChoice } from "@/components/documents/money-kind-switch";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, applyServerFieldErrors, focusFirstInvalidField } from "@/lib/form-errors";
import { Callout } from "@/components/ui/callout";
import { cn } from "@/lib/cn";
import { CashShort } from "./cash-short";
import { hasTaxedLine, OtherTaxDate } from "@/components/documents/other-tax-date";

const DIRECTION_OPTIONS = [
  { value: "money_out", label: "Money out" },
  { value: "money_in", label: "Money in" },
];
const SUPPLY_EMIRATE_OPTIONS = [
  { value: "", label: "Use business default" },
  ...emirates.map((emirate) => ({ value: emirate, label: emirateLabels[emirate] })),
];

/** What the lines come to; one that isn't an amount yet counts as nothing. */
const sumOf = (lines: readonly ({ amount?: string } | undefined)[], minorUnit: number) => lines.reduce((sum, line) => {
  try {
    return sum + parseCurrencyAmountToMinor(line?.amount ?? "0", minorUnit);
  } catch {
    return sum;
  }
}, 0);

export function BankTransactionForm({ businessId, transactionId, bankAccounts, cash, rates, counterAccounts, taxCodes, projects, approvalLimits, initial, currency: baseCurrency, other, posted = false, editLock }: {
  businessId: string; transactionId?: string;
  /** `transactionId` is posted: saving posts it again under its number. */
  posted?: boolean;
  /** What of it can't be changed any more (`bankTransactionEditLock`); a refusal says it itself. */
  editLock?: string | null;
  /** Base currency; amounts are entered in the selected bank account's currency. */
  currency: string;
  bankAccounts: { id: string; name: string; /** Null in the business's own currency. */ currencyCode: string | null }[];
  /** What is in each cash box (`cashInHand`). */
  cash: Record<string, number>;
  rates: DocumentRateOption[];
  counterAccounts: { id: string; name: string; type: string }[];
  taxCodes: { id: string; name: string; rateBasisPoints: number; direction: string; vatCategory: string | null }[];
  projects: { id: string; name: string }[];
  /** From which amount in the base currency the person needs someone else to post it (0: always; null: never). */
  approvalLimits: Record<BankTransactionInput["type"], number | null>;
  initial: BankTransactionInput;
  /** Opened as the "Other" of a new receipt or payment: money in or out is settled, and a name is asked for. */
  other?: { choice?: MoneyKindChoice; cancelHref: string };
}) {
  const [serverError, setServerError] = useState("");
  const [intent, setIntent] = useState<"draft" | "post">("post");
  const form = useSaveForm<BankTransactionInput>({ resolver: zodResolver(bankTransactionInputSchema), defaultValues: initial });
  const { register, control, handleSubmit, setError, setValue, formState: { errors, isSubmitting } } = form;
  const { fields, append, remove } = useFieldArray({ control, name: "lines" });
  const type = useWatch({ control, name: "type" });
  const watchedLines = useWatch({ control, name: "lines" });
  const selectedBankAccountId = useWatch({ control, name: "bankAccountId" });
  const currency = bankAccounts.find((account) => account.id === selectedBankAccountId)?.currencyCode ?? baseCurrency;
  const [date, taxDate, exchangeRateToBase, exchangeRateDate, exchangeRateSource] = useWatch({ control, name: ["date", "taxDate", "exchangeRateToBase", "exchangeRateDate", "exchangeRateSource"] });
  const minorUnit = getCurrencyMinorUnit(currency);
  const totalMinor = sumOf(watchedLines, minorUnit);
  // Made from a bank line, it has to be what the line is; once posted, a change frees the line.
  const fromLine = Boolean(initial.statementLineId) && !posted;
  const limit = fromLine ? null : approvalLimits[type];
  // The base value of a foreign amount is worked out by the server, which then refuses to post it.
  const needsApproval = reachesApprovalLimit(limit, currency === baseCurrency ? totalMinor : null);
  // The date the VAT is reported on only matters with a tax on a line, the emirate only with the standard rate.
  const taxed = hasTaxedLine(watchedLines, taxCodes);
  const asksEmirate = type === "money_in" && watchedLines.some((line) => taxCodes.find((tax) => tax.id === line?.taxCodeId)?.vatCategory === "standard");
  // A posted one keeps its rate; another account's currency, or VAT put on it, brings its own (`saveBankTransaction`).
  const openedCurrency = bankAccounts.find((account) => account.id === initial.bankAccountId)?.currencyCode ?? baseCurrency;
  const keepsRate = posted && currency === openedCurrency && taxed === hasTaxedLine(initial.lines, taxCodes);
  // One line says what the text above says; more of them can each say their own.
  const describeLines = watchedLines.length > 1 || watchedLines.some((line) => line?.description);
  const currencyFields = useRef<DocumentCurrencyFieldsHandle>(null);
  async function save(entered: BankTransactionInput) {
    const values = taxed ? entered : { ...entered, taxDate: "" };
    setServerError("");
    if (await currencyFields.current?.confirmRate() === false) return;
    const result = await saveAnswer(saveBankTransactionAction(businessId, transactionId ?? null, intent, values));
    if (result.fieldErrors) {
      const { lines: _lines, ...headerErrors } = result.fieldErrors;
      void _lines;
      applyServerFieldErrors(setError, headerErrors);
    }
    if (result.error) setServerError(result.error);
  }
  // What the money was most likely for comes first: costs for money out, income for money in.
  const likely = type === "money_in" ? "income" : "expense";
  const accountOptions = counterAccounts
    .toSorted((a, b) => Number(b.type === likely) - Number(a.type === likely));
  const defaultTax = taxCodes.find((tax) => tax.vatCategory === "out_of_scope")?.id ?? taxCodes[0]?.id ?? "";
  const availableTaxCodes = taxCodes.filter((tax) => [type === "money_in" ? "sales" : "purchases", "both"].includes(tax.direction) && !isSelfAssessedVatCategory(tax.vatCategory));
  const nameInput = <><Input id="contactName" aria-label="Name" {...register("contactName")} {...fieldErrorProps("contactName", errors.contactName)} /><FieldError name="contactName" message={errors.contactName?.message} /></>;
  return <form onSubmit={handleSubmit(save, focusFirstInvalidField)} className="space-y-5" noValidate>
    {fromLine && <Callout tone="info">This transaction matches a bank statement line, so its {other ? "" : "type and "}total can’t change.</Callout>}
    <UnfinishedBanner unfinished={form.unfinished} />
    {serverError ? <FormError message={serverError} /> : editLock && <Callout>{editLock}</Callout>}
    {other?.choice && (
      <MoneyKindSwitch
        choice={other.choice}
        typed={() => ({ ...form.getValues(), reference: form.getValues("reference") ?? "", amount: totalMinor > 0 ? minorToDecimalString(totalMinor, currency) : "", currency, rate: form.getValues("exchangeRateSource") === "Typed" ? form.getValues("exchangeRateToBase") : "" })}
        onSwitch={form.unfinished.forget}
      />
    )}
    <input type="hidden" {...register("statementLineId")} />
    <section className="form-section"><h2 className="text-base font-semibold">{other ? (type === "money_in" ? "Receipt details" : "Payment details") : "Transaction details"}</h2><div className="mt-5 grid gap-5 md:grid-cols-3">
      {other && <div className="space-y-1.5"><Label htmlFor="contactName">Name</Label>{nameInput}</div>}
      <div className="space-y-1.5">
        <Label htmlFor="bankAccountId" required>{type === "money_in" ? "Paid into" : "Paid from"}</Label>
        <Controller
          control={control}
          name="bankAccountId"
          render={({ field }) => (
            <Combobox ref={field.ref}
              id="bankAccountId"
              options={bankAccounts.map((account) => ({ value: account.id, label: account.currencyCode ? `${account.name} · ${account.currencyCode}` : account.name }))}
              value={field.value ?? ""}
              onValueChange={(next) => {
                field.onChange(next);
                const nextCurrency = bankAccounts.find((account) => account.id === next)?.currencyCode ?? baseCurrency;
                if (nextCurrency === currency) return;
                const own = posted && nextCurrency === openedCurrency;
                for (const name of ["exchangeRateToBase", "exchangeRateDate", "exchangeRateSource"] as const) setValue(name, own ? initial[name] ?? "" : "", { shouldDirty: true });
              }}
              placeholder="Choose account…"
              searchPlaceholder="Search accounts…"
              emptyText="No accounts found."
              ariaInvalid={!!errors.bankAccountId} ariaDescribedBy={errors.bankAccountId ? fieldErrorId("bankAccountId") : undefined}
            />
          )}
        />
        <FieldError name="bankAccountId" message={errors.bankAccountId?.message} />
        {type === "money_out" && <CashShort cash={cash} accountId={selectedBankAccountId} name={bankAccounts.find((account) => account.id === selectedBankAccountId)?.name} amountMinor={totalMinor} ownMinor={posted && initial.type === "money_out" && selectedBankAccountId === initial.bankAccountId ? sumOf(initial.lines, minorUnit) : 0} currency={currency} />}
      </div>
      {!other && <div className="space-y-1.5"><Label htmlFor="type" required>Type</Label><FormSelect control={control} name="type" id="type" ariaLabel="Type" options={DIRECTION_OPTIONS} /></div>}
      <div className="space-y-1.5"><Label htmlFor="date" required>Date</Label><Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} /><FieldError name="date" message={errors.date?.message} /></div>
      {currency !== baseCurrency && (
        <DocumentCurrencyFields
          ref={currencyFields}
          saved={Boolean(transactionId)}
          disabled={keepsRate}
          followsDate={posted}
          rateOnly
          baseCurrencyCode={baseCurrency}
          currencies={[]}
          rates={rates}
          currencyCode={currency}
          exchangeRateToBase={exchangeRateToBase ?? ""}
          exchangeRateDate={exchangeRateDate ?? ""}
          exchangeRateSource={exchangeRateSource ?? ""}
          relevantDate={(taxed && taxDate) || date}
          bankRate={!taxed}
          onChange={(field, value, byHand) => { if (field !== "currencyCode") setValue(field, value as never, { shouldDirty: byHand }); }}
        />
      )}
      {asksEmirate && <div className="space-y-1.5"><Label htmlFor="supplyEmirate">Emirate</Label><FormSelect control={control} name="supplyEmirate" id="supplyEmirate" ariaLabel="Emirate" options={SUPPLY_EMIRATE_OPTIONS} /></div>}
      {!other && <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["contactName"]} label="Name" contentClassName={FIELD_WIDTH.md}>{nameInput}</FormRevealField>}
      <FormRevealField className="col-span-full" control={control} setValue={setValue} names={["reference"]} label="Reference" contentClassName={FIELD_WIDTH.md}><Input id="reference" aria-label="Reference" {...register("reference")} {...fieldErrorProps("reference", errors.reference)} /><FieldError name="reference" message={errors.reference?.message} /></FormRevealField>
      <OtherTaxDate control={control as never} register={register as never} setValue={setValue as never} taxCodes={taxCodes} error={errors.taxDate} />
      <div className="space-y-1.5 md:col-span-2"><Label htmlFor="description" required>Description</Label><Input id="description" {...register("description")} {...fieldErrorProps("description", errors.description)} /><FieldError name="description" message={errors.description?.message} /></div>
    </div></section>
    <section className="form-section"><div className="flex items-start justify-between gap-4"><h2 className="text-base font-semibold">{type === "money_in" ? "Income lines" : "Expense lines"}</h2><Button press type="button" variant="secondary" size="sm" onClick={() => append({ accountId: "", taxCodeId: defaultTax, projectId: "", description: "", amount: minorToDecimalString(0, currency) })}><Plus className="size-4" /> Add line</Button></div>
      <div className="mt-4 space-y-3">{fields.map((field, index) => <div key={field.id} className={cn("grid gap-3 rounded-md border border-border bg-surface px-3 py-3", describeLines ? "md:grid-cols-[1.3fr_1.3fr_0.9fr_0.9fr_auto]" : "md:grid-cols-[1.3fr_0.9fr_0.9fr_auto]")}>
        {describeLines && <div className="space-y-1"><Label className="text-xs">Description</Label><Input aria-label={`Line ${index + 1} description`} {...register(`lines.${index}.description`)} aria-invalid={!!errors.lines?.[index]?.description} />{errors.lines?.[index]?.description && <p className="field-error">{errors.lines[index].description?.message}</p>}</div>}
        <div className="space-y-1">
          <Label className="text-xs" required>Account</Label>
          <Controller
            control={control}
            name={`lines.${index}.accountId`}
            render={({ field: lineField }) => (
              <Combobox
                size="sm"
                ariaLabel={`Line ${index + 1} account`}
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
        <div className="flex items-end gap-1 self-start"><div className="space-y-1"><Label className="text-xs" required>Amount incl. tax</Label><Input className="w-32 text-right tabular" inputMode="decimal" {...register(`lines.${index}.amount`)} aria-invalid={!!errors.lines?.[index]?.amount} />{errors.lines?.[index]?.amount && <p className="field-error">{errors.lines[index].amount?.message}</p>}</div><Button type="button" variant="ghost" size="icon" aria-label={`Remove line ${index + 1}`} disabled={fields.length === 1} onClick={() => remove(index)}><Trash2 className="size-4" /></Button></div>
      </div>)}</div>
      {errors.lines?.root?.message && <p className="field-error">{errors.lines.root.message}</p>}
      <div className="mt-4 flex justify-end"><div className="min-w-64 border-t border-border pt-3 text-sm"><div className="flex justify-between gap-6"><span className="text-muted-foreground">Total</span><span className="money font-semibold">{formatMoney(totalMinor, currency)}</span></div></div></div>
    </section>
    <DocumentFormFooter cancelHref={other ? other.cancelHref : transactionId ? `/b/${businessId}/banking/transactions/${transactionId}` : `/b/${businessId}/banking/accounts/${initial.bankAccountId}`}><div className="flex flex-wrap items-center justify-end gap-2">
      {needsApproval && <AskApprover />}
      {posted ? (
        <Button permission={["edit", "post"]} permissionModule="banking" type="submit" loading={isSubmitting} onClick={() => setIntent("post")}>Save changes</Button>
      ) : <>
        <Button press permission={"save"} permissionModule="banking" type="submit" variant={needsApproval ? "primary" : "secondary"} disabled={isSubmitting || fromLine} onClick={() => setIntent("draft")}>Save draft</Button>
        {!needsApproval && <Button permission={["save", "post"]} permissionModule="banking" type="submit" loading={isSubmitting} onClick={() => setIntent("post")}>{type === "money_in" ? "Post receipt" : "Post payment"}</Button>}
      </>}
    </div></DocumentFormFooter>
  </form>;
}
