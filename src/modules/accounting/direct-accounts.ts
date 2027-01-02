/**
 * Accounts kept by their own documents: money moves between bank and cash
 * accounts by a transfer, and what customers and suppliers owe is settled by
 * receipts and payments. Nobody books to them by hand, so no list where an
 * account is chosen for a cost, an income or a tax offers them. The message is
 * the refusal; null: the account can be chosen.
 */
export function directEntryRefusal(account: { subtype: string }): string | null {
  if (account.subtype === "bank" || account.subtype === "cash") return "Use a transfer to move money between bank or cash accounts.";
  if (account.subtype === "accounts_receivable" || account.subtype === "accounts_payable") return "Use a receipt or a payment for money customers owe you or you owe suppliers.";
  return null;
}
