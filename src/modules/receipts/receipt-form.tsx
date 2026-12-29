"use client";

import { useMemo } from "react";
import { SettlementAllocationForm } from "@/components/documents/settlement-allocation-form";
import { settlementFormInitial, settlementPayloadFields } from "@/components/documents/settlement-form-initial";
import type { MoneyKindChoice } from "@/components/documents/money-kind-switch";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import { createReceiptAction, updateReceiptAction } from "./actions";
import type { ReceiptInput } from "./receipt-input";

type Option = { id: string; name: string; isActive?: boolean };

export type InvoiceOption = {
  id: string;
  invoiceNumber: string;
  customerId: string;
  invoiceDate: string;
  dueDate: string;
  totalMinor: number;
  balanceMinor: number;
  currencyCode: string;
  minorUnit: number;
  /** The customer's PO no. and the order, to tell invoices apart. */
  note?: string;
};

export function ReceiptForm({
  businessId,
  currency,
  customers,
  invoices,
  bankAccounts,
  currencies,
  rates,
  initial,
  editing,
  formExtras,
  choice,
  statementLineId,
}: {
  businessId: string;
  currency: string;
  customers: Option[];
  invoices: InvoiceOption[];
  bankAccounts: Option[];
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: ReceiptInput;
  editing?: { id: string; posted: boolean; version: string; refundedMinor: number };
  formExtras?: DocumentFormExtras;
  choice?: MoneyKindChoice;
  /** The bank statement line it is recorded from. */
  statementLineId?: string;
}) {
  const documents = useMemo(
    () => invoices.map((invoice) => ({ ...invoice, documentNumber: invoice.invoiceNumber, counterpartyId: invoice.customerId })),
    [invoices],
  );
  const formInitial = useMemo(
    () => settlementFormInitial(initial, { partyId: initial.customerId, singleDocumentId: initial.invoiceId, currency }),
    [initial, currency],
  );

  return (
    <SettlementAllocationForm
      kind="customer_receipt"
      choice={choice}
      businessId={businessId}
      currency={currency}
      counterparties={customers}
      documents={documents}
      bankAccounts={bankAccounts}
      currencies={currencies}
      rates={rates}
      cancelHref={`/b/${businessId}/sales/receipts${editing ? `/${editing.id}` : ""}`}
      initial={formInitial}
      editing={editing}
      formExtras={formExtras}
      // Only an empty new form keeps a recoverable draft; one opened from an invoice starts fresh.
      draftStorageKey={editing || initial.customerId || initial.invoiceId ? null : `erp-draft:${businessId}:receipt:new`}
      onSubmitAction={async (payload) => {
        const { singleDocumentId, ...fields } = settlementPayloadFields(payload);
        const input = { ...fields, customerId: payload.counterpartyId, invoiceId: singleDocumentId, statementLineId };
        const result = editing ? await updateReceiptAction(businessId, editing.id, { ...input, version: editing.version }) : await createReceiptAction(businessId, input);
        return result ?? {};
      }}
    />
  );
}
