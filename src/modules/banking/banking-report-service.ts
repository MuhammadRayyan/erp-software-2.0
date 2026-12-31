import { getBusinessDb } from "@/core/db/business";
import { entryStateOf, listBankEntries, type BankEntryFilters } from "./bank-entries";
import { getReconciliationSnapshot } from "./reconciliation-service";
import type { EntryState } from "./words";

type BankHistoryFilters = Pick<BankEntryFilters, "dateFrom" | "dateTo" | "sourceType" | "reconciled">;

/** An account's entries, oldest first. */
export function getBankTransactionHistory(businessId: string, userId: string, bankAccountId: string, filters: BankHistoryFilters = {}) {
  return listBankEntries(businessId, userId, { ...filters, bankAccountId }, { oldestFirst: true });
}

/** The report Bank transactions with every row, newest first; its page shows one page of it (`pageBankEntries`). */
export function getAllBankTransactionsReport(businessId: string, userId: string, filters: BankEntryFilters) {
  return listBankEntries(businessId, userId, filters);
}

/** Bank accounts with the figures of their last completed reconciliation. */
export function getReconciliationSummary(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const accounts = sqlite.prepare(`
    SELECT ba.id, ba.name, ba.currency_code,
      (SELECT br.id FROM bank_reconciliations br WHERE br.bank_account_id = ba.id AND br.status = 'completed' ORDER BY br.statement_date DESC, br.completed_at DESC LIMIT 1) AS reconciliation_id,
      (SELECT COUNT(*) FROM bank_statement_lines bsl WHERE bsl.bank_account_id = ba.id AND bsl.match_status = 'unmatched') AS lines_to_check
    FROM bank_accounts ba WHERE ba.is_cash_account = 0
    ORDER BY ba.is_active DESC, ba.name
  `).all() as { id: string; name: string; currency_code: string; reconciliation_id: string | null; lines_to_check: number }[];
  return accounts.map((account) => {
    const last = account.reconciliation_id ? getReconciliationSnapshot(businessId, userId, account.reconciliation_id) : null;
    return {
      ...account,
      last: last && {
        date: last.reconciliation.statement_date, statementMinor: last.reconciliation.statement_ending_balance_minor,
        notOnStatementMinor: last.outstandingNetMinor, bookMinor: last.bookBalanceMinor, differenceMinor: last.differenceMinor,
      },
    };
  });
}

export function getSourceBankingStatus(
  businessId: string,
  userId: string,
  sourceType: "receipt" | "supplier_payment" | "customer_refund" | "supplier_refund" | "salary_payment" | "employee_advance",
  sourceId: string,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const sourceTable = `${sourceType}s`;
  // Receipts, payments and refunds keep the ledger account, payroll the bank account itself.
  const bankColumn = sourceType === "salary_payment" || sourceType === "employee_advance" ? "id" : "ledger_account_id";
  const status = sqlite.prepare(`
    SELECT ba.id AS bank_account_id, ba.name AS bank_account_name, ba.is_cash_account,
      bsl.id AS statement_line_id, bsl.transaction_date AS statement_date,
      br.id AS reconciliation_id, br.statement_date AS reconciliation_date, br.id IS NOT NULL AS reconciled
    FROM ${sourceTable} r
    LEFT JOIN bank_accounts ba ON ba.${bankColumn} = r.bank_account_id AND ba.is_owner = 0
    LEFT JOIN bank_statement_match_items mi ON mi.source_type = ?
      AND mi.source_id = r.id AND mi.bank_account_id = ba.id
    LEFT JOIN bank_statement_lines bsl ON bsl.id = mi.statement_line_id
    LEFT JOIN bank_reconciliations br ON br.status = 'completed'
      AND br.bank_account_id = ba.id AND br.id IN (SELECT bri.reconciliation_id FROM bank_reconciliation_items bri WHERE bri.statement_line_id = bsl.id
        OR (bri.statement_line_id IS NULL AND bri.journal_entry_id = (SELECT id FROM journal_entries WHERE source_type = ? AND source_id = r.id)))
    WHERE r.id = ?
  `).get(sourceType, sourceType, sourceId) as Omit<SourceBankingStatus, "state"> | undefined;
  return status && { ...status, state: status.bank_account_id ? entryStateOf(sqlite, status.bank_account_id, sourceType, sourceId) : "" };
}

export type SourceBankingStatus = {
  bank_account_id: string | null; bank_account_name: string | null; is_cash_account: number | null;
  statement_line_id: string | null; statement_date: string | null;
  reconciliation_id: string | null; reconciliation_date: string | null; reconciled: number;
  /** As the account's list says it. */
  state: EntryState;
};
