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

/** An expense or other income: the form of Payments and of Receipts, with that kind chosen. `query`: what is filled in already. */
export function otherMoneyHref(businessId: string, type: "money_in" | "money_out", query: Record<string, string | undefined> = {}) {
  const filled = new URLSearchParams([type === "money_in" ? ["from", "other"] : ["to", "other"], ...Object.entries(query).flatMap(([key, value]) => (value ? [[key, value]] : []))]);
  return `/b/${businessId}/${type === "money_in" ? "sales/receipts" : "purchases/payments"}/new?${filled}`;
}
