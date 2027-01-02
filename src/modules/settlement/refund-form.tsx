"use client";

import { useMemo, useState } from "react";
import type { MoneyKindChoice } from "@/components/documents/money-kind-switch";
import { SettlementAllocationForm } from "@/components/documents/settlement-allocation-form";
import { settlementFormInitial, settlementPayloadFields } from "@/components/documents/settlement-form-initial";
import { safeParseMinorAmount } from "@/components/documents/settlement-allocation-math";
import { MONEY_LISTS, MONEY_DOCUMENTS } from "@/components/documents/settlement-document-config";
import type { DocumentCurrencyOption, DocumentRateOption } from "@/modules/currency/document-currency-fields";
import type { MoneyLock } from "./settlement-edit-lock";
import type { RefundInput } from "./party-credit-input";
import { createRefundAction, recordMoneyFromSupplierAction, updateRefundAction } from "./refund-actions";
import { SupplierMoneyFor, type MoneyFor } from "./supplier-money-for";

type Option = { id: string; name: string };
export type CreditOption = {
  kind: "payment" | "note";
  sourceId: string;
  partyId: string;
  number: string;
  date: string;
  totalMinor: number;
  leftMinor: number;
  currencyCode: string;
  minorUnit: number;
};

/** A refund: the receipt and payment form, with the party's credits in place of open invoices. */
export function RefundForm({ businessId, side, currency, parties, credits, bankAccounts, cash, currencies, rates, initial, editing, choice, statementLineId }: {
  businessId: string;
  side: "customer" | "supplier";
  currency: string;
  parties: Option[];
  credits: CreditOption[];
  bankAccounts: Option[];
  cash: Record<string, number>;
  currencies: DocumentCurrencyOption[];
  rates: DocumentRateOption[];
  initial: RefundInput;
  editing?: { id: string; posted: boolean; version: string; lock: MoneyLock | null };
  choice?: MoneyKindChoice;
  /** The bank statement line it is recorded from. */
  statementLineId?: string;
}) {
  const documents = useMemo(
    () => credits.map(({ sourceId, number, partyId, date, leftMinor, ...credit }) => ({ ...credit, id: sourceId, documentNumber: number, counterpartyId: partyId, invoiceDate: date, dueDate: "", balanceMinor: leftMinor })),
    [credits],
  );
  const formInitial = useMemo(
    () => settlementFormInitial({ ...initial, allocations: initial.lines.map((line) => ({ invoiceId: line.sourceId, amount: line.amount })) }, { partyId: initial.partyId, currency }),
    [initial, currency],
  );

  // More than a supplier owes: what is the rest for?
  const [rest, setRest] = useState<MoneyFor>({ for: "invoice", documentId: "" });
  const asksRest = side === "supplier" && !editing;

  return (
    <SettlementAllocationForm
      restField={asksRest ? (over) => <SupplierMoneyFor key={`${over.partyId}|${over.currencyCode}`} businessId={businessId} {...over} value={rest} onChange={setRest} /> : undefined}
      kind={side === "customer" ? "customer_refund" : "supplier_refund"}
      choice={choice}
      businessId={businessId}
      currency={currency}
      counterparties={parties}
      documents={documents}
      bankAccounts={bankAccounts}
      cash={side === "customer" ? cash : undefined}
      currencies={currencies}
      rates={rates}
      cancelHref={`/b/${businessId}${editing ? `${MONEY_DOCUMENTS[`${side}-refund`].basePath}/${editing.id}` : MONEY_LISTS[side === "customer" ? "payments" : "receipts"].basePath}`}
      initial={formInitial}
      editing={editing}
      onSubmitAction={async (payload) => {
        const { allocations, singleDocumentId: _unused, ...fields } = settlementPayloadFields(payload);
        void _unused;
        const input = {
          ...fields,
          partyId: payload.counterpartyId,
          statementLineId,
          lines: allocations.map(({ invoiceId, amount }) => ({ sourceKind: credits.find((credit) => credit.sourceId === invoiceId)?.kind, sourceId: invoiceId, amount })),
        };
        const owedMinor = documents.reduce((sum, credit) => sum + (credit.counterpartyId === payload.counterpartyId && credit.currencyCode === payload.currencyCode ? credit.balanceMinor : 0), 0);
        const minorUnit = currencies.find((entry) => entry.code === payload.currencyCode)?.minorUnit ?? 2;
        if (asksRest && safeParseMinorAmount(payload.amount, minorUnit) > owedMinor) return (await recordMoneyFromSupplierAction(businessId, { ...input, rest })) ?? {};
        return (editing ? await updateRefundAction(businessId, side, editing.id, { ...input, version: editing.version }) : await createRefundAction(businessId, side, input)) ?? {};
      }}
    />
  );
}
