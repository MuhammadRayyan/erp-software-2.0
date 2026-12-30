import { minorToCurrencyInput } from "@/modules/currency/conversion";
import type { SettlementSubmitPayload } from "./settlement-allocation-form";
import { safeParseMinorAmount, type SettlementOpenDocument } from "./settlement-allocation-math";

/** The fields a receipt or supplier-payment input shares (party id aside). */
type SettlementInputLike = {
  bankAccountId?: string;
  date?: string;
  amount?: string;
  reference?: string;
  description?: string;
  currencyCode?: string;
  exchangeRateToBase?: string;
  exchangeRateDate?: string;
  exchangeRateSource?: string;
  allocations?: { invoiceId?: string; amount?: string }[];
};

/**
 * A receipt / supplier-payment input → the allocation form's starting values.
 * With no allocation list, a single prefilled document (`singleDocumentId`,
 * e.g. from "Record payment" on an invoice) gets it, as far as something is due on it (`documents`).
 */
export function settlementFormInitial(
  initial: SettlementInputLike,
  { partyId, singleDocumentId, documents = [], currency }: { partyId?: string | null; singleDocumentId?: string | null; documents?: readonly SettlementOpenDocument[]; currency: string },
) {
  const allocations: Record<string, string> = {};
  if (initial.allocations?.length) {
    for (const allocation of initial.allocations) {
      if (allocation.invoiceId && allocation.amount) allocations[allocation.invoiceId] = allocation.amount;
    }
  } else if (singleDocumentId && initial.amount) {
    const due = documents.find((document) => document.id === singleDocumentId);
    allocations[singleDocumentId] = due && safeParseMinorAmount(initial.amount, due.minorUnit) > due.balanceMinor ? minorToCurrencyInput(due.balanceMinor, due.minorUnit) : initial.amount;
  }
  return {
    counterpartyId: partyId ?? "",
    bankAccountId: initial.bankAccountId ?? "",
    date: initial.date ?? "",
    amount: initial.amount ?? "",
    reference: initial.reference ?? "",
    description: initial.description ?? "",
    currencyCode: initial.currencyCode ?? currency,
    exchangeRateToBase: initial.exchangeRateToBase ?? "1",
    exchangeRateDate: initial.exchangeRateDate ?? "",
    exchangeRateSource: initial.exchangeRateSource ?? "",
    allocations,
  };
}

/** The allocation form's submit payload → the input fields both actions share. */
export function settlementPayloadFields(payload: SettlementSubmitPayload) {
  return {
    bankAccountId: payload.bankAccountId,
    date: payload.date,
    amount: payload.amount,
    reference: payload.reference,
    description: payload.description,
    currencyCode: payload.currencyCode,
    exchangeRateToBase: payload.exchangeRateToBase,
    exchangeRateDate: payload.exchangeRateDate,
    exchangeRateSource: payload.exchangeRateSource,
    allocations: payload.allocations,
    ...(payload.customFields ? { customFields: payload.customFields } : {}),
    /** The one settled document when there is exactly one allocation. */
    singleDocumentId: payload.allocations.length === 1 ? payload.allocations[0]?.invoiceId : undefined,
  };
}
