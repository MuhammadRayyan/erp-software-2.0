import { getBusinessDb } from "@/core/db/business";

/** Money in, money out and transfers: what moved on the bank and cash accounts apart from receipts and payments. */
export type CashMovement = {
  id: string;
  kind: "money_in" | "money_out" | "transfer";
  /** Its page inside the business. */
  path: string;
  number: string;
  date: string;
  account: string;
  accountId: string;
  /** A transfer's receiving account. */
  toAccount: string | null;
  toAccountId: string | null;
  /** Who other money came from or went to, as typed. */
  contactName: string | null;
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
    SELECT t.id, t.type AS kind, '/banking/transactions/' || t.id AS path, t.transaction_number AS number, t.date,
      ba.name AS account, ba.id AS accountId, NULL AS toAccount, NULL AS toAccountId, t.contact_name AS contactName, t.description, t.reference,
      t.total_minor AS amountMinor, ba.currency_code AS currency, c.minor_unit AS currencyMinorUnit, t.document_status AS status, t.created_at AS createdAt
    FROM bank_transactions t
    INNER JOIN bank_accounts ba ON ba.id = t.bank_account_id
    INNER JOIN currencies c ON c.code = ba.currency_code
    UNION ALL
    SELECT t.id, 'transfer', '/banking/transfers/' || t.id, t.transfer_number, t.date,
      f.name, f.id, d.name, d.id, NULL, COALESCE(t.description, ''), t.reference,
      t.amount_minor, f.currency_code, c.minor_unit, t.document_status, t.created_at
    FROM bank_transfers t
    INNER JOIN bank_accounts f ON f.id = t.from_bank_account_id
    INNER JOIN bank_accounts d ON d.id = t.to_bank_account_id
    INNER JOIN currencies c ON c.code = f.currency_code
    ORDER BY date DESC, createdAt DESC
  `).all() as CashMovement[];
}
