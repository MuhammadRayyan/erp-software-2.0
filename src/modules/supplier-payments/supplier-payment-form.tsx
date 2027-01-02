"use client";

import type { HeldCheque } from "@/modules/banking/invoice-cheques";
import { useMemo } from "react";
import { SettlementAllocationForm } from "@/components/documents/settlement-allocation-form";
import { settlementFormInitial, settlementPayloadFields } from "@/components/documents/settlement-form-initial";
import type { MoneyKindChoice } from "@/components/documents/money-kind-switch";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";
import type { DocumentFormExtras } from "@/modules/documents/document-extras-input";
import type { MoneyLock } from "@/modules/settlement/settlement-edit-lock";
import { createSupplierPaymentAction, openBillsAction, updateSupplierPaymentAction } from "./actions";
import type { SupplierPaymentInput } from "./supplier-payment-input";

type Option = { id: string; name: string; isActive?: boolean };

export type InvoiceOption = {
  id: string;
  /** The supplier's number, or ours. */
  name: string;
  supplierId: string;
  invoiceDate: string;
  dueDate: string;
  totalMinor: number;
  balanceMinor: number;
  currencyCode: string;
  minorUnit: number;
  /** The supplier's invoice number and our order, to tell bills apart. */
  note?: string;
  cheques?: HeldCheque[];
};

const toDocument = (invoice: InvoiceOption) => ({ ...invoice, documentNumber: invoice.name, counterpartyId: invoice.supplierId });

export function SupplierPaymentForm({
  businessId,
  currency,
  suppliers,
  owing,
  invoices,
  bankAccounts,
  cash,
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
  suppliers: Option[];
  /** Inactive suppliers with an open invoice. */
  owing: string[];
  /** Those of the supplier it starts with. */
  invoices: InvoiceOption[];
  bankAccounts: Option[];
  cash: Record<string, number>;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: SupplierPaymentInput;
  editing?: { id: string; posted: boolean; version: string; refundedMinor: number; lock: MoneyLock | null };
  formExtras?: DocumentFormExtras;
  choice?: MoneyKindChoice;
  /** The bank statement line it is recorded from. */
  statementLineId?: string;
}) {
  const documents = useMemo(() => invoices.map(toDocument), [invoices]);
  const formInitial = useMemo(
    () => settlementFormInitial(initial, { partyId: initial.supplierId, singleDocumentId: initial.purchaseInvoiceId || initial.invoiceId, documents, currency, spread: !editing }),
    [initial, documents, currency, editing],
  );

  return (
    <SettlementAllocationForm
      kind="supplier_payment"
      choice={choice}
      businessId={businessId}
      currency={currency}
      counterparties={suppliers}
      documents={documents}
      owing={owing}
      readDocuments={async (supplierId) => {
        const { invoices, error } = await openBillsAction(businessId, supplierId);
        return { rows: invoices?.map(toDocument), error };
      }}
      bankAccounts={bankAccounts}
      cash={cash}
      currencies={currencies}
      rates={rates}
      cancelHref={`/b/${businessId}/purchases/payments${editing ? `/${editing.id}` : ""}`}
      initial={formInitial}
      editing={editing}
      formExtras={formExtras}
      fromLine={Boolean(statementLineId)}
      onSubmitAction={async (payload) => {
        const { singleDocumentId, ...fields } = settlementPayloadFields(payload);
        const input = { ...fields, supplierId: payload.counterpartyId, purchaseInvoiceId: singleDocumentId, invoiceId: singleDocumentId, statementLineId };
        const result = editing ? await updateSupplierPaymentAction(businessId, editing.id, { ...input, version: editing.version }) : await createSupplierPaymentAction(businessId, input);
        return result ?? {};
      }}
    />
  );
}
