import type Database from "better-sqlite3";
import { insertAccountRow } from "@/modules/accounting/services/account-group-service";

/**
 * The rest of an invoice that is closed although it wasn't paid: the bank kept
 * a fee, or a few dirhams aren't worth chasing. It is part of what the invoice
 * counts as settled, never of the receipt's own amount, and VAT stays as it is.
 */
export type CloseAs = "bank_charge" | "write_off";
export type ClosedRest = { as: CloseAs; documentId: string; minor: number; baseMinor: number; accountId: string };

const ACCOUNTS: Record<CloseAs, { id: string; name: string; names: RegExp }> = {
  bank_charge: { id: "acct-bank-charges", name: "Bank charges", names: /^bank (charges?|fees?)$/i },
  write_off: { id: "acct-small-differences", name: "Small differences", names: /^small differences?$/i },
};

/** The cost account of a closed rest: the business's own of that name, else one made the first time it is needed. */
export function closingAccount(sqlite: Database.Database, as: CloseAs): string {
  const { id, name, names } = ACCOUNTS[as];
  const accounts = sqlite.prepare("SELECT id, name, is_active FROM accounts WHERE type = 'expense' OR id = ? ORDER BY created_at, id").all(id) as { id: string; name: string; is_active: number }[];
  const found = accounts.find((account) => account.is_active && (account.id === id || names.test(account.name.trim())));
  if (found) return found.id;
  const now = new Date().toISOString();
  if (accounts.some((account) => account.id === id)) sqlite.prepare("UPDATE accounts SET is_active = 1, updated_at = ? WHERE id = ?").run(now, id);
  else insertAccountRow(sqlite, { id, name, type: "expense", subtype: "operating_expense", isSystem: false, now });
  return id;
}

/** What a receipt or payment really paid of an invoice: its share without the rest that was closed. */
export const paidPart = (money: { closed_minor: number; closed_document_id: string | null }, share: { invoice_id: string; amount_minor: number }) =>
  share.amount_minor - (share.invoice_id === money.closed_document_id ? money.closed_minor : 0);
