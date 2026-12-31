"use client";

import { NoneYet } from "@/components/none-yet";
import { useMemo, useState } from "react";
import { UnfinishedBanner } from "@/components/unfinished-banner";
import { useQuestion } from "@/hooks/use-question";
import { useUnfinished } from "@/hooks/use-unfinished";
import { useOpenSaved } from "@/hooks/use-way-back";
import { saveAnswer } from "@/lib/action-result";
import { recordNotice } from "@/lib/saved-notice";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { Label } from "@/components/ui/label";
import { Select } from "@/components/ui/select";
import { FIELD_WIDTH } from "@/components/ui/form-field";
import { RevealField } from "@/components/ui/reveal-field";
import { FormError } from "@/components/form-error";
import { FieldError } from "@/components/ui/field-error";
import { fieldErrorId, fieldErrorProps, focusFirstInvalidField } from "@/lib/form-errors";
import { DocumentFormFooter } from "@/components/document-form-footer";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { createPdcAction, updatePdcAction } from "./pdc-actions";
import type { PdcDirection } from "./pdc-input";

export interface ChequeFormInvoice {
  id: string;
  number: string;
  direction: PdcDirection;
  partyId: string;
  currencyCode: string;
  balanceMinor: number;
}

export interface ChequeFormValues {
  /** Of an edited cheque (`recordVersion`). */
  version?: string;
  /** Chosen on the "Register cheque" button; a cheque keeps it. */
  direction: PdcDirection;
  partyId: string;
  bankAccountId?: string;
  invoiceId?: string;
  amount?: string;
  chequeNumber?: string;
  issueDate?: string;
  maturityDate?: string;
  notes?: string;
}

export function ChequeForm({
  businessId,
  currency,
  bankAccounts,
  customers,
  suppliers,
  invoices,
  initial,
  pdcId,
}: {
  businessId: string;
  /** The business's own. */
  currency: string;
  bankAccounts: { id: string; name: string; /** Null in the business's own currency. */ currencyCode: string | null }[];
  customers: { id: string; name: string }[];
  suppliers: { id: string; name: string }[];
  invoices: ChequeFormInvoice[];
  initial: ChequeFormValues;
  /** Set when editing an existing held cheque. */
  pdcId?: string;
}) {
  const openSaved = useOpenSaved();
  const { confirmed, question } = useQuestion();
  const today = getBusinessTodayIso();
  const [partyId, setPartyId] = useState(initial.partyId);
  const [bankAccountId, setBankAccountId] = useState(initial.bankAccountId ?? "");
  const [invoiceId, setInvoiceId] = useState(initial.invoiceId ?? "");
  const [amount, setAmount] = useState(initial.amount ?? "");
  const [chequeNumber, setChequeNumber] = useState(initial.chequeNumber ?? "");
  const [issueDate, setIssueDate] = useState(initial.issueDate ?? today);
  const [maturityDate, setMaturityDate] = useState(initial.maturityDate ?? today);
  const [notes, setNotes] = useState(initial.notes ?? "");
  const [showInvoice, setShowInvoice] = useState(Boolean(initial.invoiceId));
  const [showNotes, setShowNotes] = useState(Boolean(initial.notes));
  const [submitting, setSubmitting] = useState(false);
  const [error, setError] = useState("");
  const [fieldErrors, setFieldErrors] = useState<Record<string, string[] | undefined>>({});
  const fieldError = (name: string) => <FieldError name={name} message={fieldErrors[name]?.[0]} />;

  const typed = { partyId, bankAccountId, invoiceId, amount, chequeNumber, issueDate, maturityDate, notes };
  const [opened] = useState(typed);
  const [saved, setSaved] = useState(false);
  const unfinished = useUnfinished({
    dirty: !saved && JSON.stringify(typed) !== JSON.stringify(opened),
    values: typed,
    restore: (values) => {
      setPartyId(values.partyId);
      setBankAccountId(values.bankAccountId);
      setInvoiceId(values.invoiceId);
      setAmount(values.amount);
      setChequeNumber(values.chequeNumber);
      setIssueDate(values.issueDate);
      setMaturityDate(values.maturityDate);
      setNotes(values.notes);
      setShowInvoice(Boolean(values.invoiceId));
      setShowNotes(Boolean(values.notes));
    },
  });

  const { direction } = initial;
  const bankCurrency = bankAccounts.find((a) => a.id === bankAccountId)?.currencyCode ?? currency;
  const isReceivable = direction === "receivable";
  const partyField = isReceivable ? "customerId" : "supplierId";
  const parties = isReceivable ? customers : suppliers;
  const partyInvoices = useMemo(
    () => invoices.filter((i) => i.direction === direction && i.partyId === partyId && i.currencyCode === bankCurrency),
    [invoices, direction, partyId, bankCurrency],
  );

  async function submit(e: React.FormEvent) {
    e.preventDefault();
    const form = e.currentTarget;
    setSubmitting(true);
    setError("");
    setFieldErrors({});
    const values = {
      version: initial.version,
      direction,
      chequeNumber,
      issueDate,
      maturityDate,
      customerId: isReceivable ? partyId : "",
      supplierId: isReceivable ? "" : partyId,
      salesInvoiceId: isReceivable ? invoiceId : "",
      purchaseInvoiceId: isReceivable ? "" : invoiceId,
      bankAccountId,
      amount,
      notes,
    };
    const send = (sure: boolean) => saveAnswer(pdcId ? updatePdcAction(businessId, pdcId, values, sure) : createPdcAction(businessId, values, sure));
    let result = await send(false);
    if (result.sameNumber) {
      if (!await confirmed({ title: result.sameNumber, confirmLabel: pdcId ? "Save anyway" : "Register anyway", tone: "warning" })) return setSubmitting(false);
      result = await send(true);
    }
    if (result.fieldErrors || result.error || !result.id) {
      setSubmitting(false);
      setFieldErrors(result.fieldErrors ?? {});
      // The fields say it themselves; the cursor goes to the first of them.
      setError(result.fieldErrors ? "" : result.error ?? "");
      if (result.fieldErrors) focusFirstInvalidField(result.fieldErrors, { target: form });
      return;
    }
    unfinished.forget();
    setSaved(true);
    openSaved({ path: `/b/${businessId}/banking/pdcs/${result.id}`, notice: recordNotice("Cheque", !pdcId), created: !pdcId });
  }

  return (
    <form onSubmit={submit} className="space-y-5" noValidate>
      <UnfinishedBanner unfinished={unfinished} />
      {question}
      {error && <FormError message={error} />}
      <section className="form-section grid gap-4 sm:grid-cols-2 lg:grid-cols-3">
        <div className="space-y-1.5">
          <Label htmlFor="pdc-party" required>{isReceivable ? "Customer" : "Supplier"}</Label>
          <Select
            searchable
            id="pdc-party"
            ariaInvalid={Boolean(fieldErrors[partyField])}
            ariaDescribedBy={fieldErrors[partyField] ? fieldErrorId(partyField) : undefined}
            ariaLabel={isReceivable ? "Customer" : "Supplier"}
            value={partyId}
            onValueChange={(v) => {
              setPartyId(v);
              setInvoiceId("");
            }}
            options={[{ value: "", label: isReceivable ? "Select customer…" : "Select supplier…" }, ...parties.map((p) => ({ value: p.id, label: p.name }))]}
            noneYet={<NoneYet kind={isReceivable ? "customer" : "supplier"} />}
          />
          {fieldError(partyField)}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pdc-bank-account" required>{isReceivable ? "Paid into" : "Paid from"}</Label>
          <Select
            searchable
            id="pdc-bank-account"
            ariaInvalid={Boolean(fieldErrors.bankAccountId)}
            ariaLabel={isReceivable ? "Paid into" : "Paid from"}
            value={bankAccountId}
            onValueChange={(v) => {
              setBankAccountId(v);
              setInvoiceId("");
            }}
            options={bankAccounts.map((a) => ({ value: a.id, label: a.currencyCode ? `${a.name} · ${a.currencyCode}` : a.name }))}
          />
          {fieldError("bankAccountId")}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pdc-amount" required>Amount{bankCurrency ? ` (${bankCurrency})` : ""}</Label>
          <Input id="pdc-amount" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value)} {...fieldErrorProps("amount", fieldErrors.amount)} required />
          {fieldError("amount")}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pdc-cheque-no" required>Cheque number</Label>
          <Input id="pdc-cheque-no" value={chequeNumber} onChange={(e) => setChequeNumber(e.target.value)} {...fieldErrorProps("chequeNumber", fieldErrors.chequeNumber)} required />
          {fieldError("chequeNumber")}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pdc-issue-date" required>{isReceivable ? "Received on" : "Issued on"}</Label>
          <Input id="pdc-issue-date" type="date" value={issueDate} onChange={(e) => setIssueDate(e.target.value)} required />
          {fieldError("issueDate")}
        </div>
        <div className="space-y-1.5">
          <Label htmlFor="pdc-maturity-date" required>Cheque date</Label>
          <Input id="pdc-maturity-date" type="date" value={maturityDate} onChange={(e) => setMaturityDate(e.target.value)} {...fieldErrorProps("maturityDate", fieldErrors.maturityDate)} required />
          {fieldError("maturityDate")}
        </div>
        <RevealField
          label="Invoice"
          checked={showInvoice}
          onCheckedChange={(checked) => {
            setShowInvoice(checked);
            if (!checked) setInvoiceId("");
          }}
          className="sm:col-span-2 lg:col-span-3"
          contentClassName={FIELD_WIDTH.md}
        >
          <Select
            id="pdc-invoice"
            ariaLabel="Invoice"
            value={invoiceId}
            onValueChange={setInvoiceId}
            disabled={!partyId}
            options={[
              { value: "", label: "No invoice" },
              ...partyInvoices.map((i) => ({ value: i.id, label: `${i.number} · ${formatMoney(i.balanceMinor, i.currencyCode)} open` })),
            ]}
          />
        </RevealField>
        <RevealField
          label="Notes"
          checked={showNotes}
          onCheckedChange={(checked) => {
            setShowNotes(checked);
            if (!checked) setNotes("");
          }}
          className="sm:col-span-2 lg:col-span-3"
          contentClassName={FIELD_WIDTH.lg}
        >
          <Input id="pdc-notes" aria-label="Notes" value={notes} onChange={(e) => setNotes(e.target.value)} {...fieldErrorProps("notes", fieldErrors.notes)} />
          {fieldError("notes")}
        </RevealField>
      </section>
      <DocumentFormFooter cancelHref={pdcId ? `/b/${businessId}/banking/pdcs/${pdcId}` : `/b/${businessId}/banking/pdcs`}>
        <Button permission={pdcId ? "edit" : "create"} type="submit" loading={submitting}>
          {pdcId ? "Save cheque" : "Register cheque"}
        </Button>
      </DocumentFormFooter>
    </form>
  );
}
