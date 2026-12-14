"use client";

import { useMemo } from "react";
import { SettlementAllocationForm } from "@/components/documents/settlement-allocation-form";
import { settlementFormInitial, settlementPayloadFields } from "@/components/documents/settlement-form-initial";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";
import { createSupplierPaymentAction } from "./actions";
import type { SupplierPaymentInput } from "./supplier-payment-input";

type Option = { id: string; name: string };

export type InvoiceOption = {
  id: string;
  internalNumber: string;
  supplierId: string;
  invoiceDate: string;
  dueDate: string;
  totalMinor: number;
  balanceMinor: number;
  currencyCode: string;
  minorUnit: number;
  /** The supplier's invoice number and our order, to tell bills apart. */
  note?: string;
};

export function SupplierPaymentForm({
  businessId,
  currency,
  suppliers,
  invoices,
  bankAccounts,
  currencies,
  rates,
  initial,
}: {
  businessId: string;
  currency: string;
  suppliers: Option[];
  invoices: InvoiceOption[];
  bankAccounts: Option[];
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SupplierPaymentInput;
}) {
  const documents = useMemo(
    () => invoices.map((invoice) => ({ ...invoice, documentNumber: invoice.internalNumber, counterpartyId: invoice.supplierId })),
    [invoices],
  );
  const formInitial = useMemo(
    () => settlementFormInitial(initial, { partyId: initial.supplierId, singleDocumentId: initial.purchaseInvoiceId || initial.invoiceId, currency }),
    [initial, currency],
  );

  return (
    <SettlementAllocationForm
      direction="payment"
      businessId={businessId}
      currency={currency}
      counterparties={suppliers}
      documents={documents}
      bankAccounts={bankAccounts}
      currencies={currencies}
      rates={rates}
      cancelHref={`/b/${businessId}/purchases/payments`}
      initial={formInitial}
      // Only an empty new form keeps a recoverable draft; one opened from an invoice starts fresh.
      draftStorageKey={initial.supplierId || (initial.purchaseInvoiceId || initial.invoiceId) ? null : `erp-draft:${businessId}:supplier-payment:new`}
      onSubmitAction={async (payload, afterSave = "view") => {
        const { singleDocumentId, ...fields } = settlementPayloadFields(payload);
        const result = await createSupplierPaymentAction(
          businessId,
          { ...fields, supplierId: payload.counterpartyId, purchaseInvoiceId: singleDocumentId, invoiceId: singleDocumentId, purchaseProformaId: initial.purchaseProformaId ?? "" },
          afterSave,
        );
        return result ?? {};
      }}
    />
  );
}
