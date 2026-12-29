import { assertUnchanged } from "@/modules/shared/record-version";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertSavePermission, assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { minorToDecimalString, getBusinessTodayIso } from "@/core/format";
import { addMinor, splitTaxInclusive } from "@/modules/accounting/calculations/money";
import { convertDocumentLinesToBase, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { rateOfPostedEdit, rememberTypedRate, resolveRateSnapshot } from "@/modules/currency/validation";
import { hasRate, typedRateNote } from "@/modules/currency/rates";
import { bankAccountCurrency } from "./bank-currency";
import { allocateOtherMoneyDraftNumber, otherMoneyNumberAtPosting } from "@/modules/accounting/services/numbering-service";
import { keepLineIds, listAmendmentHistory, postingFingerprint } from "@/modules/accounting/services/posting-amendment-service";
import { reverseTransaction } from "@/modules/accounting/services/posting-service";
import { assertDateNotLocked, closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { bankTransactionInputSchema, type BankTransactionInput, type BankTransactionIntent } from "./bank-transaction-input";
import { postStoredBankTransaction, repostBankTransaction } from "./bank-transaction-posting";
import { defaultSupplyEmirate, postedSupplyEmirate, reverseTaxEntries } from "@/modules/tax/tax-entry-service";
import { assertVatDateUnlocked, assertVatSourceUnlocked, isVatDateLocked, isVatSourceLocked } from "@/modules/tax/tax-lock-service";
import { assertSourceNotReconciled, recordMatchItems, releaseStatementMatchesForSource } from "./matching-service";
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

type Input = ReturnType<typeof bankTransactionInputSchema.parse>;
/** The lines of the posted transaction being edited: their accounts, tax codes and projects may be inactive since. */
type LineBefore = Pick<StoredLine, "id" | "accountId" | "taxCodeId" | "projectId" | "netAmountMinor" | "taxAmountMinor">;

const readLines = (sqlite: Sqlite, transactionId: string) => sqlite.prepare(`
  SELECT id, account_id AS accountId, tax_code_id AS taxCodeId, project_id AS projectId, net_amount_minor AS netAmountMinor, tax_amount_minor AS taxAmountMinor
  FROM bank_transaction_lines WHERE bank_transaction_id = ? ORDER BY position
`).all(transactionId) as LineBefore[];

function prepareLines(sqlite: Sqlite, data: Input, bankLedgerId: string, minorUnit: number, before: readonly LineBefore[]) {
  const kept = { accounts: new Set(before.map((line) => line.accountId)), taxCodes: new Set(before.map((line) => line.taxCodeId)), projects: new Set(before.map((line) => line.projectId)) };
  const taxRows = sqlite.prepare(`
    SELECT id, rate_basis_points, direction, vat_category, is_recoverable,
      sales_tax_account_id, purchase_tax_account_id, is_active
    FROM tax_codes
  `).all() as { id: string; is_active: number; rate_basis_points: number; direction: string; vat_category: string | null; is_recoverable: number; sales_tax_account_id: string | null; purchase_tax_account_id: string | null }[];
  const taxById = new Map(taxRows.filter((row) => row.is_active || kept.taxCodes.has(row.id)).map((row) => [row.id, row]));
  const accountRows = sqlite.prepare("SELECT id, name, subtype, is_active FROM accounts").all() as { id: string; name: string; subtype: string; is_active: number }[];
  const accounts = new Map(accountRows.map((row) => [row.id, row]));
  const projects = new Set((sqlite.prepare("SELECT id FROM projects WHERE is_active = 1 AND status <> 'cancelled'").all() as { id: string }[]).map((row) => row.id));
  return data.lines.map((line, position): StoredLine => {
    const account = accounts.get(line.accountId);
    if (!account) throw new Error("An account on a line is missing.");
    if (account.id === bankLedgerId) throw new Error("Use a transfer to move money between bank or cash accounts.");
    if (!kept.accounts.has(account.id)) {
      if (!account.is_active) throw new Error(`${account.name} is inactive. Choose another account.`);
      if (["bank", "cash"].includes(account.subtype)) throw new Error("Use a transfer to move money between bank or cash accounts.");
      if (["accounts_receivable", "accounts_payable"].includes(account.subtype)) {
        throw new Error("Use a receipt or a payment for money customers owe you or you owe suppliers.");
      }
    }
    if (line.projectId && !projects.has(line.projectId) && !kept.projects.has(line.projectId)) throw new Error("The selected project is missing or cancelled.");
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

const CLOSED_WORDS = "Only the name, reference and descriptions can be changed.";

/** What the closed month or the finalized VAT return a posted transaction is in holds, and what to do instead; or null. */
function editLock(sqlite: Sqlite, transaction: { id: string; type: string; date: string; tax_date: string }) {
  const instead = `record the difference as a new ${transaction.type === "money_in" ? "receipt" : "payment"}`;
  const closed = closedPeriodText(sqlite, transaction.date);
  if (closed) return `${closed} ${CLOSED_WORDS} For the rest, ${instead} on an open date.`;
  if (!isVatSourceLocked(sqlite, "bank_transaction", transaction.id, transaction.tax_date)) return null;
  return `This VAT period is finalized. ${CLOSED_WORDS} For the rest, reopen the VAT period, or ${instead}.`;
}

const reconciledText = (type: string) => `This ${type === "money_in" ? "receipt" : "payment"} is in a completed bank reconciliation, so its date, account and amount can’t be changed.`;

/** What of a posted transaction can't be changed any more, or null. For its form. */
export function bankTransactionEditLock(businessId: string, userId: string, transaction: Record<string, unknown>): string | null {
  if (transaction.document_status !== "posted") return null;
  const { sqlite } = getBusinessDb(businessId, userId);
  const row = transaction as { id: string; type: string; date: string; tax_date: string };
  const locked = editLock(sqlite, row);
  if (locked) return locked;
  try {
    assertSourceNotReconciled(sqlite, "bank_transaction", row.id, reconciledText(row.type));
    return null;
  } catch (error) { return (error as Error).message; }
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
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = transactionId ?? randomUUID();
  const now = new Date().toISOString();
  const noun = data.type === "money_in" ? "receipt" : "payment";
  sqlite.transaction(() => {
    const current = transactionId ? sqlite.prepare(`
      SELECT bt.*, ba.currency_code FROM bank_transactions bt INNER JOIN bank_accounts ba ON ba.id = bt.bank_account_id WHERE bt.id = ?
    `).get(transactionId) as CurrentTransaction | undefined : undefined;
    if (transactionId && !current) throw new Error("Bank transaction not found.");
    if (current) assertUnchanged(sqlite, "bank_transactions", id, data.version, noun);
    if (current?.document_status === "void") throw new Error(`A void ${noun} can’t be edited. Duplicate it instead.`);
    const posted = current?.document_status === "posted";
    if (posted) assertMutationPermission(businessId, userId, "banking", "post");
    const post = posted || intent === "post";

    const bank = sqlite.prepare(`
      SELECT ba.id, ba.ledger_account_id, ba.is_active, a.is_active AS ledger_active
      FROM bank_accounts ba INNER JOIN accounts a ON a.id = ba.ledger_account_id
      WHERE ba.id = ?
    `).get(data.bankAccountId) as { id: string; ledger_account_id: string; is_active: number; ledger_active: number } | undefined;
    if (!bank || (!(bank.is_active && bank.ledger_active) && !(posted && bank.id === current.bank_account_id))) throw new Error("Choose an active bank account.");
    const bankCurrency = bankAccountCurrency(sqlite, bank.id);
    const before = posted ? readLines(sqlite, id) : [];
    const lines = prepareLines(sqlite, data, bank.ledger_account_id, bankCurrency.minorUnit, before);
    const totalMinor = addMinor(lines.map((line) => line.grossAmountMinor));
    const [hadVat, vatNow] = [hasVat(sqlite, before), hasVat(sqlite, lines)];
    // Without VAT the form doesn't show the tax date, so one stored before stays until the day changes.
    const keepsTaxDate = posted && !hadVat && !vatNow && data.date === current.date;
    const taxDate = data.taxDate || (keepsTaxDate ? current.tax_date : data.date);
    // Posted, it says which emirate its VAT is in: the one chosen, else the business's.
    const emirateBefore = posted ? emirateOf(sqlite, current, before) : null;
    const emirate = !post ? data.supplyEmirate || null
      : hasEmirate(sqlite, data.type, lines) ? data.supplyEmirate || defaultSupplyEmirate(sqlite) : null;
    // Amounts are in the bank account's currency; a foreign account also keeps
    // the rate (the Central Bank's when VAT applies, else the bank's) and base total.
    const rateInput = {
      currencyCode: bankCurrency.code,
      exchangeRateToBase: data.exchangeRateToBase,
      exchangeRateDate: data.exchangeRateDate,
      exchangeRateSource: data.exchangeRateSource,
      relevantDate: taxDate,
      taxCodeIds: lines.map((line) => line.taxCodeId),
      enforceVatPolicy: true,
      bankRate: true,
      draft: !post,
    };
    // A posted one keeps its rate, unless its day changes or VAT is put on it.
    const rate = posted && hadVat === vatNow
      ? rateOfPostedEdit(sqlite, {
        currencyCode: current.currency_code, exchangeRateToBase: current.exchange_rate_to_base, exchangeRateDate: current.exchange_rate_date ?? current.date,
        exchangeRateSource: current.exchange_rate_source, taxDate: current.tax_date,
      }, rateInput, false)
      : resolveRateSnapshot(sqlite, rateInput);
    const baseTotalMinor = convertDocumentLinesToBase(lines, rate).baseTotalMinor;
    // On a statement line the money has moved already, so recording it needs nobody's approval.
    const statementLineId = posted ? current.statement_line_id : data.statementLineId || null;

    const store = (number: string, supplyEmirate: string | null = emirate) => {
      const values = [number, data.bankAccountId, data.date, taxDate, supplyEmirate, data.type, data.contactName || null, data.reference || null, data.description,
        totalMinor, rate.exchangeRateToBase, rate.exchangeRateDate, rate.exchangeRateSource, baseTotalMinor, statementLineId, post ? "posted" : "draft", now, post ? now : null];
      if (current) {
        sqlite.prepare("DELETE FROM bank_transaction_lines WHERE bank_transaction_id = ?").run(id);
        sqlite.prepare(`
          UPDATE bank_transactions SET transaction_number = ?, bank_account_id = ?, date = ?, tax_date = ?, supply_emirate = ?, type = ?, contact_name = ?, reference = ?,
            description = ?, total_minor = ?, exchange_rate_to_base = ?, exchange_rate_date = ?, exchange_rate_source = ?,
            base_total_minor = ?, statement_line_id = ?, document_status = ?, updated_at = ?, posted_at = COALESCE(posted_at, ?) WHERE id = ?
        `).run(...values, id);
      } else {
        assertDocumentCapacity(businessId, sqlite, "bank_transactions");
        sqlite.prepare(`
          INSERT INTO bank_transactions (
            transaction_number, bank_account_id, date, tax_date, supply_emirate, type, contact_name, reference, description,
            total_minor, exchange_rate_to_base, exchange_rate_date, exchange_rate_source, base_total_minor,
            statement_line_id, document_status, updated_at, posted_at, id, created_by, created_at
          ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        `).run(...values, id, userId, now);
      }
      insertLines(sqlite, id, lines);
    };
    const amount = `${bankCurrency.code} ${minorToDecimalString(totalMinor, bankCurrency.code, bankCurrency.minorUnit)}`;
    const details = { type: data.type, totalMinor, currency: bankCurrency.code, bankAccountId: data.bankAccountId, date: data.date, ...(data.contactName ? { name: data.contactName } : {}) };

    if (posted) {
      const booked = (of: { bankAccountId: string; type: string; date: string; taxDate: string; emirate: string | null; rate: string; lines: readonly Omit<LineBefore, "id">[] }) =>
        postingFingerprint({ partyId: [of.bankAccountId, of.type, of.rate].join("|"), date: of.date, taxDate: of.taxDate, supplyEmirate: of.emirate, lines: of.lines });
      const change = booked({ bankAccountId: current.bank_account_id, type: current.type, date: current.date, taxDate: current.tax_date, emirate: emirateBefore, rate: current.exchange_rate_to_base, lines: before })
        !== booked({ bankAccountId: data.bankAccountId, type: data.type, date: data.date, taxDate, emirate: data.supplyEmirate || emirateBefore ? emirate : null, rate: rate.exchangeRateToBase, lines });
      const number = current.transaction_number;
      let journal = "";
      if (change) {
        const locked = editLock(sqlite, current);
        if (locked) throw new Error(locked);
        assertDateNotLocked(sqlite, data.date, "Bank transaction");
        assertVatDateUnlocked(sqlite, taxDate, lines.map((line) => line.taxCodeId));
        assertNotPayrollAccount(sqlite, lines.map((line) => line.accountId));
        assertMayPostAlone(businessId, userId, approvalRuleOf[data.type], Math.max(baseTotalMinor, current.base_total_minor), sqlite, noun);
        const reconciled = reconciledText(current.type);
        if (data.bankAccountId !== current.bank_account_id || data.type !== current.type || totalMinor !== current.total_minor) releaseStatementMatchesForSource(sqlite, "bank_transaction", id, reconciled);
        // Moved past the statement line it is matched to, it would keep that statement from ever agreeing with the books.
        else if (data.date > current.date) releaseStatementMatchesForSource(sqlite, "bank_transaction", id, reconciled, { datedBefore: data.date });
        else if (data.date !== current.date) assertSourceNotReconciled(sqlite, "bank_transaction", id, reconciled);
        const amendment = repostBankTransaction(sqlite, { id, number, type: current.type, taxDate: current.tax_date }, () => store(number));
        // The bank line it was made from is open again, and free for something else.
        sqlite.prepare("UPDATE bank_transactions SET statement_line_id = NULL WHERE id = ? AND statement_line_id IN (SELECT id FROM bank_statement_lines WHERE match_status = 'unmatched')").run(id);
        journal = `; journal ${amendment.supersededEntryNumber} reversed by ${amendment.reversalEntryNumber} and posted again`;
      } else {
        // Words alone: the ledger stays, and the VAT rows only take the name (those a finalized return was made from not even that).
        keepLineIds(lines, before, lines);
        store(number, emirateBefore);
        if (!isVatDateLocked(sqlite, taxDate)) sqlite.prepare("UPDATE tax_entries SET party_name = ? WHERE source_type = 'bank_transaction' AND source_id = ?").run(data.contactName || null, id);
      }
      const was = `${current.currency_code} ${minorToDecimalString(current.total_minor, current.currency_code)}`;
      recordActivity(businessId, {
        userId, action: "updated", entityType: "bank_transaction", entityId: id, entityNumber: number,
        summary: `Updated ${noun} ${number}${was === amount ? "" : ` from ${was} to ${amount}`}${journal}`,
        details: { ...details, before: { type: current.type, totalMinor: current.total_minor, currency: current.currency_code, bankAccountId: current.bank_account_id, date: current.date, name: current.contact_name, lines: before } },
        sqlite,
      });
      return;
    }

    assertDateNotLocked(sqlite, data.date, "Bank transaction");
    assertNotPayrollAccount(sqlite, lines.map((line) => line.accountId));
    if (post) {
      rememberTypedRate(sqlite, businessId, userId, rate, rateInput);
      assertVatDateUnlocked(sqlite, taxDate, lines.map((line) => line.taxCodeId));
      if (!statementLineId) assertMayPostAlone(businessId, userId, approvalRuleOf[data.type], baseTotalMinor, sqlite);
    }
    if (statementLineId) validateStatementLine(sqlite, statementLineId, data.bankAccountId, data.type, totalMinor, transactionId);
    const transactionNumber = post ? otherMoneyNumberAtPosting(sqlite, current?.transaction_number ?? null)
      : current?.transaction_number ?? allocateOtherMoneyDraftNumber(sqlite, data.type);
    store(transactionNumber);
    if (post) {
      postStoredBankTransaction(sqlite, id);
      if (statementLineId) {
        const linked = sqlite.prepare(`
          UPDATE bank_statement_lines SET match_status = 'created',
            matched_source_type = 'bank_transaction', matched_source_id = ?
          WHERE id = ? AND match_status = 'unmatched'
        `).run(id, statementLineId);
        if (linked.changes === 1) recordMatchItems(sqlite, statementLineId, data.bankAccountId, [{ sourceType: "bank_transaction", sourceId: id }]);
      }
    }
    recordActivity(businessId, {
      userId,
      action: post ? "posted" : transactionId ? "updated" : "created",
      entityType: "bank_transaction",
      entityId: id,
      entityNumber: transactionNumber,
      summary: `${post ? "Posted" : transactionId ? "Updated draft" : "Created draft"} bank transaction ${transactionNumber}: ${data.type === "money_in" ? "money in" : "money out"} ${amount}${typedRateNote(rate)}`,
      details,
      sqlite,
    });
  }).immediate();
  return id;
}

type CurrentTransaction = {
  transaction_number: string; document_status: string; date: string; tax_date: string; type: "money_in" | "money_out"; supply_emirate: string | null;
  bank_account_id: string; currency_code: string; statement_line_id: string | null; contact_name: string | null; total_minor: number; base_total_minor: number;
  exchange_rate_to_base: string; exchange_rate_date: string | null; exchange_rate_source: string; id: string;
};

/** Whether a line has a real VAT code: then the Central Bank's rate counts, not the bank's. */
const hasVat = (sqlite: Sqlite, lines: readonly { taxCodeId: string }[]) => Boolean(sqlite.prepare(`
  SELECT 1 FROM tax_codes WHERE id IN (SELECT value FROM json_each(?)) AND vat_category IS NOT 'out_of_scope' LIMIT 1
`).get(JSON.stringify(lines.map((line) => line.taxCodeId))));

/** Whether the VAT return asks for an emirate: only for sales with the standard rate. */
const hasEmirate = (sqlite: Sqlite, type: string, lines: readonly { taxCodeId: string }[]) => type === "money_in" && Boolean(sqlite.prepare(`
  SELECT 1 FROM tax_codes WHERE id IN (SELECT value FROM json_each(?)) AND vat_category = 'standard' LIMIT 1
`).get(JSON.stringify(lines.map((line) => line.taxCodeId))));

/** The emirate the VAT of a posted one is in; one from before has it only on its VAT rows. */
const emirateOf = (sqlite: Sqlite, transaction: { id: string; type: string; supply_emirate: string | null }, lines: readonly { taxCodeId: string }[]) =>
  hasEmirate(sqlite, transaction.type, lines) ? transaction.supply_emirate ?? postedSupplyEmirate(sqlite, "bank_transaction", transaction.id) : null;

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
    SELECT btl.*, a.name AS account_name, tc.name AS tax_name, tc.vat_category,
      p.code AS project_code, p.name AS project_name
    FROM bank_transaction_lines btl
    INNER JOIN accounts a ON a.id = btl.account_id
    LEFT JOIN tax_codes tc ON tc.id = btl.tax_code_id
    LEFT JOIN projects p ON p.id = btl.project_id
    WHERE btl.bank_transaction_id = ? ORDER BY btl.position
  `).all(transactionId) as Record<string, unknown>[];
  if (transaction.document_status !== "draft") {
    transaction.supply_emirate = emirateOf(sqlite, transaction as Parameters<typeof emirateOf>[1], lines.map((line) => ({ taxCodeId: String(line.tax_code_id) })));
  }
  const journals = sqlite.prepare(`
    SELECT id, entry_number, source_type, date FROM journal_entries
    WHERE source_id = ? AND source_type IN ('bank_transaction', 'bank_transaction_void')
    ORDER BY CASE source_type WHEN 'bank_transaction' THEN 0 ELSE 1 END
  `).all(transactionId) as { id: string; entry_number: string; source_type: string; date: string }[];
  return { transaction, lines, journals, amendmentJournals: listAmendmentHistory(sqlite, "bank_transaction", transactionId) };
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
    exchangeRateSource: transaction.exchange_rate_source as "Base" | "Manual" | "CBUAE" | "Typed",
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
