"use client";

import { useEffect, useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import { Controller, useWatch, type Resolver } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { DraftRecoveryBanner } from "@/components/documents/draft-recovery-banner";
import { useFormDraftRecovery } from "@/hooks/use-form-draft-recovery";
import { AlertTriangle, CheckCheck, Coins, FileText, RotateCcw, Sparkles } from "lucide-react";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import { Combobox, type ComboboxOption } from "@/components/ui/combobox";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { FormRevealField } from "@/components/ui/reveal-field";
import { InfoTip } from "@/components/ui/info-tip";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { FormError } from "@/components/form-error";
import { useActionPermission, useApprovalPolicy } from "@/components/permissions-provider";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { compareNamesNumeric } from "@/lib/compare-text";
import { useUnsavedChanges } from "@/hooks/use-unsaved-changes";
import type { DocumentExtras, DocumentFormExtras } from "@/modules/documents/document-extras-input";
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import {
  DocumentCurrencyFields,
  type DocumentCurrencyOption,
  type DocumentRateOption,
} from "@/modules/currency/document-currency-fields";
import {
  allocateFifo,
  computeAllocationTotals,
  safeParseMinorAmount,
  type SettlementOpenDocument,
} from "./settlement-allocation-math";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";

/** `currencyCode` is set for foreign-currency bank accounts, which only settle their own currency. */
type SettlementOption = { id: string; name: string; currencyCode?: string | null };

export type SettlementFormValues = {
  counterpartyId: string;
  bankAccountId: string;
  date: string;
  amount: string;
  reference: string;
  description: string;
  currencyCode: string;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: string;
  allocations: Record<string, string>;
};

type SettlementSubmitResult = {
  error?: string;
  fieldErrors?: Record<string, string[]>;
};

export type SettlementSubmitPayload = {
  counterpartyId: string;
  bankAccountId: string;
  date: string;
  amount: string;
  reference: string;
  description: string;
  currencyCode: string;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: string;
  allocations: { invoiceId: string; amount: string }[];
} & DocumentExtras;

export interface SettlementAllocationFormProps {
  direction: "receipt" | "payment";
  businessId: string;
  currency: string;
  counterparties: SettlementOption[];
  documents: SettlementOpenDocument[];
  bankAccounts: SettlementOption[];
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SettlementFormValues;
  /** Set when a recorded one is edited: a posted one keeps its currency and exchange rate. */
  editing?: { posted: boolean };
  formExtras?: DocumentFormExtras;
  cancelHref: string;
  /** Session draft key for a new, empty form; null/undefined turns draft recovery off. */
  draftStorageKey?: string | null;
  onSubmitAction: (
    payload: SettlementSubmitPayload,
    afterSave?: "view" | "new",
  ) => Promise<SettlementSubmitResult>;
}

const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const settlementResolver =
  (direction: "receipt" | "payment", currencies: DocumentCurrencyOption[]): Resolver<SettlementFormValues> =>
  async (values) => {
    const errors: Record<string, { type: string; message: string }> = {};

    if (!values.counterpartyId || !UUID_REGEX.test(values.counterpartyId)) {
      errors.counterpartyId = {
        type: "validate",
        message: direction === "receipt" ? "Choose a customer" : "Choose a supplier",
      };
    }

    if (!values.bankAccountId || values.bankAccountId.trim().length === 0) {
      errors.bankAccountId = {
        type: "required",
        message: "Choose a bank or cash account",
      };
    }

    if (!values.date || !DATE_REGEX.test(values.date)) {
      errors.date = {
        type: "validate",
        message: direction === "receipt" ? "Enter a valid receipt date" : "Enter a valid payment date",
      };
    }

    const amountTrimmed = (values.amount ?? "").trim();
    const activeMinorUnit = currencies.find((c) => c.code === values.currencyCode)?.minorUnit ?? 2;
    if (!amountTrimmed) {
      errors.amount = {
        type: "validate",
        message: "Amount must be greater than zero",
      };
    } else {
      try {
        const minor = parseCurrencyAmountToMinor(amountTrimmed, activeMinorUnit, "Amount");
        if (minor <= 0) {
          errors.amount = {
            type: "validate",
            message: "Amount must be greater than zero",
          };
        }
      } catch (err) {
        errors.amount = {
          type: "validate",
          message: err instanceof Error ? err.message : "Enter a valid amount",
        };
      }
    }

    if (Object.keys(errors).length > 0) {
      return { values: {} as Record<string, never>, errors };
    }

    return { values, errors: {} };
  };

export function SettlementAllocationForm({
  direction,
  currency,
  counterparties,
  documents,
  bankAccounts,
  currencies,
  rates,
  initial,
  editing,
  formExtras,
  cancelHref,
  draftStorageKey,
  onSubmitAction,
}: SettlementAllocationFormProps) {
  const router = useRouter();
  const isReceipt = direction === "receipt";
  const { requiresApproval } = useApprovalPolicy();
  const canPost = useActionPermission("post");
  const mustSubmitForApproval = requiresApproval || !canPost;
  const [counterpartyList, setCounterpartyList] = useState(counterparties);
  useEffect(() => {
    setCounterpartyList(counterparties);
  }, [counterparties]);
  const [serverError, setServerError] = useState("");

  const copy = useMemo(
    () =>
      isReceipt
        ? {
            counterpartyFieldId: "customerId",
            counterpartyLabel: "Customer",
            counterpartyPlaceholder: "Choose a customer…",
            counterpartySearch: "Search customers…",
            counterpartyEmpty: "No customers found.",
            sectionTitle: "Receipt details",
            bankLabel: "Paid into",
            dateLabel: "Receipt date",
            amountLabel: "Amount received",
            allocSectionTitle: "Invoices",
            chooseCounterpartyHint: "Choose a customer to see their unpaid invoices.",
            advanceTitle: "No open invoices",
            advanceHint:
              "This customer has no open {currencyCode} invoices. The whole amount stays on the receipt as customer credit.",
            docNumberHeader: "Invoice #",
            docTotalHeader: "Invoice total",
            entityNoun: "invoices",
            surplusNotice: "as customer credit.",
            totalLabel: "Total received",
            allocatedLabel: "Allocated to invoices",
            surplusTitle: "Customer credit",
            surplusBadge: "Unallocated",
            capLabel: "Pay the balance and keep the rest as credit",
            exceedsLinePrefix: "Exceeds balance by",
            exceedsHeaderNotice: "amount received",
            submitLabel: "Post receipt",
            amountMissingFifo: "Enter the amount received first.",
          }
        : {
            counterpartyFieldId: "supplierId",
            counterpartyLabel: "Supplier",
            counterpartyPlaceholder: "Choose a supplier…",
            counterpartySearch: "Search suppliers…",
            counterpartyEmpty: "No suppliers found.",
            sectionTitle: "Payment details",
            bankLabel: "Paid from",
            dateLabel: "Payment date",
            amountLabel: "Amount paid",
            allocSectionTitle: "Bills",
            chooseCounterpartyHint: "Choose a supplier to see their unpaid bills.",
            advanceTitle: "No open bills",
            advanceHint:
              "This supplier has no open {currencyCode} bills. The whole amount stays on the payment as supplier credit.",
            docNumberHeader: "Bill #",
            docTotalHeader: "Bill total",
            entityNoun: "bills",
            surplusNotice: "as supplier credit.",
            totalLabel: "Total paid",
            allocatedLabel: "Allocated to bills",
            surplusTitle: "Supplier credit",
            surplusBadge: "Unallocated",
            capLabel: "Pay the balance and keep the rest as credit",
            exceedsLinePrefix: "Exceeds balance by",
            exceedsHeaderNotice: "amount paid",
            submitLabel: "Post payment",
            amountMissingFifo: "Enter the amount paid first.",
          },
    [isReceipt],
  );

  const form = useSaveForm<SettlementFormValues>({
    resolver: settlementResolver(direction, currencies),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  });

  const {
    register,
    control,
    handleSubmit,
    setError,
    setValue,
    formState: { errors, isSubmitting, isDirty, isSubmitSuccessful },
  } = form;
  const extras = useDocumentFormExtras(formExtras);
  useUnsavedChanges((isDirty || extras.dirty) && !isSubmitSuccessful, { draftKept: Boolean(draftStorageKey) });
  const draftRecovery = useFormDraftRecovery({
    storageKey: draftStorageKey ?? "erp-draft:disabled",
    enabled: Boolean(draftStorageKey),
    watch: form.watch,
    reset: form.reset,
    isDirty,
    isSubmitSuccessful,
  });

  const counterpartyId = useWatch({ control, name: "counterpartyId" }) || "";
  const watchedAmount = useWatch({ control, name: "amount" }) || "";
  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const settlementDate = useWatch({ control, name: "date" }) || "";
  const rawWatchedAllocations = useWatch({ control, name: "allocations" });
  const watchedAllocations = useMemo(() => rawWatchedAllocations ?? {}, [rawWatchedAllocations]);

  const activeCurrencyOption = currencies.find((c) => c.code === currencyCode);
  const minorUnit = activeCurrencyOption?.minorUnit ?? 2;
  const amountStep = minorUnit === 0 ? "1" : `0.${"0".repeat(minorUnit - 1)}1`;

  const counterpartyOptions = useMemo<ComboboxOption[]>(
    () => counterpartyList.map((c) => ({ value: c.id, label: c.name })),
    [counterpartyList],
  );

  // Base-currency accounts settle any currency; a foreign-currency account only its own.
  const bankOptions = useMemo<ComboboxOption[]>(
    () => bankAccounts
      .filter((a) => !a.currencyCode || a.currencyCode === currencyCode)
      .map((a) => ({ value: a.id, label: a.currencyCode ? `${a.name} · ${a.currencyCode}` : a.name })),
    [bankAccounts, currencyCode],
  );
  const selectedBankAccountId = useWatch({ control, name: "bankAccountId" });
  useEffect(() => {
    if (selectedBankAccountId && !bankOptions.some((option) => option.value === selectedBankAccountId)) {
      setValue("bankAccountId", bankOptions[0]?.value ?? "", { shouldDirty: true });
    }
  }, [bankOptions, selectedBankAccountId, setValue]);

  const filteredDocuments = useMemo(
    () =>
      documents
        .filter((doc) => doc.counterpartyId === counterpartyId && doc.currencyCode === currencyCode)
        // Oldest first, as "Pay oldest first" allocates.
        .sort((a, b) => a.invoiceDate.localeCompare(b.invoiceDate) || compareNamesNumeric(a.documentNumber, b.documentNumber)),
    [counterpartyId, documents, currencyCode],
  );

  const { totalAmountMinor, totalAllocatedMinor, unallocatedMinor, isOverAllocated } = useMemo(
    () => computeAllocationTotals(watchedAmount, watchedAllocations, filteredDocuments, minorUnit),
    [watchedAmount, watchedAllocations, filteredDocuments, minorUnit],
  );

  function handleCounterpartyChange(newId: string) {
    setValue("counterpartyId", newId, { shouldValidate: true, shouldDirty: true });
    setValue("allocations", {}, { shouldDirty: true });

    const openForCounterparty = documents.filter((doc) => doc.counterpartyId === newId);
    if (!editing?.posted && openForCounterparty.length > 0 && openForCounterparty[0]?.currencyCode) {
      const targetCode = openForCounterparty[0].currencyCode;
      setValue("currencyCode", targetCode);
      setValue("exchangeRateToBase", targetCode === currency ? "1" : "");
      setValue("exchangeRateDate", targetCode === currency ? settlementDate : "");
      setValue("exchangeRateSource", targetCode === currency ? "Base" : "");
    }
  }

  function handlePayFull(doc: SettlementOpenDocument) {
    const fullStr = minorToCurrencyInput(doc.balanceMinor, doc.minorUnit);
    setValue(`allocations.${doc.id}`, fullStr, { shouldDirty: true });

    if (totalAmountMinor === 0) {
      setValue("amount", fullStr, { shouldValidate: true, shouldDirty: true });
    }
  }

  function handleAutoAllocateFifo() {
    if (totalAmountMinor <= 0) {
      setError("amount", { message: copy.amountMissingFifo });
      return;
    }

    const nextAllocations = allocateFifo(filteredDocuments, totalAmountMinor, currencyCode);
    setValue("allocations", nextAllocations, { shouldDirty: true });
  }

  function handlePayAllDocuments() {
    const totalOpenMinor = filteredDocuments.reduce((sum, doc) => sum + doc.balanceMinor, 0);
    if (totalOpenMinor <= 0) return;

    const nextAllocations: Record<string, string> = {};
    for (const doc of filteredDocuments) {
      nextAllocations[doc.id] = minorToCurrencyInput(doc.balanceMinor, doc.minorUnit);
    }

    setValue("allocations", nextAllocations, { shouldDirty: true });
    setValue("amount", minorToCurrencyInput(totalOpenMinor, minorUnit), {
      shouldValidate: true,
      shouldDirty: true,
    });
  }

  function handleClearAllocations() {
    setValue("allocations", {}, { shouldDirty: true });
  }

  async function submit(values: SettlementFormValues, afterSave: "view" | "new" = "view") {
    setServerError("");
    const missing = extras.missingRequired();
    if (missing) return refuseSave(setError, setServerError, `"${missing}" is required.`);

    const finalAllocations: { invoiceId: string; amount: string }[] = [];
    for (const [docId, amtStr] of Object.entries(values.allocations ?? {})) {
      if (!amtStr || !amtStr.trim()) continue;
      const doc = filteredDocuments.find((item) => item.id === docId);
      if (!doc) continue;
      const docMinorUnit = doc.minorUnit ?? minorUnit;
      try {
        const minor = parseCurrencyAmountToMinor(amtStr, docMinorUnit, "Allocation");
        if (minor > 0) {
          finalAllocations.push({ invoiceId: docId, amount: amtStr.trim() });
        }
      } catch (err) {
        setServerError(err instanceof Error ? err.message : "Invalid allocation amount");
        return;
      }
    }

    const currentTotals = computeAllocationTotals(
      values.amount,
      values.allocations,
      filteredDocuments,
      minorUnit,
    );
    if (currentTotals.totalAllocatedMinor > currentTotals.totalAmountMinor) {
      setServerError(
        `Allocated total (${formatMoney(currentTotals.totalAllocatedMinor, currencyCode, minorUnit)}) exceeds ${copy.exceedsHeaderNotice} (${formatMoney(currentTotals.totalAmountMinor, currencyCode, minorUnit)}).`,
      );
      return;
    }

    draftRecovery.clearDraft();
    const result = await onSubmitAction({
      counterpartyId: values.counterpartyId,
      bankAccountId: values.bankAccountId,
      date: values.date,
      amount: values.amount,
      reference: values.reference,
      description: values.description,
      currencyCode: values.currencyCode,
      exchangeRateToBase: values.exchangeRateToBase,
      exchangeRateDate: values.exchangeRateDate,
      exchangeRateSource: values.exchangeRateSource,
      allocations: finalAllocations,
      ...extras.payload(),
    }, afterSave);

    if (result.fieldErrors) {
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        if (!messages?.[0]) continue;
        if (field === "customerId" || field === "supplierId") {
          setError("counterpartyId", { message: messages[0] });
        } else if (field in values) {
          setError(field as keyof SettlementFormValues, { message: messages[0] });
        }
      }
    }
    if (result.error) setServerError(result.error);
    if (result.error || result.fieldErrors) draftRecovery.preserveDraft(values);
  }

  const today = getBusinessTodayIso();

  return (
    <>
    <form onSubmit={handleSubmit((v) => submit(v, "view"), focusFirstInvalidField)} className="space-y-6 pb-8" noValidate>
      <DraftRecoveryBanner
        hasDraft={draftRecovery.hasDraft}
        savedAt={draftRecovery.savedAt}
        onRestore={draftRecovery.restoreDraft}
        onDiscard={draftRecovery.discardDraft}
      />
      {serverError && <FormError message={serverError} />}

      <section className="form-section border-b border-border pb-7">
        <h2 className="text-base font-semibold">{copy.sectionTitle}</h2>

        <div className="mt-5 grid gap-5 md:grid-cols-2">
          <div className="space-y-1.5">
            <Label htmlFor={copy.counterpartyFieldId} required>{copy.counterpartyLabel}</Label>
            <Controller
              control={control}
              name="counterpartyId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id={copy.counterpartyFieldId}
                  options={counterpartyOptions}
                  value={field.value ?? ""}
                  onValueChange={handleCounterpartyChange}
                  placeholder={copy.counterpartyPlaceholder}
                  searchPlaceholder={copy.counterpartySearch}
                  emptyText={copy.counterpartyEmpty}
                  allowClear
                  ariaInvalid={!!errors.counterpartyId} ariaDescribedBy={errors.counterpartyId ? fieldErrorId("counterpartyId") : undefined}
                />
              )}
            />
            <FieldError name="counterpartyId" message={errors.counterpartyId?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="bankAccountId" required>{copy.bankLabel}</Label>
            <Controller
              control={control}
              name="bankAccountId"
              render={({ field }) => (
                <Combobox ref={field.ref}
                  id="bankAccountId"
                  options={bankOptions}
                  value={field.value ?? ""}
                  onValueChange={(next) => field.onChange(next)}
                  placeholder="Choose bank or cash…"
                  searchPlaceholder="Search bank accounts…"
                  emptyText="No accounts found."
                  ariaInvalid={!!errors.bankAccountId} ariaDescribedBy={errors.bankAccountId ? fieldErrorId("bankAccountId") : undefined}
                />
              )}
            />
            <FieldError name="bankAccountId" message={errors.bankAccountId?.message} />
          </div>

          <DocumentCurrencyFields
            baseCurrencyCode={currency}
            currencies={currencies}
            rates={rates}
            currencyCode={currencyCode}
            exchangeRateToBase={exchangeRateToBase}
            exchangeRateDate={exchangeRateDate}
            exchangeRateSource={exchangeRateSource}
            relevantDate={settlementDate}
            disabled={editing?.posted}
            onChange={(field, val) => {
              if (field === "currencyCode" && val !== currencyCode) {
                setValue("allocations", {}, { shouldDirty: true });
              }
              setValue(field, val, { shouldDirty: true });
            }}
          />

          <div className="space-y-1.5">
            <Label htmlFor="date" required>{copy.dateLabel}</Label>
            <Input id="date" type="date" {...register("date")} {...fieldErrorProps("date", errors.date)} />
            <FieldError name="date" message={errors.date?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="amount" required>
              {copy.amountLabel} ({currencyCode})
            </Label>
            <Input
              id="amount"
              type="number"
              min={amountStep}
              step={amountStep}
              className="money text-right font-medium text-base tabular-nums"
              {...register("amount")}
              {...fieldErrorProps("amount", errors.amount)}
            />
            <FieldError name="amount" message={errors.amount?.message} />
            {unallocatedMinor > 0 && totalAllocatedMinor > 0 && (
              <p className="text-xs font-medium text-success">
                Includes {formatMoney(unallocatedMinor, currencyCode, minorUnit)} {copy.surplusNotice}
              </p>
            )}
          </div>

          <div className="space-y-1.5">
            <div className="flex items-center gap-1.5">
              <Label htmlFor="reference">Reference</Label>
              <InfoTip label="About reference">Cheque or transfer number.</InfoTip>
            </div>
            <Input id="reference" {...register("reference")} />
          </div>

          {extras.headerFields}

          <FormRevealField control={form.control} setValue={form.setValue} names={["description"]} label="Description" className="md:col-span-2" contentClassName={FIELD_WIDTH.lg}>
            <Input id="description" aria-label="Description" {...register("description")} />
          </FormRevealField>
        </div>
      </section>

      <section className="form-section pb-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <FileText className="size-4 text-primary" /> {copy.allocSectionTitle}
            </h2>
          </div>

          {counterpartyId && filteredDocuments.length > 0 && (
            <div className="flex flex-wrap items-center gap-2">
              <Button
                type="button"
                variant="secondary"
                size="sm"
                onClick={handleAutoAllocateFifo}
                className="text-xs"
              >
                <Sparkles className="size-3.5 text-warning" /> Pay oldest first
              </Button>
              <Button press
                type="button"
                variant="secondary"
                size="sm"
                onClick={handlePayAllDocuments}
                className="text-xs"
              >
                <CheckCheck className="size-3.5 text-success" /> Pay all open
              </Button>
              <Button
                type="button"
                variant="ghost"
                size="sm"
                onClick={handleClearAllocations}
                className="text-xs text-muted-foreground"
              >
                <RotateCcw className="size-3" /> Clear
              </Button>
            </div>
          )}
        </div>

        {!counterpartyId ? (
          <div className="mt-4 rounded-md border border-dashed border-border bg-surface-muted/30 p-6 text-center text-sm text-muted-foreground">
            {copy.chooseCounterpartyHint}
          </div>
        ) : filteredDocuments.length === 0 ? (
          <Callout tone="warning" icon={Coins} className="mt-4">
            <h4 className="font-semibold">{copy.advanceTitle}</h4>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {copy.advanceHint.replace("{currencyCode}", currencyCode)}
            </p>
          </Callout>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-lg border border-border">
            <table className="data-table min-w-table-lg">
              <thead>
                <tr>
                  <th>{copy.docNumberHeader}</th>
                  <th>Date</th>
                  <th>Due date</th>
                  <th className="col-numeric">{copy.docTotalHeader}</th>
                  <th className="col-numeric">Open balance</th>
                  <th className="col-numeric w-44">Allocate amount</th>
                  <th className="text-center! w-24">Action</th>
                </tr>
              </thead>
              <tbody>
                {filteredDocuments.map((doc) => {
                  const currentAllocStr = watchedAllocations[doc.id] || "";
                  const isOverdue = doc.dueDate && doc.dueDate < today;
                  const currentAllocMinor = safeParseMinorAmount(currentAllocStr, doc.minorUnit);
                  const isLineOverAllocated = currentAllocMinor > doc.balanceMinor;

                  return (
                    <tr key={doc.id}>
                      <td>
                        <span className="font-medium tabular text-primary whitespace-nowrap">
                          {doc.documentNumber}
                        </span>
                        {doc.note && <span className="block text-xs text-muted-foreground whitespace-nowrap">{doc.note}</span>}
                      </td>
                      <td className="text-xs text-muted-foreground whitespace-nowrap">
                        {formatDate(doc.invoiceDate)}
                      </td>
                      <td className="text-xs whitespace-nowrap">
                        {formatDate(doc.dueDate)}
                        {isOverdue && (
                          <Badge tone="danger" className="ml-2 text-[10px] py-0 px-1">
                            Overdue
                          </Badge>
                        )}
                      </td>
                      <td className="col-numeric money text-xs">
                        {formatMoney(doc.totalMinor, doc.currencyCode, doc.minorUnit)}
                      </td>
                      <td className="col-numeric money font-medium">
                        {formatMoney(doc.balanceMinor, doc.currencyCode, doc.minorUnit)}
                      </td>
                      <td className="text-right">
                        <Controller
                          control={control}
                          name={`allocations.${doc.id}`}
                          render={({ field }) => (
                            <Input ref={field.ref}
                              type="number"
                              step={doc.minorUnit === 0 ? "1" : `0.${"0".repeat(doc.minorUnit - 1)}1`}
                              min="0"
                              aria-label={`Allocate amount for ${doc.documentNumber}`}
                              className={`money text-right h-8 text-sm tabular-nums ${
                                isLineOverAllocated
                                  ? "border-danger ring-1 ring-danger/30 text-danger font-semibold"
                                  : ""
                              }`}
                              value={field.value ?? ""}
                              onChange={(e) => field.onChange(e.target.value)}
                              onBlur={field.onBlur}
                            />
                          )}
                        />
                        {isLineOverAllocated && (
                          <div className="mt-1.5 text-[11px] text-danger flex flex-col items-end gap-1">
                            <span>
                              {copy.exceedsLinePrefix}{" "}
                              {formatMoney(
                                currentAllocMinor - doc.balanceMinor,
                                doc.currencyCode,
                                doc.minorUnit,
                              )}
                            </span>
                            <button
                              type="button"
                              className="text-[11px] font-semibold text-primary underline hover:text-primary/80 transition-colors"
                              onClick={() => {
                                setValue(
                                  `allocations.${doc.id}`,
                                  minorToCurrencyInput(doc.balanceMinor, doc.minorUnit),
                                  { shouldDirty: true },
                                );
                                if (totalAmountMinor < currentAllocMinor) {
                                  setValue("amount", currentAllocStr, {
                                    shouldValidate: true,
                                    shouldDirty: true,
                                  });
                                }
                              }}
                            >
                              {copy.capLabel}
                            </button>
                          </div>
                        )}
                      </td>
                      <td className="text-center">
                        <Button press
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-xs font-normal hover:bg-primary/10 hover:text-primary"
                          onClick={() => handlePayFull(doc)}
                        >
                          Pay full
                        </Button>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {counterpartyId && (
          <div className="mt-4 grid gap-3 sm:grid-cols-3 rounded-lg border border-border bg-surface-muted/40 p-4 text-sm">
            <div>
              <span className="text-xs text-muted-foreground block">{copy.totalLabel}</span>
              <span className="money text-base font-semibold tabular-nums">
                {formatMoney(totalAmountMinor, currencyCode, minorUnit)}
              </span>
            </div>
            <div>
              <span className="text-xs text-muted-foreground block">{copy.allocatedLabel}</span>
              <span
                className={`money text-base font-semibold tabular-nums ${
                  isOverAllocated ? "text-danger" : ""
                }`}
              >
                {formatMoney(totalAllocatedMinor, currencyCode, minorUnit)}
              </span>
            </div>
            <div>
              <span className="text-xs text-muted-foreground block">
                {unallocatedMinor > 0 ? copy.surplusTitle : "Unallocated balance"}
              </span>
              <div className="flex items-center gap-2 mt-0.5">
                <span className="money text-base font-semibold text-success tabular-nums">
                  {formatMoney(unallocatedMinor, currencyCode, minorUnit)}
                </span>
                {unallocatedMinor > 0 && (
                  <Badge tone="success" className="text-[10px]">
                    {copy.surplusBadge}
                  </Badge>
                )}
              </div>
            </div>
          </div>
        )}

        {isOverAllocated && (
          <Callout tone="danger" icon={AlertTriangle} role="alert" className="mt-3 text-xs">
            The total allocated across {copy.entityNoun} (
            {formatMoney(totalAllocatedMinor, currencyCode, minorUnit)}) exceeds the{" "}
            {copy.exceedsHeaderNotice} ({formatMoney(totalAmountMinor, currencyCode, minorUnit)}).
          </Callout>
        )}
      </section>

      <DocumentFormFooter onCancel={() => router.push(cancelHref)}>
        {editing ? (
          <Button permission={editing.posted ? ["edit", "post"] : "edit"} type="submit" disabled={isOverAllocated} loading={isSubmitting}>
            Save changes
          </Button>
        ) : mustSubmitForApproval ? (
          <Button
            permission="create"
            type="submit"
            disabled={isOverAllocated}
            loading={isSubmitting}
          >
            Submit for approval
          </Button>
        ) : (
          <Button
            permission={["create", "post"]}
            type="button"
            disabled={isOverAllocated}
            loading={isSubmitting}
            onClick={handleSubmit((v) => submit(v), focusFirstInvalidField)}
          >
            {copy.submitLabel}
          </Button>
        )}
      </DocumentFormFooter>
    </form>
    </>
  );
}
