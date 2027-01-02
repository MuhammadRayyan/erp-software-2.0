import { minorToCurrencyInput } from "@/modules/currency/conversion";
import type { SettlementSubmitPayload } from "./settlement-allocation-form";
import { allocateFifo, safeParseMinorAmount, type SettlementOpenDocument } from "./settlement-allocation-math";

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
  bankAmount?: string;
  closeAs?: string;
  allocations?: { invoiceId?: string; amount?: string }[];
};

/**
 * A receipt / supplier-payment input → the allocation form's starting values.
 * A new one (`spread`) fills the party's open documents with its amount, the
 * one it was opened from (`singleDocumentId`) first, then the oldest.
 */
export function settlementFormInitial(
  initial: SettlementInputLike,
  { partyId, singleDocumentId, documents = [], currency, spread = false }: { partyId?: string | null; singleDocumentId?: string | null; documents?: readonly SettlementOpenDocument[]; currency: string; spread?: boolean },
) {
  const allocations: Record<string, string> = {};
  const theirs = spread && partyId ? documents.filter((document) => document.counterpartyId === partyId && document.currencyCode === (initial.currencyCode || currency)) : [];
  if (initial.allocations?.length) {
    for (const allocation of initial.allocations) {
      if (allocation.invoiceId && allocation.amount) allocations[allocation.invoiceId] = allocation.amount;
    }
  } else if (theirs.length) {
    Object.assign(allocations, allocateFifo(theirs, safeParseMinorAmount(initial.amount, theirs[0].minorUnit), undefined, singleDocumentId ?? undefined));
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
    bankAmount: initial.bankAmount ?? "",
    closeAs: initial.closeAs ?? "",
    allocations,
    firstDocumentId: singleDocumentId || undefined,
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
    bankAmount: payload.bankAmount,
    closeAs: payload.closeAs,
    allocations: payload.allocations,
    ...(payload.customFields ? { customFields: payload.customFields } : {}),
    /** The one settled document when there is exactly one allocation. */
    singleDocumentId: payload.allocations.length === 1 ? payload.allocations[0]?.invoiceId : undefined,
  };
}
