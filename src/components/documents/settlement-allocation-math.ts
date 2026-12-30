import type { HeldCheque } from "@/modules/banking/invoice-cheques";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { compareNamesNumeric } from "@/lib/compare-text";

export type SettlementOpenDocument = {
  id: string;
  documentNumber: string;
  counterpartyId: string;
  invoiceDate: string;
  dueDate: string;
  totalMinor: number;
  balanceMinor: number;
  currencyCode: string;
  minorUnit: number;
  /** Shown under the number to tell documents apart (the customer's PO no. and our order). */
  note?: string;
  /** Cheques that will settle it when they clear. */
  cheques?: HeldCheque[];
};

/** Oldest first: by due date, then the document's date, then its number. The form lists them the way a typed amount fills them. */
export function compareOldestFirst(a: SettlementOpenDocument, b: SettlementOpenDocument): number {
  return (a.dueDate || a.invoiceDate).localeCompare(b.dueDate || b.invoiceDate)
    || a.invoiceDate.localeCompare(b.invoiceDate)
    || compareNamesNumeric(a.documentNumber, b.documentNumber);
}

/** Spreads up to `totalAmountMinor` over the open balances in the active currency, `firstId` first, then the oldest. */
export function allocateFifo(
  documents: SettlementOpenDocument[],
  totalAmountMinor: number,
  currencyCode?: string,
  firstId?: string,
): Record<string, string> {
  if (totalAmountMinor <= 0) return {};

  const eligible = documents
    .filter((doc) => doc.balanceMinor > 0 && (!currencyCode || doc.currencyCode === currencyCode))
    .sort((a, b) => Number(b.id === firstId) - Number(a.id === firstId) || compareOldestFirst(a, b));

  let remainingMinor = totalAmountMinor;
  const nextAllocations: Record<string, string> = {};

  for (const doc of eligible) {
    if (remainingMinor <= 0) break;
    const allocMinor = Math.min(doc.balanceMinor, remainingMinor);
    if (allocMinor > 0) {
      nextAllocations[doc.id] = minorToCurrencyInput(allocMinor, doc.minorUnit);
      remainingMinor -= allocMinor;
    }
  }

  return nextAllocations;
}

export function safeParseMinorAmount(rawAmount: string | undefined, minorUnit: number, label = "Amount"): number {
  if (!rawAmount || !rawAmount.trim()) return 0;
  try {
    const minor = parseCurrencyAmountToMinor(rawAmount, minorUnit, label);
    return minor > 0 ? minor : 0;
  } catch {
    return 0;
  }
}

export function computeAllocationTotals(
  amountStr: string | undefined,
  allocations: Record<string, string> | undefined,
  documents: SettlementOpenDocument[],
  minorUnit: number,
  /** Of the amount, paid back already. */
  refundedMinor = 0,
) {
  const totalAmountMinor = safeParseMinorAmount(amountStr, minorUnit, "Amount");
  let totalAllocatedMinor = 0;

  if (allocations) {
    for (const [docId, rawAlloc] of Object.entries(allocations)) {
      if (!rawAlloc || !rawAlloc.trim()) continue;
      const doc = documents.find((item) => item.id === docId);
      if (!doc) continue;
      totalAllocatedMinor += safeParseMinorAmount(rawAlloc, doc.minorUnit, "Allocation");
    }
  }

  const unallocatedMinor = Math.max(0, totalAmountMinor - totalAllocatedMinor - refundedMinor);
  const isOverAllocated = totalAllocatedMinor + refundedMinor > totalAmountMinor && totalAmountMinor > 0;

  return {
    totalAmountMinor,
    totalAllocatedMinor,
    unallocatedMinor,
    isOverAllocated,
  };
}
