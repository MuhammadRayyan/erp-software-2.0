import { assertUnchanged } from "@/modules/shared/record-version";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertSavePermission, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import { addMinor, splitTaxInclusive } from "@/modules/accounting/calculations/money";
import { convertDocumentLinesToBase, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { rememberTypedRate, resolveRateSnapshot } from "@/modules/currency/validation";
import { hasRate } from "@/modules/currency/rates";
import { bankAccountCurrency } from "./bank-currency";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { reverseTransaction } from "@/modules/accounting/services/posting-service";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { bankTransactionInputSchema, type BankTransactionInput, type BankTransactionIntent } from "./bank-transaction-input";
import { postBankTransaction } from "./bank-transaction-posting";
import { replaceTaxEntries, reverseTaxEntries } from "@/modules/tax/tax-entry-service";
import { assertVatDateUnlocked, assertVatSourceUnlocked } from "@/modules/tax/tax-lock-service";
import { recordMatchItems, releaseStatementMatchesForSource } from "./matching-service";
import { reachesApprovalLimit } from "@/modules/approvals/approval-constants";
import { approvalLimit, assertMayPostAlone } from "@/modules/approvals/approval-policy";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { afterOldEntryVoided, assertNotPayrollAccount } from "@/modules/payroll/services/payroll-control-accounts";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];
type StoredLine = {
  id: string; accountId: string; taxCodeId: string; projectId: string | null;
  description: string; netAmountMinor: number; taxAmountMinor: number;
  grossAmountMinor: number; position: number;
};

function prepareLines(sqlite: Sqlite, data: ReturnType<typeof bankTransactionInputSchema.parse>, bankLedgerId: string, minorUnit: number) {
  const taxRows = sqlite.prepare(`
    SELECT id, rate_basis_points, direction, vat_category, is_recoverable,
      sales_tax_account_id, purchase_tax_account_id
    FROM tax_codes WHERE is_active = 1
  `).all() as { id: string; rate_basis_points: number; direction: string; vat_category: string | null; is_recoverable: number; sales_tax_account_id: string | null; purchase_tax_account_id: string | null }[];
  const taxById = new Map(taxRows.map((row) => [row.id, row]));
  const accountRows = sqlite.prepare("SELECT id, type, subtype FROM accounts WHERE is_active = 1").all() as { id: string; type: string; subtype: string }[];
  const accounts = new Map(accountRows.map((row) => [row.id, row]));
  assertNotPayrollAccount(sqlite, data.lines.map((line) => line.accountId));
  const projects = new Set((sqlite.prepare("SELECT id FROM projects WHERE is_active = 1 AND status <> 'cancelled'").all() as { id: string }[]).map((row) => row.id));
  return data.lines.map((line, position): StoredLine => {
    const account = accounts.get(line.accountId);
    if (!account) throw new Error("An account on a line is missing or inactive.");
    if (account.id === bankLedgerId || ["bank", "cash"].includes(account.subtype)) {
      throw new Error("Use a transfer to move money between bank or cash accounts.");
    }
    if (["accounts_receivable", "accounts_payable"].includes(account.subtype)) {
      throw new Error("Use a receipt or a payment for money customers owe you or you owe suppliers.");
    }
    if (line.projectId && !projects.has(line.projectId)) throw new Error("The selected project is missing or cancelled.");
    const tax = taxById.get(line.taxCodeId);
    if (!tax) throw new Error("A selected tax code is missing or inactive.");
    const direction = data.type === "money_in" ? "sales" : "purchases";
    if (![direction, "both"].includes(tax.direction)) throw new Error(`The selected tax code cannot be used for ${direction}.`);
    if (!tax.vat_category) throw new Error("The selected tax code needs a VAT category before posting.");
    if (tax.vat_category === "reverse_charge") throw new Error("Use a purchase invoice for reverse-charge purchases.");
    if (tax.vat_category === "import") throw new Error("Use a purchase invoice for imported goods so import VAT is recorded correctly.");
    if (tax.rate_basis_points > 0) {
      if (data.type === "money_out" && tax.is_recoverable && !tax.purchase_tax_account_id) {
        throw new Error("Input VAT account is not configured for the selected tax code.");
      }
      if (data.type === "money_in" && !tax.sales_tax_account_id) {
        throw new Error("Output VAT account is not configured for the selected tax code.");
      }
    }
    const grossAmountMinor = parseCurrencyAmountToMinor(line.amount, minorUnit, "Amount");
    const split = splitTaxInclusive(grossAmountMinor, tax.rate_basis_points);
    return {
      id: randomUUID(), accountId: line.accountId, taxCodeId: line.taxCodeId,
      projectId: line.projectId || null, description: line.description,
      netAmountMinor: split.netMinor, taxAmountMinor: split.taxMinor,
      grossAmountMinor, position,
    };
  });
}

function validateStatementLine(
  sqlite: Sqlite,
  statementLineId: string,
  bankAccountId: string,
  type: "money_in" | "money_out",
  totalMinor: number,
  transactionId?: string,
) {
  const row = sqlite.prepare(`
    SELECT bsl.bank_account_id, bsl.amount_minor, bsl.match_status,
      bt.id AS reserved_transaction_id
    FROM bank_statement_lines bsl
    LEFT JOIN bank_transactions bt ON bt.statement_line_id = bsl.id
    WHERE bsl.id = ?
  `).get(statementLineId) as {
    bank_account_id: string; amount_minor: number; match_status: string;
    reserved_transaction_id: string | null;
  } | undefined;
  if (!row || row.bank_account_id !== bankAccountId) throw new Error("This statement line belongs to another bank account.");
  if (row.match_status !== "unmatched") throw new Error("Statement line is no longer unmatched.");
  if (row.reserved_transaction_id && row.reserved_transaction_id !== transactionId) {
    throw new Error("Statement line is already attached to another draft transaction.");
  }
  const expected = type === "money_in" ? totalMinor : -totalMinor;
  if (row.amount_minor !== expected) throw new Error("The transaction total and type must match the statement line.");
}

function insertLines(sqlite: Sqlite, transactionId: string, lines: StoredLine[]) {
  const insert = sqlite.prepare(`
    INSERT INTO bank_transaction_lines (
      id, bank_transaction_id, account_id, tax_code_id, project_id, description,
      net_amount_minor, tax_amount_minor, gross_amount_minor, position
    ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `);
  for (const line of lines) insert.run(line.id, transactionId, line.accountId, line.taxCodeId,
    line.projectId, line.description, line.netAmountMinor, line.taxAmountMinor,
    line.grossAmountMinor, line.position);
}

/**
 * Other money follows the approval rules too: money out that of payments, money
 * in that of receipts (as refunds do). It has no approval queue: whoever needs
 * approval saves a draft, and someone who doesn't posts it.
 */
const approvalRuleOf = { money_in: "receipt", money_out: "supplier_payment" } as const;

/** The `approvalLimit` of each kind, for the form. */
export function bankTransactionApprovalLimits(businessId: string, userId: string) {
  return { money_in: approvalLimit(businessId, userId, approvalRuleOf.money_in), money_out: approvalLimit(businessId, userId, approvalRuleOf.money_out) };
}

/** Whether someone else has to post this draft, as `saveBankTransaction` decides it. */
export const draftBankTransactionNeedsApprover = (businessId: string, userId: string, transaction: Record<string, unknown>) =>
  !transaction.statement_line_id && reachesApprovalLimit(bankTransactionApprovalLimits(businessId, userId)[transaction.type as "money_in" | "money_out"], Number(transaction.base_total_minor));

export function saveBankTransaction(
  businessId: string,
  userId: string,
  input: BankTransactionInput,
  intent: BankTransactionIntent,
  transactionId?: string,
  options?: { /** A draft posted as it was saved: nothing in `input` is new. */ asSaved?: boolean },
) {
  if (options?.asSaved && transactionId) assertMutationPermission(businessId, userId, "banking", "post");
  else assertSavePermission(businessId, userId, "banking", transactionId, intent);
  const data = bankTransactionInputSchema.parse(input);
  const context = getBusinessDb(businessId, userId);
  const id = transactionId ?? randomUUID();
  const now = new Date().toISOString();
  const taxDate = data.taxDate || data.date;
  context.sqlite.transaction(() => {
    const bank = context.sqlite.prepare(`
      SELECT ba.id, ba.currency_code, ba.ledger_account_id, ba.is_active,
        a.is_active AS ledger_active
      FROM bank_accounts ba INNER JOIN accounts a ON a.id = ba.ledger_account_id
      WHERE ba.id = ?
    `).get(data.bankAccountId) as {
      id: string; currency_code: string; ledger_account_id: string; is_active: number; ledger_active: number;
    } | undefined;
    if (!bank || !bank.is_active || !bank.ledger_active) throw new Error("Choose an active bank account.");
    const bankCurrency = bankAccountCurrency(context.sqlite, bank.id);
    const current = transactionId ? context.sqlite.prepare(`
      SELECT transaction_number, document_status, date FROM bank_transactions WHERE id = ?
    `).get(transactionId) as { transaction_number: string; document_status: string; date: string } | undefined : undefined;
    if (transactionId && !current) throw new Error("Bank transaction not found.");
    if (transactionId) assertUnchanged(context.sqlite, "bank_transactions", transactionId, data.version, data.type === "money_in" ? "receipt" : "payment");
    if (current && current.document_status !== "draft") throw new Error("Only draft bank transactions can be edited.");
    if (current) {
      assertDateNotLocked(context.sqlite, current.date, "Bank transaction");
    }
    assertDateNotLocked(context.sqlite, data.date, "Bank transaction");
    const lines = prepareLines(context.sqlite, data, bank.ledger_account_id, bankCurrency.minorUnit);
    const totalMinor = addMinor(lines.map((line) => line.grossAmountMinor));
    // Amounts are in the bank account's currency; a foreign account also keeps
    // the rate (the Central Bank's when VAT applies, else the bank's) and base total.
    const rate = resolveRateSnapshot(context.sqlite, {
      currencyCode: bankCurrency.code,
      exchangeRateToBase: data.exchangeRateToBase,
      exchangeRateDate: data.exchangeRateDate,
      exchangeRateSource: data.exchangeRateSource,
      relevantDate: taxDate,
      taxCodeIds: lines.map((line) => line.taxCodeId),
      enforceVatPolicy: true,
      bankRate: true,
      draft: intent === "draft",
    });
    const baseTotalMinor = convertDocumentLinesToBase(lines, rate).baseTotalMinor;
    if (intent === "post") {
      rememberTypedRate(context.sqlite, businessId, userId, rate, { typed: data.exchangeRateSource === "Typed", wasDraft: Boolean(current), relevantDate: taxDate, bankRate: true });
      assertVatDateUnlocked(context.sqlite, taxDate, lines.map((line) => line.taxCodeId));
    }
    if (data.statementLineId) validateStatementLine(context.sqlite, data.statementLineId,
      data.bankAccountId, data.type, totalMinor, transactionId);
    // On a statement line the money has moved already, so recording it needs nobody's approval.
    if (intent === "post" && !data.statementLineId) assertMayPostAlone(businessId, userId, approvalRuleOf[data.type], baseTotalMinor, context.sqlite);
    const transactionNumber = current?.transaction_number ?? allocateNumber(context.sqlite, "bankTransaction");
    if (current) {
      context.sqlite.prepare("DELETE FROM bank_transaction_lines WHERE bank_transaction_id = ?").run(id);
      context.sqlite.prepare(`
        UPDATE bank_transactions SET bank_account_id = ?, date = ?, tax_date = ?, supply_emirate = ?, type = ?, contact_name = ?, reference = ?,
          description = ?, total_minor = ?, exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ?,
          base_total_minor = ?, statement_line_id = ?, document_status = ?,
          updated_at = ?, posted_at = ? WHERE id = ?
      `).run(data.bankAccountId, data.date, taxDate, data.supplyEmirate || null, data.type, data.contactName || null, data.reference || null, data.description,
        totalMinor, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, baseTotalMinor,
        data.statementLineId || null, intent === "post" ? "posted" : "draft",
        now, intent === "post" ? now : null, id);
    } else {
      assertDocumentCapacity(businessId, context.sqlite, "bank_transactions");
      context.sqlite.prepare(`
        INSERT INTO bank_transactions (
          id, transaction_number, bank_account_id, date, tax_date, supply_emirate, type, contact_name, reference, description,
          total_minor, exchange_rate_to_base, exchange_rate_date, exchange_rate_source, base_total_minor,
          statement_line_id, document_status, created_by, created_at,
          updated_at, posted_at, voided_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, NULL)
      `).run(id, transactionNumber, data.bankAccountId, data.date, taxDate, data.supplyEmirate || null, data.type,
        data.contactName || null, data.reference || null, data.description, totalMinor,
        rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, baseTotalMinor,
        data.statementLineId || null,
        intent === "post" ? "posted" : "draft", userId, now, now,
        intent === "post" ? now : null);
    }
    insertLines(context.sqlite, id, lines);
    if (intent === "post") {
      postBankTransaction(context.sqlite, {
        id, transactionNumber, bankLedgerAccountId: bank.ledger_account_id,
        date: data.date, type: data.type, totalMinor, description: data.description,
      }, lines);
      replaceTaxEntries(context.sqlite, {
        sourceType: "bank_transaction", sourceId: id, sourceNumber: transactionNumber, partyName: data.contactName || null,
        taxDate, direction: data.type === "money_in" ? "sales" : "purchases",
        supplyEmirate: data.supplyEmirate || null,
        ...(bankCurrency.isBase ? {} : { rate }),
      }, lines);
      if (data.statementLineId) {
        const linked = context.sqlite.prepare(`
          UPDATE bank_statement_lines SET match_status = 'created',
            matched_source_type = 'bank_transaction', matched_source_id = ?
          WHERE id = ? AND match_status = 'unmatched'
        `).run(id, data.statementLineId);
        if (linked.changes === 1) {
          recordMatchItems(context.sqlite, data.statementLineId, data.bankAccountId, [{ sourceType: "bank_transaction", sourceId: id }]);
        }
      }
    }
    recordActivity(businessId, {
      userId,
      action: intent === "post" ? "posted" : transactionId ? "updated" : "created",
      entityType: "bank_transaction",
      entityId: id,
      entityNumber: transactionNumber,
      summary: `${intent === "post" ? "Posted" : transactionId ? "Updated draft" : "Created draft"} bank transaction ${transactionNumber}: ${data.type === "money_in" ? "money in" : "money out"} ${bankCurrency.code} ${minorToDecimalString(totalMinor, bankCurrency.code, bankCurrency.minorUnit)}`,
      details: { type: data.type, totalMinor, currency: bankCurrency.code, bankAccountId: data.bankAccountId, date: data.date, ...(data.contactName ? { name: data.contactName } : {}) },
      sqlite: context.sqlite,
    });
  }).immediate();
  return id;
}

export function getBankTransaction(businessId: string, userId: string, transactionId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const transaction = sqlite.prepare(`
    SELECT bt.*, ba.name AS bank_account_name, ba.currency_code, ba.ledger_account_id, a.name AS ledger_name, bsl.match_status AS statement_status
    FROM bank_transactions bt
    INNER JOIN bank_accounts ba ON ba.id = bt.bank_account_id
    INNER JOIN accounts a ON a.id = ba.ledger_account_id
    LEFT JOIN bank_statement_lines bsl ON bsl.id = bt.statement_line_id
    WHERE bt.id = ?
  `).get(transactionId) as Record<string, unknown> | undefined;
  if (!transaction) return null;
  const lines = sqlite.prepare(`
    SELECT btl.*, a.name AS account_name, tc.name AS tax_name,
      p.code AS project_code, p.name AS project_name
    FROM bank_transaction_lines btl
    INNER JOIN accounts a ON a.id = btl.account_id
    LEFT JOIN tax_codes tc ON tc.id = btl.tax_code_id
    LEFT JOIN projects p ON p.id = btl.project_id
    WHERE btl.bank_transaction_id = ? ORDER BY btl.position
  `).all(transactionId) as Record<string, unknown>[];
  const journals = sqlite.prepare(`
    SELECT id, entry_number, source_type, date FROM journal_entries
    WHERE source_id = ? AND source_type IN ('bank_transaction', 'bank_transaction_void')
    ORDER BY CASE source_type WHEN 'bank_transaction' THEN 0 ELSE 1 END
  `).all(transactionId) as { id: string; entry_number: string; source_type: string; date: string }[];
  return { transaction, lines, journals };
}

export function bankTransactionToInput(record: NonNullable<ReturnType<typeof getBankTransaction>>): BankTransactionInput {
  const transaction = record.transaction;
  return {
    bankAccountId: String(transaction.bank_account_id),
    date: String(transaction.date),
    taxDate: transaction.tax_date === transaction.date ? "" : String(transaction.tax_date),
    supplyEmirate: String(transaction.supply_emirate ?? "") as BankTransactionInput["supplyEmirate"],
    type: transaction.type as "money_in" | "money_out",
    contactName: String(transaction.contact_name ?? ""),
    reference: String(transaction.reference ?? ""),
    description: String(transaction.description),
    statementLineId: String(transaction.statement_line_id ?? ""),
    exchangeRateToBase: hasRate(String(transaction.exchange_rate_to_base ?? "")) ? String(transaction.exchange_rate_to_base) : "",
    exchangeRateDate: String(transaction.exchange_rate_date ?? ""),
    exchangeRateSource: transaction.exchange_rate_source as "Base" | "Manual" | "CBUAE",
    lines: record.lines.map((line) => ({
      accountId: String(line.account_id), taxCodeId: String(line.tax_code_id ?? ""),
      projectId: String(line.project_id ?? ""), description: line.description === transaction.description ? "" : String(line.description),
      amount: minorToDecimalString(Number(line.gross_amount_minor), String(transaction.currency_code ?? "AED")),
    })),
  };
}

/** Posts a draft as it was saved (from its page). */
export function postDraftBankTransaction(businessId: string, userId: string, transactionId: string) {
  assertMutationPermission(businessId, userId, "banking", "post");
  const record = getBankTransaction(businessId, userId, transactionId);
  if (!record) throw new Error("Bank transaction not found.");
  if (record.transaction.document_status !== "draft") throw new Error("Only a draft bank transaction can be posted.");
  return saveBankTransaction(businessId, userId, bankTransactionToInput(record), "post", transactionId, { asSaved: true });
}

export function voidBankTransaction(businessId: string, userId: string, transactionId: string) {
  assertMutationPermission(businessId, userId, "banking", "delete");
  const context = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  context.sqlite.transaction(() => {
    const transaction = context.sqlite.prepare(`
      SELECT transaction_number, document_status, statement_line_id, date, tax_date
      FROM bank_transactions WHERE id = ?
    `).get(transactionId) as { transaction_number: string; document_status: string; statement_line_id: string | null; date: string; tax_date: string } | undefined;
    if (!transaction) throw new Error("Bank transaction not found.");
    if (transaction.document_status !== "posted") throw new Error("Only a posted bank transaction can be voided.");
    assertDateNotLocked(context.sqlite, transaction.date, "Bank transaction");
    assertDateNotLocked(context.sqlite, getBusinessTodayIso(), "Bank transaction void");
    assertVatSourceUnlocked(context.sqlite, "bank_transaction", transactionId, transaction.tax_date);
    releaseStatementMatchesForSource(context.sqlite, "bank_transaction", transactionId,
      "This bank transaction is in a completed reconciliation and can’t be voided.");
    reverseTransaction(context.sqlite, {
      originalSourceType: "bank_transaction", originalSourceId: transactionId,
      reversalSourceType: "bank_transaction_void", reversalSourceId: transactionId,
      date: getBusinessTodayIso(), description: `Reverse Bank Transaction ${transaction.transaction_number}`,
    });
    afterOldEntryVoided(context.sqlite, { sourceType: "bank_transaction_void", sourceId: transactionId });
    reverseTaxEntries(context.sqlite, { originalSourceType: "bank_transaction", sourceId: transactionId, reversalSourceType: "bank_transaction_void", taxDate: getBusinessTodayIso() });
    context.sqlite.prepare("UPDATE bank_transactions SET document_status = 'void', statement_line_id = NULL, voided_at = ?, updated_at = ? WHERE id = ?")
      .run(now, now, transactionId);
    recordActivity(businessId, {
      userId,
      action: "voided",
      entityType: "bank_transaction",
      entityId: transactionId,
      entityNumber: transaction.transaction_number,
      summary: `Voided bank transaction ${transaction.transaction_number}`,
      sqlite: context.sqlite,
    });
  }).immediate();
}

/** Deletes a draft and its attachments. A statement line it was made from can be used again. */
export function deleteDraftBankTransaction(businessId: string, userId: string, transactionId: string) {
  assertMutationPermission(businessId, userId, "banking", "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  sqlite.transaction(() => {
    const transaction = sqlite.prepare("SELECT transaction_number, document_status FROM bank_transactions WHERE id = ?")
      .get(transactionId) as { transaction_number: string; document_status: string } | undefined;
    if (!transaction) throw new Error("Bank transaction not found.");
    if (transaction.document_status !== "draft") throw new Error("Only a draft bank transaction can be deleted.");
    files = detachDocumentAttachmentsInTransaction(sqlite, "bank_transaction", transactionId);
    sqlite.prepare("DELETE FROM bank_transactions WHERE id = ?").run(transactionId);
    recordActivity(businessId, {
      userId,
      action: "deleted",
      entityType: "bank_transaction",
      entityId: transactionId,
      entityNumber: transaction.transaction_number,
      summary: `Deleted draft bank transaction ${transaction.transaction_number}`,
      sqlite,
    });
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}
