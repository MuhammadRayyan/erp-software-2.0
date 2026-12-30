"use client";

import { HeldCheques } from "@/modules/banking/held-cheques";
import { CashShort } from "@/modules/banking/cash-short";
import { hasRate } from "@/modules/currency/rates";
import type { DocumentLink } from "@/lib/document-links";
import type { HeldMoneyField, MoneyLock } from "@/modules/settlement/settlement-edit-lock";
import { NoneYet } from "@/components/none-yet";
import { partyOptions } from "@/components/documents/party-options";
import { useEffect, useMemo, useRef, useState } from "react";
import { Controller, useWatch, type Resolver } from "react-hook-form";
import { useSaveForm } from "@/hooks/use-save-form";
import { saveAnswer } from "@/lib/action-result";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { AlertTriangle, CheckCheck, Coins, FileText, RotateCcw, Sparkles } from "lucide-react";
import { DetourLink } from "@/components/detour-link";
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
import { useActionPermission, useSubmitsForApproval } from "@/components/permissions-provider";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { cn } from "@/lib/cn";
import type { DocumentExtras, DocumentFormExtras } from "@/modules/documents/document-extras-input";
import { useDocumentFormExtras } from "@/modules/documents/use-document-form-extras";
import { convertToBase, minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import {
  DocumentCurrencyFields,
  type DocumentCurrencyFieldsHandle,
  type DocumentCurrencyOption,
  type DocumentRateOption,
} from "@/modules/currency/document-currency-fields";
import { MoneyKindSwitch, type MoneyKindChoice } from "./money-kind-switch";
import {
  allocateFifo,
  computeAllocationTotals,
  safeParseMinorAmount,
  type SettlementOpenDocument,
  compareOldestFirst,
} from "./settlement-allocation-math";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorProps, fieldErrorId, focusFirstInvalidField, refuseSave } from "@/lib/form-errors";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";

/** `currencyCode` is set for foreign-currency bank accounts, which only settle their own currency. */
type SettlementOption = { id: string; name: string; isActive?: boolean; currencyCode?: string | null };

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
  links?: readonly DocumentLink[];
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

/** Receipts and payments settle invoices and bills; a refund pays back what is left on receipts, payments and notes, an employee what is left of advances. */
export type SettlementFormKind = "customer_receipt" | "supplier_payment" | "customer_refund" | "supplier_refund" | "advance_repayment";

const CUSTOMER = {
  module: "sales",
  counterpartyFieldId: "customerId",
  counterpartyLabel: "Customer",
  counterpartyPlaceholder: "Choose a customer…",
  counterpartySearch: "Search customers…",
  counterpartyKind: "customer",
  chooseCounterparty: "Choose a customer",
} as const;
const SUPPLIER = {
  module: "purchases",
  counterpartyFieldId: "supplierId",
  counterpartyLabel: "Supplier",
  counterpartyPlaceholder: "Choose a supplier…",
  counterpartySearch: "Search suppliers…",
  counterpartyKind: "supplier",
  chooseCounterparty: "Choose a supplier",
} as const;
const EMPLOYEE = {
  module: "payroll",
  counterpartyFieldId: "employeeId",
  counterpartyLabel: "Employee",
  counterpartyPlaceholder: "Choose an employee…",
  counterpartySearch: "Search employees…",
  counterpartyKind: "employee",
  chooseCounterparty: "Choose an employee",
} as const;
const MONEY_IN = { bankLabel: "Paid into", amountLabel: "Amount received", totalLabel: "Total received" };
const MONEY_OUT = { bankLabel: "Paid from", amountLabel: "Amount paid", totalLabel: "Total paid" };
const REFUND = {
  sectionTitle: "Refund details",
  dateLabel: "Refund date",
  invalidDate: "Enter a valid refund date",
  submitLabel: "Post refund",
  docNumberHeader: "Number",
  docTotalHeader: "Amount",
  balanceHeader: DOCUMENT_WORDS.unused,
  allocationHeader: "Amount to refund",
};

type RefundCopy = {
  /** "AED 500.00 is more than Gulf Trading owes you." */
  tooMuch: (amount: string, party: string) => string;
  noCredit: (party: string, currencyCode: string) => string;
  /** The note that makes credit, and its form for this party. */
  remedy?: { note: string; href: (partyId: string) => string };
};

const COPY = {
  customer_receipt: {
    ...CUSTOMER,
    ...MONEY_IN,
    refund: undefined,
    sectionTitle: "Receipt details",
    dateLabel: "Receipt date",
    invalidDate: "Enter a valid receipt date",
    submitLabel: "Post receipt",
    allocSectionTitle: "Invoices",
    chooseCounterpartyHint: "Choose a customer to see their unpaid invoices.",
    advanceTitle: "No open invoices",
    advanceHint: "This customer has no open {currencyCode} invoices. The whole amount stays unused until there is one.",
    docNumberHeader: "Invoice #",
    docTotalHeader: "Invoice total",
    balanceHeader: DOCUMENT_WORDS.balanceDue,
    allocationHeader: DOCUMENT_WORDS.forThisInvoice,
    allocatedLabel: "Used on invoices",
    moneyTyped: "received",
    amountMissingFifo: "Enter the amount received first.",
  },
  supplier_payment: {
    ...SUPPLIER,
    ...MONEY_OUT,
    refund: undefined,
    sectionTitle: "Payment details",
    dateLabel: "Payment date",
    invalidDate: "Enter a valid payment date",
    submitLabel: "Post payment",
    allocSectionTitle: "Purchase invoices",
    chooseCounterpartyHint: "Choose a supplier to see their unpaid purchase invoices.",
    advanceTitle: "No open purchase invoices",
    advanceHint: "This supplier has no open {currencyCode} purchase invoices. The whole amount stays unused until there is one.",
    docNumberHeader: "Invoice #",
    docTotalHeader: "Invoice total",
    balanceHeader: DOCUMENT_WORDS.balanceDue,
    allocationHeader: DOCUMENT_WORDS.forThisInvoice,
    allocatedLabel: "Used on purchase invoices",
    moneyTyped: "paid",
    amountMissingFifo: "Enter the amount paid first.",
  },
  supplier_refund: {
    ...SUPPLIER,
    ...MONEY_IN,
    ...REFUND,
    allocSectionTitle: "What they owe you",
    chooseCounterpartyHint: "Choose a supplier to see what they owe you.",
    refund: {
      tooMuch: (amount, party) => `${amount} is more than ${party} owes you.`,
      noCredit: (party, currencyCode) => `${party} owes you nothing in ${currencyCode}.`,
      remedy: { note: "debit note", href: (partyId) => `/purchases/debit-notes/new?supplierId=${partyId}` },
    } satisfies RefundCopy as RefundCopy,
  },
  customer_refund: {
    ...CUSTOMER,
    ...MONEY_OUT,
    ...REFUND,
    allocSectionTitle: "Credit to pay back",
    chooseCounterpartyHint: "Choose a customer to see what you owe them.",
    refund: {
      tooMuch: (amount, party) => `${amount} is more than you owe ${party}.`,
      noCredit: (party, currencyCode) => `You owe ${party} nothing in ${currencyCode}.`,
      remedy: { note: "credit note", href: (partyId) => `/sales/credit-notes/new?customerId=${partyId}` },
    } satisfies RefundCopy as RefundCopy,
  },
  advance_repayment: {
    ...EMPLOYEE,
    ...MONEY_IN,
    ...REFUND,
    sectionTitle: "Receipt details",
    dateLabel: "Receipt date",
    invalidDate: "Enter a valid receipt date",
    submitLabel: "Post receipt",
    allocSectionTitle: "Advances to pay back",
    chooseCounterpartyHint: "Choose an employee to see their advances.",
    balanceHeader: "Left",
    allocationHeader: "Paid back",
    refund: {
      tooMuch: (amount, party) => `${amount} is more than ${party} owes you.`,
      noCredit: (party) => `${party} has no advance to pay back.`,
    } satisfies RefundCopy as RefundCopy,
  },
} as const;

export interface SettlementAllocationFormProps {
  kind: SettlementFormKind;
  /** The row of kinds above a new one; none when the person may record only this kind. */
  choice?: MoneyKindChoice;
  businessId: string;
  currency: string;
  counterparties: SettlementOption[];
  documents: SettlementOpenDocument[];
  bankAccounts: SettlementOption[];
  /** Of money out: what is in each cash box (`cashInHand`). */
  cash?: Record<string, number>;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SettlementFormValues;
  /** Set when a recorded one is edited: a posted one keeps its currency and exchange rate. */
  editing?: { posted: boolean; /** Paid back already, so not unused any more. */ refundedMinor?: number; /** What of it can't be changed any more (`moneyEditLock`): those fields are grey. */ lock?: MoneyLock | null };
  formExtras?: DocumentFormExtras;
  cancelHref: string;
  onSubmitAction: (payload: SettlementSubmitPayload) => Promise<SettlementSubmitResult>;
}

/** Read-only rather than disabled: its value is saved with the rest. */
const HELD_FIELD = "bg-surface-muted";
const UUID_REGEX = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
const DATE_REGEX = /^\d{4}-\d{2}-\d{2}$/;

const settlementResolver =
  (kind: SettlementFormKind, currencies: DocumentCurrencyOption[]): Resolver<SettlementFormValues> =>
  async (values) => {
    const errors: Record<string, { type: string; message: string }> = {};

    if (!values.counterpartyId || !UUID_REGEX.test(values.counterpartyId)) {
      errors.counterpartyId = {
        type: "validate",
        message: COPY[kind].chooseCounterparty,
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
        message: COPY[kind].invalidDate,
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

/** One party's documents in one currency, oldest first. */
const documentsOf = (documents: SettlementOpenDocument[], partyId: string, currencyCode: string) =>
  documents
    .filter((doc) => doc.counterpartyId === partyId && doc.currencyCode === currencyCode)
    .sort(compareOldestFirst);

export function SettlementAllocationForm({
  kind,
  choice,
  businessId,
  currency,
  counterparties,
  documents,
  bankAccounts,
  cash,
  currencies,
  rates,
  initial,
  editing,
  formExtras,
  cancelHref,
  onSubmitAction,
}: SettlementAllocationFormProps) {
  const copy = COPY[kind];
  // A refund takes the whole amount from the credits (a repayment from the advances): the amount and the lines always say the same.
  const { refund } = copy;
  const canPost = useActionPermission("post", copy.module);
  // Payroll is in the base currency and has no approval queue.
  const isPayroll = copy.module === "payroll";
  const mustSubmitForApproval = useSubmitsForApproval(canPost) && !isPayroll;
  const [counterpartyList, setCounterpartyList] = useState(counterparties);
  useEffect(() => {
    setCounterpartyList(counterparties);
  }, [counterparties]);
  const [refusal, setRefusal] = useState<{ message: string; links?: readonly DocumentLink[] } | null>(null);
  const setServerError = (message: string, links?: readonly DocumentLink[]) => setRefusal(message ? { message, links } : null);

  const extras = useDocumentFormExtras(formExtras);
  const form = useSaveForm<SettlementFormValues>({
    resolver: settlementResolver(kind, currencies),
    // Validate on submit, then live as the user corrects fields. Blur validation
    // inserted error text that shifted the Save button mid-click.
    mode: "onSubmit",
    reValidateMode: "onChange",
    defaultValues: initial,
  }, { beside: extras.beside });

  const {
    register,
    control,
    handleSubmit,
    setError,
    setValue,
    formState: { errors, isSubmitted, isSubmitting },
  } = form;

  const counterpartyId = useWatch({ control, name: "counterpartyId" }) || "";
  const watchedAmount = useWatch({ control, name: "amount" }) || "";
  const currencyCode = useWatch({ control, name: "currencyCode" }) || currency;
  const exchangeRateToBase = useWatch({ control, name: "exchangeRateToBase" }) || "";
  const exchangeRateDate = useWatch({ control, name: "exchangeRateDate" }) || "";
  const exchangeRateSource = useWatch({ control, name: "exchangeRateSource" }) || "";
  const currencyFields = useRef<DocumentCurrencyFieldsHandle>(null);
  const settlementDate = useWatch({ control, name: "date" }) || "";
  const rawWatchedAllocations = useWatch({ control, name: "allocations" });
  const watchedAllocations = useMemo(() => rawWatchedAllocations ?? {}, [rawWatchedAllocations]);

  const activeCurrencyOption = currencies.find((c) => c.code === currencyCode);
  const minorUnit = activeCurrencyOption?.minorUnit ?? 2;

  const counterpartyOptions = useMemo<ComboboxOption[]>(() => {
    if (!refund) {
      const owing = new Set(documents.map((doc) => doc.counterpartyId));
      return partyOptions(counterpartyList, (id) => owing.has(id));
    }
    // Whoever has credit comes first, with the amount beside the name.
    const credit = new Map<string, Map<string, { minor: number; minorUnit: number }>>();
    for (const doc of documents) {
      const byCurrency = credit.get(doc.counterpartyId) ?? new Map();
      byCurrency.set(doc.currencyCode, { minor: (byCurrency.get(doc.currencyCode)?.minor ?? 0) + doc.balanceMinor, minorUnit: doc.minorUnit });
      credit.set(doc.counterpartyId, byCurrency);
    }
    const options = counterpartyList.map((c) => ({
      value: c.id,
      label: c.name,
      badge: [...(credit.get(c.id) ?? [])].filter(([, { minor }]) => minor > 0).map(([code, { minor, minorUnit }]) => formatMoney(minor, code, minorUnit)).join(" + ") || undefined,
    }));
    return [...options.filter((option) => option.badge), ...options.filter((option) => !option.badge)];
  }, [counterpartyList, documents, refund]);

  // Accounts in the business's own currency settle any currency, a foreign one only its own: choosing it sets the currency. A posted one keeps its currency.
  const bankOptions = useMemo<ComboboxOption[]>(
    () => bankAccounts
      .filter((a) => !editing?.posted || !a.currencyCode || a.currencyCode === currencyCode)
      .map((a) => ({ value: a.id, label: a.currencyCode ? `${a.name} · ${a.currencyCode}` : a.name })),
    [bankAccounts, currencyCode, editing?.posted],
  );
  const selectedBankAccountId = useWatch({ control, name: "bankAccountId" });
  const accountCurrency = (id: string) => bankAccounts.find((a) => a.id === id)?.currencyCode ?? null;
  /** The currency before a foreign account was chosen. */
  const currencyBefore = useRef(currency);

  const refundedMinor = editing?.refundedMinor ?? 0;
  const holds = (field: HeldMoneyField) => Boolean(editing?.lock?.held.includes(field));
  const heldAmount = holds("amount");
  const heldLines = holds("lines");
  const filteredDocuments = useMemo(() => documentsOf(documents, counterpartyId, currencyCode), [counterpartyId, documents, currencyCode]);

  const { totalAmountMinor, totalAllocatedMinor, unallocatedMinor, isOverAllocated } = useMemo(
    () => computeAllocationTotals(watchedAmount, watchedAllocations, filteredDocuments, minorUnit, refundedMinor),
    [watchedAmount, watchedAllocations, filteredDocuments, minorUnit, refundedMinor],
  );
  const counterpartyName = counterpartyList.find((c) => c.id === counterpartyId)?.name ?? "";
  const totalCreditMinor = filteredDocuments.reduce((sum, doc) => sum + doc.balanceMinor, 0);
  const isRefundRefused = Boolean(refund && counterpartyId) && (
    totalAmountMinor > totalCreditMinor
    || filteredDocuments.some((doc) => safeParseMinorAmount(watchedAllocations[doc.id], doc.minorUnit) > doc.balanceMinor)
  );
  const cannotSave = isOverAllocated || isRefundRefused;

  /** The invoices, and what was paid back already, take more than there is. */
  const tooMuchText = (usedMinor: number, amountMinor: number) => `The invoices ${refundedMinor > 0 ? "and refunds " : ""}take ${formatMoney(usedMinor + refundedMinor, currencyCode, minorUnit)}, more than the ${formatMoney(amountMinor, currencyCode, minorUnit)} ${copy.refund ? "" : copy.moneyTyped}.`;

  /** An amount as the chosen account pays it; null until there is a rate for it. */
  function inAccountCurrency(amount: string) {
    const minor = safeParseMinorAmount(amount, minorUnit);
    if ((accountCurrency(selectedBankAccountId) ?? currency) === currencyCode) return minor;
    return hasRate(exchangeRateToBase) ? convertToBase(minor, minorUnit, currencies.find((c) => c.code === currency)?.minorUnit ?? 2, exchangeRateToBase) : null;
  }

  /** The amount of a refund, taken from the oldest credits first. */
  function spreadRefund(amount: string, credits = filteredDocuments) {
    setValue("allocations", allocateFifo(credits, safeParseMinorAmount(amount, credits[0]?.minorUnit ?? minorUnit)), { shouldDirty: true });
  }

  /** A refund's amount is what its lines take. */
  function sumRefund(docId: string, typed: string) {
    const sum = computeAllocationTotals("", { ...form.getValues("allocations"), [docId]: typed }, filteredDocuments, minorUnit).totalAllocatedMinor;
    setValue("amount", sum > 0 ? minorToCurrencyInput(sum, minorUnit) : "", { shouldValidate: isSubmitted, shouldDirty: true });
  }

  function handleCounterpartyChange(newId: string) {
    setValue("counterpartyId", newId, { shouldValidate: true, shouldDirty: true });
    setValue("allocations", {}, { shouldDirty: true });

    const openForCounterparty = documents.filter((doc) => doc.counterpartyId === newId);
    // Their documents may be in another currency than the one chosen now.
    const targetCode = editing?.posted || accountCurrency(selectedBankAccountId) || openForCounterparty.some((doc) => doc.currencyCode === currencyCode)
      ? currencyCode
      : openForCounterparty[0]?.currencyCode ?? currencyCode;
    if (refund) spreadRefund(watchedAmount, documentsOf(documents, newId, targetCode));
    if (targetCode !== currencyCode) switchCurrency(targetCode);
  }

  function switchCurrency(code: string) {
    setValue("currencyCode", code, { shouldDirty: true });
    setValue("exchangeRateToBase", code === currency ? "1" : "");
    setValue("exchangeRateDate", code === currency ? settlementDate : "");
    setValue("exchangeRateSource", code === currency ? "Base" : "");
  }

  function handleBankAccountChange(id: string) {
    const [from, to] = [accountCurrency(selectedBankAccountId), accountCurrency(id)];
    setValue("bankAccountId", id, { shouldValidate: isSubmitted, shouldDirty: true });
    if (to && !from) currencyBefore.current = currencyCode;
    const code = to ?? (from ? currencyBefore.current : currencyCode);
    if (editing?.posted || code === currencyCode) return;
    startLinesIn(code);
    switchCurrency(code);
  }

  /** Another currency has other invoices or credits. */
  function startLinesIn(code: string) {
    setValue("allocations", {}, { shouldDirty: true });
    if (refund) spreadRefund(watchedAmount, documentsOf(documents, counterpartyId, code));
  }

  function handlePayFull(doc: SettlementOpenDocument) {
    const fullStr = minorToCurrencyInput(doc.balanceMinor, doc.minorUnit);
    setValue(`allocations.${doc.id}`, fullStr, { shouldDirty: true });

    if (totalAmountMinor === 0) {
      setValue("amount", fullStr, { shouldValidate: true, shouldDirty: true });
    }
  }

  function handleAutoAllocateFifo() {
    if (copy.refund) return;
    if (totalAmountMinor <= 0) {
      setError("amount", { message: copy.amountMissingFifo });
      return;
    }

    const nextAllocations = allocateFifo(filteredDocuments, totalAmountMinor - refundedMinor, currencyCode);
    setValue("allocations", nextAllocations, { shouldDirty: true });
  }

  function handlePayAllDocuments() {
    const totalOpenMinor = filteredDocuments.reduce((sum, doc) => sum + doc.balanceMinor, 0);
    if (totalOpenMinor <= 0) return;

    const nextAllocations: Record<string, string> = {};
    for (const doc of filteredDocuments) {
      nextAllocations[doc.id] = minorToCurrencyInput(doc.balanceMinor, doc.minorUnit);
    }

    // An amount that was typed is what came in or went out: it is spread over them instead.
    if (totalAmountMinor > 0) return handleAutoAllocateFifo();

    setValue("allocations", nextAllocations, { shouldDirty: true });
    setValue("amount", minorToCurrencyInput(totalOpenMinor + refundedMinor, minorUnit), {
      shouldValidate: true,
      shouldDirty: true,
    });
  }

  function handleClearAllocations() {
    setValue("allocations", {}, { shouldDirty: true });
  }

  async function submit(values: SettlementFormValues) {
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
      refundedMinor,
    );
    if (!copy.refund && currentTotals.isOverAllocated) {
      setServerError(
        tooMuchText(currentTotals.totalAllocatedMinor, currentTotals.totalAmountMinor),
      );
      return;
    }

    if (await currencyFields.current?.confirmRate() === false) return;
    const result = await saveAnswer(onSubmitAction({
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
    }));

    if (result.fieldErrors) {
      for (const [field, messages] of Object.entries(result.fieldErrors)) {
        if (!messages?.[0]) continue;
        if (field === "customerId" || field === "supplierId" || field === "partyId") {
          setError("counterpartyId", { message: messages[0] });
        } else if (field in values) {
          setError(field as keyof SettlementFormValues, { message: messages[0] });
        }
      }
    }
    if (result.error) setServerError(result.error, result.links);
    // Saved, for a form that opens the next page itself; the others were redirected (see `useSaveForm`).
    return !result.error && !result.fieldErrors;
  }

  const today = getBusinessTodayIso();

  return (
    <>
    <form onSubmit={handleSubmit(submit, focusFirstInvalidField)} className="space-y-6 pb-8" noValidate>
      <UnfinishedBanner unfinished={form.unfinished} />
      {refusal && <FormError message={refusal.message} links={refusal.links} />}
      {choice && (
        <MoneyKindSwitch
          choice={choice}
          typed={() => {
            const { currencyCode, description, ...values } = form.getValues();
            // An employee's receipt has no description: one typed before waits in the address.
            return { ...values, currency: currencyCode, rate: values.exchangeRateSource === "Typed" ? values.exchangeRateToBase : "", description: isPayroll ? undefined : description };
          }}
          onSwitch={form.unfinished.forget}
        />
      )}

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
                  disabled={holds("party")}
                  onValueChange={handleCounterpartyChange}
                  placeholder={copy.counterpartyPlaceholder}
                  searchPlaceholder={copy.counterpartySearch}
                  noneYet={<NoneYet kind={copy.counterpartyKind} add={kind === "customer_receipt" || kind === "supplier_payment"} />}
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
                  disabled={holds("account")}
                  options={bankOptions}
                  value={field.value ?? ""}
                  onValueChange={handleBankAccountChange}
                  placeholder="Choose bank or cash…"
                  searchPlaceholder="Search bank accounts…"
                  emptyText="No accounts found."
                  ariaInvalid={!!errors.bankAccountId} ariaDescribedBy={errors.bankAccountId ? fieldErrorId("bankAccountId") : undefined}
                />
              )}
            />
            <FieldError name="bankAccountId" message={errors.bankAccountId?.message} />
            {cash && <CashShort cash={cash} accountId={selectedBankAccountId} name={bankAccounts.find((a) => a.id === selectedBankAccountId)?.name} amountMinor={inAccountCurrency(watchedAmount)} ownMinor={editing?.posted && selectedBankAccountId === initial.bankAccountId ? inAccountCurrency(initial.amount) ?? 0 : 0} currency={accountCurrency(selectedBankAccountId) ?? currency} />}
          </div>

          {!isPayroll && <DocumentCurrencyFields
            ref={currencyFields}
            saved={Boolean(editing)}
            baseCurrencyCode={currency}
            currencies={currencies}
            rates={rates}
            currencyCode={currencyCode}
            exchangeRateToBase={exchangeRateToBase}
            exchangeRateDate={exchangeRateDate}
            exchangeRateSource={exchangeRateSource}
            relevantDate={settlementDate}
            disabled={editing?.posted}
            bankRate
            onChange={(field, val, byHand) => {
              if (field === "currencyCode" && val !== currencyCode) {
                startLinesIn(val);
                const own = accountCurrency(selectedBankAccountId);
                if (own && own !== val) setValue("bankAccountId", (bankAccounts.find((a) => a.currencyCode === val) ?? bankAccounts.find((a) => !a.currencyCode))?.id ?? "", { shouldDirty: true });
              }
              setValue(field, val, { shouldDirty: byHand });
            }}
          />}

          <div className="space-y-1.5">
            <Label htmlFor="date" required>{copy.dateLabel}</Label>
            <Input id="date" type="date" readOnly={holds("date")} className={cn(holds("date") && HELD_FIELD)} {...register("date")} {...fieldErrorProps("date", errors.date)} />
            <FieldError name="date" message={errors.date?.message} />
          </div>

          <div className="space-y-1.5">
            <Label htmlFor="amount" required>
              {copy.amountLabel} ({currencyCode})
            </Label>
            <Input
              id="amount"
              type="number"
              readOnly={heldAmount}
              className={cn("money text-right font-medium text-base tabular-nums", heldAmount && HELD_FIELD)}
              {...register("amount", { onChange: (event) => { if (refund) spreadRefund(event.target.value); } })}
              {...fieldErrorProps("amount", errors.amount)}
            />
            <FieldError name="amount" message={errors.amount?.message} />
          </div>

          <div className="space-y-1.5">
            <div className="mb-0.5 flex items-center gap-1.5">
              <Label htmlFor="reference">Reference</Label>
              <InfoTip label="About reference">Cheque or transfer number.</InfoTip>
            </div>
            <Input id="reference" {...register("reference")} />
          </div>

          {extras.headerFields}

          {!isPayroll && <FormRevealField control={form.control} setValue={form.setValue} names={["description"]} label="Description" className="md:col-span-2" contentClassName={FIELD_WIDTH.lg}>
            <Input id="description" aria-label="Description" {...register("description")} />
          </FormRevealField>}
        </div>
      </section>

      <section className="form-section pb-4">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div>
            <h2 className="text-base font-semibold flex items-center gap-2">
              <FileText className="size-4 text-primary" /> {copy.allocSectionTitle}
            </h2>
          </div>

          {!refund && counterpartyId && filteredDocuments.length > 0 && !heldLines && (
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
              {!heldAmount && <Button press
                type="button"
                variant="secondary"
                size="sm"
                onClick={handlePayAllDocuments}
                className="text-xs"
              >
                <CheckCheck className="size-3.5 text-success" /> Pay all open
              </Button>}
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
        ) : refund && filteredDocuments.length === 0 ? (
          <Callout tone="warning" icon={Coins} className="mt-4">
            {refund.noCredit(counterpartyName, currencyCode)}
            {refund.remedy && <>{" "}<DetourLink back="cancel" href={`/b/${businessId}${refund.remedy.href(counterpartyId)}`} className="font-medium text-primary hover:underline">Make a {refund.remedy.note}</DetourLink> first.</>}
          </Callout>
        ) : !refund && filteredDocuments.length === 0 ? (
          <Callout tone="warning" icon={Coins} className="mt-4">
            <h4 className="font-semibold">{copy.advanceTitle}</h4>
            <p className="mt-0.5 text-xs text-muted-foreground">
              {copy.advanceHint.replace("{currencyCode}", currencyCode)}
            </p>
          </Callout>
        ) : (
          <div className="mt-4 overflow-x-auto rounded-lg border border-border">
            <table className="data-table sm:min-w-table-lg">
              <thead>
                <tr>
                  <th>{copy.docNumberHeader}</th>
                  <th className="max-sm:hidden">Date</th>
                  {!refund && <th className="max-sm:hidden">Due date</th>}
                  <th className="col-numeric max-sm:hidden">{copy.docTotalHeader}</th>
                  <th className="col-numeric">{copy.balanceHeader}</th>
                  <th className="col-numeric w-32 sm:w-44">{copy.allocationHeader}</th>
                  {!refund && !heldLines && <th className="text-center! w-24 max-sm:hidden">Action</th>}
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
                        <span className="font-medium tabular text-primary sm:whitespace-nowrap">
                          {doc.documentNumber}
                        </span>
                        {doc.note && <span className="block text-xs text-muted-foreground max-sm:[overflow-wrap:anywhere] sm:whitespace-nowrap">{doc.note}</span>}
                        <HeldCheques cheques={doc.cheques} direction={copy.module === "sales" ? "receivable" : "payable"} back="resume" className="money text-xs text-warning max-sm:[overflow-wrap:anywhere] sm:whitespace-nowrap" />
                      </td>
                      <td className="text-xs text-muted-foreground whitespace-nowrap max-sm:hidden">
                        {formatDate(doc.invoiceDate)}
                      </td>
                      {!refund && (
                        <td className="text-xs whitespace-nowrap max-sm:hidden">
                          {formatDate(doc.dueDate)}
                          {isOverdue && (
                            <Badge tone="danger" className="ml-2 text-[10px] py-0 px-1">
                              Overdue
                            </Badge>
                          )}
                        </td>
                      )}
                      <td className="col-numeric money text-xs max-sm:hidden">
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
                              readOnly={heldLines}
                              aria-label={`${copy.allocationHeader}: ${doc.documentNumber}`}
                              className={`money text-right h-8 text-sm tabular-nums max-sm:min-w-28 max-sm:px-2 ${heldLines ? HELD_FIELD : ""} ${
                                isLineOverAllocated
                                  ? "border-danger ring-1 ring-danger/30 text-danger font-semibold"
                                  : ""
                              }`}
                              value={field.value ?? ""}
                              onChange={(e) => {
                                field.onChange(e.target.value);
                                if (refund) sumRefund(doc.id, e.target.value);
                              }}
                              onBlur={field.onBlur}
                            />
                          )}
                        />
                        {isLineOverAllocated && refund && (
                          <p className="mt-1.5 text-[11px] text-danger">Only {formatMoney(doc.balanceMinor, doc.currencyCode, doc.minorUnit)} is left.</p>
                        )}
                        {isLineOverAllocated && !refund && (
                          <div className="mt-1.5 text-[11px] text-danger flex flex-col items-end gap-1">
                            <span>
                              More than is due by{" "}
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
                                if (!heldAmount && totalAmountMinor < currentAllocMinor) {
                                  setValue("amount", currentAllocStr, {
                                    shouldValidate: true,
                                    shouldDirty: true,
                                  });
                                }
                              }}
                            >
                              Pay the balance due and leave the rest unused
                            </button>
                          </div>
                        )}
                      </td>
                      {!refund && !heldLines && <td className="text-center max-sm:hidden">
                        <Button press
                          type="button"
                          variant="ghost"
                          size="sm"
                          className="h-8 px-2 text-xs font-normal hover:bg-primary/10 hover:text-primary"
                          onClick={() => handlePayFull(doc)}
                        >
                          Pay full
                        </Button>
                      </td>}
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}

        {!refund && counterpartyId && (
          <div className="mt-4 grid gap-3 sm:auto-cols-fr sm:grid-flow-col rounded-lg border border-border bg-surface-muted/40 p-4 text-sm">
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
            {refundedMinor > 0 && (
              <div>
                <span className="text-xs text-muted-foreground block">Refunded</span>
                <span className="money text-base font-semibold tabular-nums">{formatMoney(refundedMinor, currencyCode, minorUnit)}</span>
              </div>
            )}
            <div>
              <span className="text-xs text-muted-foreground block">
                {DOCUMENT_WORDS.unused}
              </span>
              <span className="money text-base font-semibold tabular-nums">
                {formatMoney(unallocatedMinor, currencyCode, minorUnit)}
              </span>
            </div>
          </div>
        )}

        {refund && counterpartyId && filteredDocuments.length > 0 && totalAmountMinor > totalCreditMinor && (
          <Callout tone="danger" icon={AlertTriangle} role="alert" className="mt-3">
            {refund.tooMuch(formatMoney(totalAmountMinor, currencyCode, minorUnit), counterpartyName)}
            {refund.remedy && <>{" "}<DetourLink back="cancel" href={`/b/${businessId}${refund.remedy.href(counterpartyId)}`} className="font-medium text-primary hover:underline">Make a {refund.remedy.note}</DetourLink> for the rest first.</>}
          </Callout>
        )}
        {!refund && isOverAllocated && (
          <Callout tone="danger" icon={AlertTriangle} role="alert" className="mt-3 text-xs">
            {tooMuchText(totalAllocatedMinor, totalAmountMinor)}
          </Callout>
        )}
      </section>

      <DocumentFormFooter cancelHref={cancelHref}>
        {editing ? (
          <Button permission={editing.posted ? ["edit", "post"] : "edit"} permissionModule={copy.module} type="submit" disabled={cannotSave} loading={isSubmitting}>
            Save changes
          </Button>
        ) : mustSubmitForApproval ? (
          <Button
            permission="create"
            permissionModule={copy.module}
            type="submit"
            disabled={cannotSave}
            loading={isSubmitting}
          >
            Submit for approval
          </Button>
        ) : (
          <Button
            permission={["create", "post"]}
            permissionModule={copy.module}
            type="button"
            disabled={cannotSave}
            loading={isSubmitting}
            onClick={handleSubmit(submit, focusFirstInvalidField)}
          >
            {copy.submitLabel}
          </Button>
        )}
      </DocumentFormFooter>
    </form>
    </>
  );
}
