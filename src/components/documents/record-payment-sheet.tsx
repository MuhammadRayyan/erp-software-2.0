"use client";

import { hasRate } from "@/modules/currency/rates";
import { useCallback, useEffect, useRef, useState, type FormEvent } from "react";
import { DetourLink } from "@/components/detour-link";
import { withParams } from "@/lib/way-back";
import { useRouter } from "next/navigation";
import { CircleDollarSign, LoaderCircle } from "lucide-react";
import { toast } from "@/lib/toast";
import { HeldCheques } from "@/modules/banking/held-cheques";
import { Callout } from "@/components/ui/callout";
import { Button } from "@/components/ui/button";
import { FormField } from "@/components/ui/form-field";
import { Input } from "@/components/ui/input";
import { Select } from "@/components/ui/select";
import { SheetBody, SheetContent, SheetDescription, SheetFooter, SheetHeader, SheetRoot, SheetTitle } from "@/components/ui/sheet";
import { FormError } from "@/components/form-error";
import { fieldErrorId } from "@/lib/form-errors";
import { broadcastLiveRefresh } from "@/components/use-live-refresh";
import { formatMoney } from "@/core/format";
import { CashShort } from "@/modules/banking/cash-short";
import { safeParseMinorAmount } from "./settlement-allocation-math";
import { convertToBase, minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { DocumentCurrencyFields, type DocumentCurrencyFieldsHandle } from "@/modules/currency/document-currency-fields";
import { BankAmountField } from "@/modules/currency/bank-amount-field";
import { ClosedRestChoice, useAskToClose } from "./closed-rest-choice";
import { createReceiptAction } from "@/modules/receipts/actions";
import { createSupplierPaymentAction } from "@/modules/supplier-payments/actions";
import {
  getRecordPaymentContextAction,
  type RecordPaymentContext,
  type RecordPaymentKind,
} from "@/modules/settlement/record-payment-actions";
import { saveAnswer } from "@/lib/action-result";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";

type Values = {
  date: string;
  bankAccountId: string;
  amount: string;
  reference: string;
  exchangeRateToBase: string;
  exchangeRateDate: string;
  exchangeRateSource: string;
  bankAmount: string;
  closeAs: string;
};

const COPY = {
  receipt: {
    title: "Record receipt",
    action: "Post receipt",
    dateLabel: "Receipt date",
    bankLabel: "Paid into",
    bankAmountLabel: "Arrived in",
    party: "Customer",
    cheque: "It pays this invoice when it clears. Record a receipt only for other money.",
    success: "Receipt posted",
    pending: "Receipt submitted for approval",
    fullForm: (businessId: string, id: string) => `/b/${businessId}/sales/receipts/new?invoiceId=${id}`,
    view: (businessId: string, id: string) => `/b/${businessId}/sales/receipts/${id}`,
  },
  payment: {
    title: "Record payment",
    action: "Post payment",
    dateLabel: "Payment date",
    bankLabel: "Paid from",
    bankAmountLabel: "Taken from",
    party: "Supplier",
    cheque: "It pays this invoice when it clears. Record a payment only for other money.",
    success: "Payment posted",
    pending: "Payment submitted for approval",
    fullForm: (businessId: string, id: string) => `/b/${businessId}/purchases/payments/new?invoiceId=${id}`,
    view: (businessId: string, id: string) => `/b/${businessId}/purchases/payments/${id}`,
  },
} as const;

/**
 * Settle one open sales or purchase invoice without leaving the page: the
 * amount defaults to the open balance and the bank to the account used last (`startingAccount`).
 * Multi-document allocations stay on the full receipt/payment form.
 */
export function RecordPaymentSheet({
  businessId,
  kind,
  documentId,
  open,
  onOpenChange,
}: {
  businessId: string;
  kind: RecordPaymentKind;
  documentId: string;
  open: boolean;
  onOpenChange: (open: boolean) => void;
}) {
  const router = useRouter();
  const copy = COPY[kind];
  const [context, setContext] = useState<RecordPaymentContext | null>(null);
  const [loadError, setLoadError] = useState("");
  const [values, setValues] = useState<Values | null>(null);
  const [errors, setErrors] = useState<Partial<Record<keyof Values, string>>>({});
  const [serverError, setServerError] = useState("");
  const [submitting, setSubmitting] = useState(false);

  useEffect(() => {
    if (!open) return;
    let cancelled = false;
    setContext(null);
    setValues(null);
    setErrors({});
    setServerError("");
    setLoadError("");
    getRecordPaymentContextAction(businessId, kind, documentId).then((result) => {
      if (cancelled) return;
      if (!result.context) {
        setLoadError(result.error ?? "Could not load this document.");
        return;
      }
      const loaded = result.context;
      const foreign = loaded.currencyCode !== loaded.baseCurrencyCode;
      // What no cheque covers; with a cheque for all of it, nothing is typed for them.
      const uncovered = loaded.balanceMinor - loaded.cheques.reduce((sum, cheque) => sum + cheque.amountMinor, 0);
      setContext(loaded);
      setValues({
        date: loaded.today,
        bankAccountId: loaded.startAccountId,
        amount: uncovered > 0 ? minorToCurrencyInput(uncovered, loaded.minorUnit) : "",
        reference: "",
        exchangeRateToBase: foreign ? "" : "1",
        exchangeRateDate: foreign ? "" : loaded.today,
        exchangeRateSource: foreign ? "" : "Base",
        bankAmount: "",
        closeAs: "",
      });
    });
    return () => {
      cancelled = true;
    };
  }, [open, businessId, kind, documentId]);

  const update = useCallback(<K extends keyof Values>(field: K, value: Values[K]) => {
    setValues((current) => (current ? { ...current, [field]: value } : current));
    setErrors((current) => ({ ...current, [field]: undefined }));
  }, []);

  function validate(current: Values, loaded: RecordPaymentContext) {
    const next: Partial<Record<keyof Values, string>> = {};
    if (!current.date) next.date = "Choose a date.";
    if (!current.bankAccountId) next.bankAccountId = "Choose a bank or cash account.";
    try {
      const minor = parseCurrencyAmountToMinor(current.amount, loaded.minorUnit);
      if (minor <= 0) next.amount = "Enter an amount greater than zero.";
    } catch {
      next.amount = "Enter a valid amount.";
    }
    if (loaded.currencyCode !== loaded.baseCurrencyCode && !hasRate(current.exchangeRateToBase)) {
      next[loaded.bankAccounts.find((entry) => entry.id === current.bankAccountId)?.currencyCode ? "exchangeRateToBase" : "bankAmount"] = "Enter the exchange rate or the amount in the account.";
    }
    return next;
  }

  const amountMinor = context && values ? safeParseMinorAmount(values.amount, context.minorUnit) : 0;
  const unusedMinor = context ? Math.max(0, amountMinor - context.balanceMinor) : 0;
  const currencyFields = useRef<DocumentCurrencyFieldsHandle>(null);
  const { ask: askToClose, dialog: closeQuestion } = useAskToClose();
  const setRate = useCallback((rate: Pick<Values, "exchangeRateToBase" | "exchangeRateDate" | "exchangeRateSource">) => setValues((current) => (current ? { ...current, ...rate } : current)), []);
  // A little less than is due: what becomes of the rest?
  const restMinor = context && amountMinor > 0 ? Math.max(0, context.balanceMinor - amountMinor) : 0;
  const foreign = context ? context.currencyCode !== context.baseCurrencyCode : false;
  const account = context?.bankAccounts.find((entry) => entry.id === values?.bankAccountId);
  const asksBankAmount = foreign && Boolean(account) && !account?.currencyCode;
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (!context || !values) return;
    const validation = validate(values, context);
    setErrors(validation);
    const firstInvalid = (Object.keys(validation) as (keyof Values)[]).find((key) => validation[key]);
    if (firstInvalid) {
      document.getElementById(firstInvalid === "exchangeRateToBase" ? firstInvalid : `record-payment-${firstInvalid}`)?.focus();
      return;
    }
    if (await currencyFields.current?.confirmRate() === false) return;
    if (restMinor > 0 && values.closeAs && !(await askToClose({
      as: values.closeAs, number: context.documentNumber, amount: formatMoney(restMinor, context.currencyCode, context.minorUnit),
      baseMinor: foreign ? convertToBase(restMinor, context.minorUnit, context.baseMinorUnit, values.exchangeRateToBase) : restMinor,
    }))) return;
    setSubmitting(true);
    setServerError("");
    const shared = {
      bankAccountId: values.bankAccountId,
      date: values.date,
      amount: values.amount,
      reference: values.reference,
      currencyCode: context.currencyCode,
      exchangeRateToBase: values.exchangeRateToBase,
      exchangeRateDate: values.exchangeRateDate,
      exchangeRateSource: values.exchangeRateSource,
      bankAmount: asksBankAmount ? values.bankAmount : "",
      // More than is due stays unused with the customer or supplier.
      allocations: [{ invoiceId: context.documentId, amount: unusedMinor > 0 ? minorToCurrencyInput(context.balanceMinor, context.minorUnit) : values.amount }],
    };
    try {
      const result = kind === "receipt"
        ? await saveAnswer(createReceiptAction(businessId, { ...shared, customerId: context.partyId, invoiceId: context.documentId, closeAs: restMinor > 0 ? values.closeAs as "" | "bank_charge" | "write_off" : "" }, "stay"))
        : await saveAnswer(createSupplierPaymentAction(businessId, { ...shared, supplierId: context.partyId, purchaseInvoiceId: context.documentId, closeAs: restMinor > 0 ? values.closeAs as "" | "write_off" : "" }, "stay"));
      if (result.error || !result.saved) {
        setServerError(result.error ?? "Could not record this payment.");
        if (result.fieldErrors) {
          const mapped: Partial<Record<keyof Values, string>> = {};
          for (const [field, messages] of Object.entries(result.fieldErrors)) {
            if (field in values && messages?.[0]) mapped[field as keyof Values] = messages[0];
          }
          setErrors(mapped);
        }
        return;
      }
      const saved = result.saved;
      toast.success(`${saved.documentStatus === "pending_approval" ? copy.pending : copy.success}: ${saved.number}`, {
        action: { label: "View", onClick: () => router.push(copy.view(businessId, saved.id)) },
      });
      broadcastLiveRefresh();
      onOpenChange(false);
      router.refresh();
    } finally {
      setSubmitting(false);
    }
  }

  // A cash box in the document's own foreign currency holds that; one in the business's gives the value at the rate.
  const cashMinor = !context || !values ? null : !foreign || account?.currencyCode ? amountMinor
    : hasRate(values.exchangeRateToBase) ? convertToBase(amountMinor, context.minorUnit, context.baseMinorUnit, values.exchangeRateToBase) : null;

  return (
    <SheetRoot open={open} onOpenChange={(next) => !submitting && onOpenChange(next)}>
      <SheetContent aria-describedby={undefined}>
        <form className="flex h-full flex-col" onSubmit={submit} noValidate>
          <SheetHeader>
            <SheetTitle>{copy.title}</SheetTitle>
            <SheetDescription>
              {context ? `${context.documentNumber} · ${context.partyName}` : "Loading document…"}
            </SheetDescription>
          </SheetHeader>
          <SheetBody>
            {loadError ? <FormError message={loadError} /> : null}
            {!context || !values ? (
              !loadError && (
                <div className="flex items-center gap-2 text-sm text-muted-foreground" role="status">
                  <LoaderCircle className="size-4 animate-spin" /> Loading…
                </div>
              )
            ) : (
              <>
                <div className="rounded-lg border border-border bg-surface-muted px-3.5 py-3">
                  <p className="text-xs font-medium text-muted-foreground">{DOCUMENT_WORDS.balanceDue}</p>
                  <p className="tabular mt-0.5 text-lg font-semibold">
                    {formatMoney(context.balanceMinor, context.currencyCode, context.minorUnit)}
                  </p>
                </div>
                {context.cheques.length > 0 && (
                  <Callout tone="warning">
                    <HeldCheques cheques={context.cheques.length > 1 ? context.cheques : context.cheques.map((cheque) => ({ ...cheque, href: null }))} direction={kind === "receipt" ? "receivable" : "payable"} className="money" />
                    <p className="mt-1.5">{copy.cheque}</p>
                    {context.cheques.length === 1 && context.cheques[0].href && (
                      <Button asChild size="sm" className="mt-2.5"><DetourLink href={context.cheques[0].href}>Open the cheque</DetourLink></Button>
                    )}
                  </Callout>
                )}
                <FormField label="Amount" htmlFor="record-payment-amount" required error={errors.amount}
                  info={`Starts at the full amount still owed, less cheques for it. Enter less to record a partial ${kind}.`}>
                  <Input
                    id="record-payment-amount"
                    inputMode="decimal"
                    className="tabular"
                    value={values.amount}
                    onChange={(event) => update("amount", event.target.value)}
                    autoFocus={!context.cheques[0]?.href}
                  />
                  {unusedMinor > 0 && <p role="status" className="text-xs text-muted-foreground"><span className="money">{formatMoney(unusedMinor, context.currencyCode, context.minorUnit)}</span> more than is due. It stays unused with {context.partyName}.</p>}
                </FormField>
                {restMinor > 0 && <ClosedRestChoice side={kind === "receipt" ? "customer" : "supplier"} rest={`${formatMoney(restMinor, context.currencyCode, context.minorUnit)} left`} value={values.closeAs} onChange={(value) => update("closeAs", value)} />}
                <div className="grid gap-4 sm:grid-cols-2">
                  <FormField label={copy.dateLabel} htmlFor="record-payment-date" required error={errors.date}>
                    <Input id="record-payment-date" type="date" value={values.date}
                      onChange={(event) => update("date", event.target.value)} />
                  </FormField>
                  <FormField label={copy.bankLabel} htmlFor="record-payment-bankAccountId" required error={errors.bankAccountId}>
                    <Select searchable
                      id="record-payment-bankAccountId"
                      ariaLabel={copy.bankLabel}
                      ariaInvalid={errors.bankAccountId ? true : undefined}
                      ariaDescribedBy={errors.bankAccountId ? fieldErrorId("record-payment-bankAccountId") : undefined}
                      value={values.bankAccountId}
                      onValueChange={(value) => update("bankAccountId", value)}
                      options={context.bankAccounts.length === 0
                        ? [{ value: "", label: "No bank or cash accounts" }]
                        : context.bankAccounts.map((account) => ({ value: account.id, label: account.name }))}
                    />
                    <CashShort cash={context.cash} accountId={values.bankAccountId} name={account?.name} amountMinor={cashMinor} currency={account?.currencyCode ?? context.baseCurrencyCode} />
                  </FormField>
                </div>
                {foreign ? (
                  <div className="space-y-1.5">
                    <DocumentCurrencyFields
                      ref={currencyFields}
                      baseCurrencyCode={context.baseCurrencyCode}
                      currencies={[context.currency]}
                      rates={context.rates}
                      currencyCode={context.currencyCode}
                      exchangeRateToBase={values.exchangeRateToBase}
                      exchangeRateDate={values.exchangeRateDate}
                      exchangeRateSource={values.exchangeRateSource}
                      relevantDate={values.date}
                      hide={asksBankAmount ? { field: "record-payment-bankAmount", what: "all" } : undefined}
                      lockCurrency
                      bankRate
                      onChange={(field, value) => {
                        if (field !== "currencyCode") update(field, value);
                      }}
                    />
                    {asksBankAmount && <BankAmountField
                      id="record-payment-bankAmount"
                      label={`${copy.bankAmountLabel} ${account?.name}`}
                      baseCurrencyCode={context.baseCurrencyCode}
                      baseMinorUnit={context.baseMinorUnit}
                      currencyCode={context.currencyCode}
                      minorUnit={context.minorUnit}
                      amountMinor={amountMinor}
                      rate={values.exchangeRateToBase}
                      rateDate={values.exchangeRateDate}
                      date={values.date}
                      value={values.bankAmount}
                      error={errors.bankAmount}
                      onChange={(value) => update("bankAmount", value)}
                      onRate={setRate}
                    />}
                    {errors.exchangeRateToBase ? <FormError message={errors.exchangeRateToBase} /> : null}
                  </div>
                ) : null}
                <FormField label="Reference" htmlFor="record-payment-reference" info="Cheque or transfer number.">
                  <Input id="record-payment-reference" value={values.reference} maxLength={100}
                    onChange={(event) => update("reference", event.target.value)} />
                </FormField>
                {serverError ? <FormError message={serverError} /> : null}
              </>
            )}
          </SheetBody>
          <SheetFooter className="justify-between">
            <DetourLink
              href={withParams(copy.fullForm(businessId, documentId), values ? { amount: values.amount, currency: context?.currencyCode, rate: values.exchangeRateSource === "Typed" ? values.exchangeRateToBase : null, bankAmount: (asksBankAmount && values.bankAmount) || null, date: values.date, bankAccountId: values.bankAccountId || null, reference: values.reference || null } : {})}
              className="text-[13px] font-medium text-primary hover:underline"
            >
              Open full form
            </DetourLink>
            <div className="flex gap-2">
              <Button press type="button" variant="secondary" onClick={() => onOpenChange(false)} disabled={submitting}>Cancel</Button>
              <Button type="submit" disabled={!context} loading={submitting} className="gap-1.5">
                <CircleDollarSign className="size-4" />
                {copy.action}
              </Button>
            </div>
          </SheetFooter>
        </form>
        {closeQuestion}
      </SheetContent>
    </SheetRoot>
  );
}
