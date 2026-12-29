import type Database from "better-sqlite3";
import { postTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import { storedRateSnapshot, type RateSnapshot } from "@/modules/currency/validation";
import { getBaseCurrency } from "@/modules/currency/currency";
import { supersedePosting } from "@/modules/accounting/services/posting-amendment-service";
import { afterOldEntryVoided } from "@/modules/payroll/services/payroll-control-accounts";
import { keepSupplyEmirate, replaceTaxEntries } from "@/modules/tax/tax-entry-service";

type PostingLine = {
  accountId: string;
  taxCodeId: string;
  projectId: string | null;
  description: string;
  netAmountMinor: number;
  taxAmountMinor: number;
};

/**
 * Rate snapshot stored on a bank transaction kept in a foreign-currency bank
 * account, or null for a base-currency account (amounts are already base).
 */
function bankTransactionRate(sqlite: Database.Database, transactionId: string): RateSnapshot | null {
  const row = sqlite.prepare(`
    SELECT ba.currency_code, bt.exchange_rate_to_base, bt.exchange_rate_date, bt.exchange_rate_source, bt.date
    FROM bank_transactions bt INNER JOIN bank_accounts ba ON ba.id = bt.bank_account_id
    WHERE bt.id = ?
  `).get(transactionId) as {
    currency_code: string; exchange_rate_to_base: string; exchange_rate_date: string | null;
    exchange_rate_source: string; date: string;
  } | undefined;
  if (!row || row.currency_code === getBaseCurrency(sqlite).code) return null;
  return storedRateSnapshot(sqlite, {
    currencyCode: row.currency_code,
    exchangeRateToBase: row.exchange_rate_to_base,
    exchangeRateDate: row.exchange_rate_date ?? row.date,
    exchangeRateSource: row.exchange_rate_source,
  });
}

/**
 * Posts a bank transaction. Amounts are in the bank account's currency; for a
 * foreign-currency account each line is converted at the transaction's stored
 * rate, the bank line carries the base total plus the bank-currency amount,
 * and the transaction's base_total_minor is kept in step with the journal.
 */
function postBankTransaction(
  sqlite: Database.Database,
  transaction: {
    id: string;
    transactionNumber: string;
    bankLedgerAccountId: string;
    date: string;
    type: "money_in" | "money_out";
    totalMinor: number;
    description: string;
  },
  lines: PostingLine[],
) {
  const taxRows = sqlite.prepare(`
    SELECT id, sales_tax_account_id, purchase_tax_account_id, is_recoverable
    FROM tax_codes WHERE id IN (${lines.map(() => "?").join(", ")})
  `).all(...lines.map((line) => line.taxCodeId)) as {
    id: string; sales_tax_account_id: string | null; purchase_tax_account_id: string | null; is_recoverable: number;
  }[];
  const taxById = new Map(taxRows.map((row) => [row.id, row]));

  const rate = bankTransactionRate(sqlite, transaction.id);
  const converted = rate
    ? convertDocumentLinesToBase(lines.map((line) => ({
      ...line,
      grossAmountMinor: line.netAmountMinor + line.taxAmountMinor,
    })), rate)
    : null;
  const baseLines = converted
    ? converted.lines.map((line) => ({ ...line, netAmountMinor: line.baseNetAmountMinor, taxAmountMinor: line.baseTaxAmountMinor }))
    : lines;
  const baseTotalMinor = converted ? converted.baseTotalMinor : transaction.totalMinor;
  if (converted) {
    if (baseTotalMinor <= 0) throw new Error("The base-currency equivalent of this transaction is zero.");
    sqlite.prepare("UPDATE bank_transactions SET base_total_minor = ? WHERE id = ?").run(baseTotalMinor, transaction.id);
  }
  const bankCurrencyAmount = rate ? transaction.totalMinor : null;

  const journalLines: JournalLineInput[] = [];
  if (transaction.type === "money_in") {
    journalLines.push({
      accountId: transaction.bankLedgerAccountId,
      description: transaction.description,
      debitMinor: baseTotalMinor,
      reference: transaction.transactionNumber,
      currencyAmountMinor: bankCurrencyAmount,
    });
    for (const line of baseLines) {
      journalLines.push({
        accountId: line.accountId,
        description: line.description,
        creditMinor: line.netAmountMinor,
        projectId: line.projectId,
        reference: transaction.transactionNumber,
      });
      if (line.taxAmountMinor > 0) {
        const taxAccountId = taxById.get(line.taxCodeId)?.sales_tax_account_id;
        if (!taxAccountId) throw new Error("Output VAT account is not configured for the selected tax code.");
        journalLines.push({
          accountId: taxAccountId,
          description: `${line.description} · Output VAT`,
          creditMinor: line.taxAmountMinor,
          reference: transaction.transactionNumber,
        });
      }
    }
  } else {
    for (const line of baseLines) {
      const taxCode = taxById.get(line.taxCodeId);
      journalLines.push({
        accountId: line.accountId,
        description: line.description,
        debitMinor: line.netAmountMinor + (taxCode?.is_recoverable ? 0 : line.taxAmountMinor),
        projectId: line.projectId,
        reference: transaction.transactionNumber,
      });
      if (line.taxAmountMinor > 0 && taxCode?.is_recoverable) {
        const taxAccountId = taxCode.purchase_tax_account_id;
        if (!taxAccountId) throw new Error("Input VAT account is not configured for the selected tax code.");
        journalLines.push({
          accountId: taxAccountId,
          description: `${line.description} · Input VAT`,
          debitMinor: line.taxAmountMinor,
          reference: transaction.transactionNumber,
        });
      }
    }
    journalLines.push({
      accountId: transaction.bankLedgerAccountId,
      description: transaction.description,
      creditMinor: baseTotalMinor,
      reference: transaction.transactionNumber,
      currencyAmountMinor: bankCurrencyAmount === null ? null : -bankCurrencyAmount,
    });
  }
  return postTransaction(sqlite, {
    sourceType: "bank_transaction",
    sourceId: transaction.id,
    date: transaction.date,
    description: `Bank Transaction ${transaction.transactionNumber}`,
    lines: journalLines,
    // The save checked them; a posted one may keep an account made inactive since.
    keptAccountIds: [transaction.bankLedgerAccountId, ...lines.map((line) => line.accountId)],
  });
}

type StoredTransaction = {
  id: string; transaction_number: string; date: string; tax_date: string; type: "money_in" | "money_out"; total_minor: number;
  description: string; contact_name: string | null; supply_emirate: string | null; ledger_account_id: string;
};

/**
 * What the VAT return and the FTA audit file list are sales and purchases:
 * lines on an income or cost account, and whatever has a real VAT code. The
 * owner's money, a loan, a deposit or paying the VAT itself are neither.
 */
function vatLines(sqlite: Database.Database, transactionId: string) {
  return (sqlite.prepare(`
    SELECT l.id, l.tax_code_id AS taxCodeId, l.project_id AS projectId, l.net_amount_minor AS netAmountMinor, l.tax_amount_minor AS taxAmountMinor
    FROM bank_transaction_lines l INNER JOIN accounts a ON a.id = l.account_id INNER JOIN tax_codes tc ON tc.id = l.tax_code_id
    WHERE l.bank_transaction_id = ? AND (a.type IN ('income', 'expense') OR tc.vat_category IS NOT 'out_of_scope') ORDER BY l.position
  `).all(transactionId) as { id: string; taxCodeId: string; projectId: string | null; netAmountMinor: number; taxAmountMinor: number }[])
    .map((line) => ({ ...line, kept: true }));
}

/** Writes the VAT rows of a posted transaction from what is stored of it. */
function recordBankTransactionTax(sqlite: Database.Database, transactionId: string, row: StoredTransaction) {
  const rate = bankTransactionRate(sqlite, transactionId);
  replaceTaxEntries(sqlite, {
    sourceType: "bank_transaction", sourceId: transactionId, sourceNumber: row.transaction_number, partyName: row.contact_name,
    taxDate: row.tax_date, direction: row.type === "money_in" ? "sales" : "purchases", supplyEmirate: row.supply_emirate,
    ...(rate ? { rate } : {}),
  }, vatLines(sqlite, transactionId));
}

/**
 * Posts a transaction as it is stored: its ledger entry and its VAT rows.
 * `keepTaxEntries`: only the ledger, for a change that leaves the VAT of a
 * finalized return alone.
 */
export function postStoredBankTransaction(sqlite: Database.Database, transactionId: string, { keepTaxEntries = false } = {}) {
  const row = sqlite.prepare(`
    SELECT bt.*, ba.ledger_account_id FROM bank_transactions bt INNER JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ?
  `).get(transactionId) as StoredTransaction;
  const lines = sqlite.prepare(`
    SELECT account_id AS accountId, tax_code_id AS taxCodeId, project_id AS projectId, description, net_amount_minor AS netAmountMinor, tax_amount_minor AS taxAmountMinor
    FROM bank_transaction_lines WHERE bank_transaction_id = ? ORDER BY position
  `).all(transactionId) as PostingLine[];
  const posted = postBankTransaction(sqlite, {
    id: transactionId, transactionNumber: row.transaction_number, bankLedgerAccountId: row.ledger_account_id,
    date: row.date, type: row.type, totalMinor: row.total_minor, description: row.description,
  }, lines);
  if (!keepTaxEntries) recordBankTransactionTax(sqlite, transactionId, row);
  return posted;
}

/**
 * Changes a posted transaction, in an edit or by Find & recode: the old entry
 * and its VAT rows are reversed on their own day, `change` writes the new
 * header and lines, and they are posted under the same number.
 */
export function repostBankTransaction(
  sqlite: Database.Database,
  transaction: { id: string; number: string; type: "money_in" | "money_out"; taxDate: string },
  change: () => void,
  options: { keepTaxEntries?: boolean } = {},
) {
  // One posted before the emirate was written on it: the new VAT rows keep it, unless `change` writes another.
  keepSupplyEmirate(sqlite, "bank_transaction", transaction.id);
  const amendment = supersedePosting(sqlite, {
    sourceType: "bank_transaction", documentId: transaction.id, documentLabel: transaction.type === "money_in" ? "receipt" : "payment",
    documentNumber: transaction.number, taxDate: transaction.taxDate, ...options,
  });
  change();
  const posted = postStoredBankTransaction(sqlite, transaction.id, options);
  // Taken off an account payroll keeps: after the new entry, so what stays on it counts.
  afterOldEntryVoided(sqlite, { sourceType: "bank_transaction_amendment", sourceId: amendment.revisionId });
  // A completed reconciliation goes on standing on the entry that counts now.
  sqlite.prepare("UPDATE bank_reconciliation_items SET journal_entry_id = ? WHERE journal_entry_id = ?").run(posted.id, amendment.supersededEntryId);
  return amendment;
}
