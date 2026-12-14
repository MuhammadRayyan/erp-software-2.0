"use client";

import { useMemo } from "react";
import { SettlementAllocationForm } from "@/components/documents/settlement-allocation-form";
import { settlementFormInitial, settlementPayloadFields } from "@/components/documents/settlement-form-initial";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { createReceiptAction } from "./actions";
import type { ReceiptInput } from "./receipt-input";

type Option = { id: string; name: string };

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
}: {
  businessId: string;
  currency: string;
  customers: Option[];
  invoices: InvoiceOption[];
  bankAccounts: Option[];
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: ReceiptInput;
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
      direction="receipt"
      businessId={businessId}
      currency={currency}
      counterparties={customers}
      documents={documents}
      bankAccounts={bankAccounts}
      currencies={currencies}
      rates={rates}
      cancelHref={`/b/${businessId}/sales/receipts`}
      initial={formInitial}
      // Only an empty new form keeps a recoverable draft; one opened from an invoice starts fresh.
      draftStorageKey={initial.customerId || initial.invoiceId ? null : `erp-draft:${businessId}:receipt:new`}
      onSubmitAction={async (payload, afterSave = "view") => {
        const { singleDocumentId, ...fields } = settlementPayloadFields(payload);
        // An advance asked for with a pro forma names it (it changes nothing in the accounts).
        const result = await createReceiptAction(businessId, { ...fields, customerId: payload.counterpartyId, invoiceId: singleDocumentId, salesProformaId: initial.salesProformaId ?? "" }, afterSave);
        return result ?? {};
      }}
    />
  );
}
