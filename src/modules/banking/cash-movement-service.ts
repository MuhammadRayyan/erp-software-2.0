import { getBusinessDb } from "@/core/db/business";

/** Transfers between bank and cash accounts. Money in and out stands under Receipts and Payments. */
export type CashMovement = {
  id: string;
  number: string;
  date: string;
  account: string;
  accountId: string;
  toAccount: string;
  toAccountId: string;
  description: string;
  reference: string | null;
  amountMinor: number;
  currency: string;
  currencyMinorUnit: number;
  status: string;
};

/** Newest first. The page checks the banking module. */
export function listCashMovements(businessId: string, userId: string): CashMovement[] {
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT t.id, t.transfer_number AS number, t.date, f.name AS account, f.id AS accountId, d.name AS toAccount, d.id AS toAccountId, COALESCE(t.description, '') AS description, t.reference,
      t.amount_minor AS amountMinor, f.currency_code AS currency, c.minor_unit AS currencyMinorUnit, t.document_status AS status
    FROM bank_transfers t
    INNER JOIN bank_accounts f ON f.id = t.from_bank_account_id
    INNER JOIN bank_accounts d ON d.id = t.to_bank_account_id
    INNER JOIN currencies c ON c.code = f.currency_code
    ORDER BY t.date DESC, t.created_at DESC
  `).all() as CashMovement[];
}
