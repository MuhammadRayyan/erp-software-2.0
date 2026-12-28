import { minorToDecimalString } from "@/core/format";

/**
 * "Record receipt" (money in) or "Record payment" (money out) for a bank
 * statement line, with what the line says filled in. The forms choose a bank
 * by its ledger account, not by the bank account's own id.
 */
export function recordStatementLineHref(
  businessId: string,
  bank: { ledgerAccountId: string; currency: string },
  line: { id: string; amountMinor: number; transactionDate: string; reference: string | null; description: string },
) {
  const query = new URLSearchParams({
    statementLineId: line.id,
    bankAccountId: bank.ledgerAccountId,
    amount: minorToDecimalString(Math.abs(line.amountMinor), bank.currency),
    date: line.transactionDate,
    reference: line.reference ?? "",
    description: line.description,
  });
  return `/b/${businessId}/${line.amountMinor > 0 ? "sales/receipts" : "purchases/payments"}/new?${query}`;
}
