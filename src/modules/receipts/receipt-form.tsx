"use client";

import type { HeldCheque } from "@/modules/banking/invoice-cheques";
import { useMemo } from "react";
import { SettlementAllocationForm } from "@/components/documents/settlement-allocation-form";
import { settlementFormInitial, settlementPayloadFields } from "@/components/documents/settlement-form-initial";
import type { MoneyKindChoice } from "@/components/documents/money-kind-switch";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { MoneyLock } from "@/modules/settlement/settlement-edit-lock";
import { createReceiptAction, openInvoicesAction, updateReceiptAction } from "./actions";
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
  cheques?: HeldCheque[];
};

const toDocument = (invoice: InvoiceOption) => ({ ...invoice, documentNumber: invoice.invoiceNumber, counterpartyId: invoice.customerId });

export function ReceiptForm({
  businessId,
  currency,
  customers,
  owing,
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
  /** Inactive customers with an open invoice. */
  owing: string[];
  /** Those of the customer it starts with. */
  invoices: InvoiceOption[];
  bankAccounts: Option[];
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: ReceiptInput;
  editing?: { id: string; posted: boolean; version: string; refundedMinor: number; lock: MoneyLock | null };
  formExtras?: DocumentFormExtras;
  choice?: MoneyKindChoice;
  /** The bank statement line it is recorded from. */
  statementLineId?: string;
}) {
  const documents = useMemo(() => invoices.map(toDocument), [invoices]);
  const formInitial = useMemo(
    () => settlementFormInitial(initial, { partyId: initial.customerId, singleDocumentId: initial.invoiceId, documents, currency, spread: !editing }),
    [initial, documents, currency, editing],
  );

  return (
    <SettlementAllocationForm
      kind="customer_receipt"
      choice={choice}
      businessId={businessId}
      currency={currency}
      counterparties={customers}
      documents={documents}
      owing={owing}
      readDocuments={async (customerId) => {
        const { invoices, error } = await openInvoicesAction(businessId, customerId);
        return { rows: invoices?.map(toDocument), error };
      }}
      bankAccounts={bankAccounts}
      currencies={currencies}
      rates={rates}
      cancelHref={`/b/${businessId}/sales/receipts${editing ? `/${editing.id}` : ""}`}
      initial={formInitial}
      editing={editing}
      formExtras={formExtras}
      fromLine={Boolean(statementLineId)}
      onSubmitAction={async (payload) => {
        const { singleDocumentId, ...fields } = settlementPayloadFields(payload);
        const input = { ...fields, customerId: payload.counterpartyId, invoiceId: singleDocumentId, statementLineId };
        const result = editing ? await updateReceiptAction(businessId, editing.id, { ...input, version: editing.version }) : await createReceiptAction(businessId, input);
        return result ?? {};
      }}
    />
  );
}
