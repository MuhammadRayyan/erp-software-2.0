"use client";

import { useMemo } from "react";
import { useOpenSaved } from "@/hooks/use-way-back";
import type { MoneyKindChoice } from "@/components/documents/money-kind-switch";
import { SettlementAllocationForm } from "@/components/documents/settlement-allocation-form";
import { settlementFormInitial } from "@/components/documents/settlement-form-initial";
import { recordAdvanceRepaymentsAction } from "../actions/payroll-actions";
import { readAmount } from "./money-text";

export type RepayableAdvance = { id: string; advanceNumber: string; employeeId: string; date: string; amountMinor: number; balanceMinor: number };

/** Money an employee hands back: the receipt form, with their open advances in place of invoices. */
export function AdvanceRepaymentForm({ businessId, currency, minorUnit, employees, advances, bankAccounts, initial, choice, cancelHref, statementLineId }: {
  businessId: string;
  currency: string;
  minorUnit: number;
  employees: { id: string; name: string }[];
  advances: RepayableAdvance[];
  bankAccounts: { id: string; name: string }[];
  initial: { date: string; bankAccountId: string; amount: string; reference: string };
  choice?: MoneyKindChoice;
  cancelHref: string;
  /** The bank statement line it is recorded from. */
  statementLineId?: string;
}) {
  const openSaved = useOpenSaved();
  const documents = useMemo(
    () => advances.map(({ advanceNumber, employeeId, date, amountMinor, ...advance }) => ({ ...advance, documentNumber: advanceNumber, counterpartyId: employeeId, invoiceDate: date, dueDate: "", totalMinor: amountMinor, currencyCode: currency, minorUnit })),
    [advances, currency, minorUnit],
  );
  const formInitial = useMemo(() => settlementFormInitial(initial, { currency }), [initial, currency]);

  return (
    <SettlementAllocationForm
      kind="advance_repayment"
      choice={choice}
      businessId={businessId}
      currency={currency}
      counterparties={employees}
      documents={documents}
      bankAccounts={bankAccounts}
      currencies={[{ code: currency, name: currency, minorUnit }]}
      rates={[]}
      cancelHref={cancelHref}
      initial={formInitial}
      onSubmitAction={async ({ counterpartyId, date, bankAccountId, reference, allocations }) => {
        const lines = allocations.map(({ invoiceId, amount }) => ({ advanceId: invoiceId, amountMinor: readAmount(amount, minorUnit, "The amount") }));
        const result = await recordAdvanceRepaymentsAction(businessId, { date, bankAccountId, reference, lines, statementLineId });
        if (!result.error) openSaved({ path: `/b/${businessId}/payroll/employees/${counterpartyId}?tab=advances`, notice: "Repayment recorded" });
        return result;
      }}
    />
  );
}
