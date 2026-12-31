import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import type Database from "better-sqlite3";
import { validIsoDate } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import type { DocumentListQuery } from "@/lib/list-query-params";
import { isPayrollSource, maySeePay, PAYROLL_DAY, payrollSourceSql } from "@/modules/accounting/services/payroll-privacy";
import { journalSourceLabel } from "@/modules/accounting/journal-source";
import { buildLikePattern, resolvePage, resolveSortSql } from "@/modules/shared/list-query-helpers";
import { BANK_AMOUNT_SQL, CURRENT_ENTRIES_SQL } from "./bank-currency";
import { reportEnd } from "@/modules/reports/report-periods";
import { MATCH_SOURCE_TYPES } from "./matching-types";
import type { EntryState } from "./words";

/**
 * The entries of bank and cash accounts with who and what for: one SELECT for
 * the account's list, the report Bank transactions, its PDF and CSV, and the
 * reconciliation. Amounts are in the account's own currency.
 */

/** `receipt_void` and `receipt_superseded` are about the receipt itself. */
const DOC_TYPE = `CASE WHEN je.source_type GLOB '*_void' THEN substr(je.source_type, 1, length(je.source_type) - 5)
  WHEN je.source_type GLOB '*_superseded' THEN substr(je.source_type, 1, length(je.source_type) - 11) ELSE je.source_type END`;
const DOC_ID = "CASE WHEN je.source_type GLOB '*_superseded' THEN substr(je.source_id, 1, instr(je.source_id, ':') - 1) ELSE je.source_id END";

/** One row per entry and account; `where` may use `ba`, `je` and `jl`. */
export const bankEntriesSql = (where: string) => `
  SELECT je.id AS journal_entry_id, je.entry_number, je.date, je.posted_at, je.source_type, je.source_id, je.description AS entry_description,
    ${DOC_TYPE} AS doc_type, ${DOC_ID} AS doc_id,
    ba.id AS bank_account_id, ba.name AS bank_account_name, ba.currency_code, ba.is_cash_account,
    MIN(jl.reference) AS line_reference, MIN(jl.description) AS line_description,
    SUM(MAX(${BANK_AMOUNT_SQL}, 0)) AS money_in_minor, SUM(MAX(-(${BANK_AMOUNT_SQL}), 0)) AS money_out_minor,
    SUM(${BANK_AMOUNT_SQL}) AS amount_minor, SUM(jl.debit_minor - jl.credit_minor) AS base_amount_minor, NULL AS day_state
  FROM bank_accounts ba
  INNER JOIN journal_lines jl ON jl.account_id = ba.ledger_account_id
  INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
  WHERE je.status = 'posted' AND ba.is_owner = 0 AND ${where}
  GROUP BY ba.id, je.id`;

/** The documents behind entries `e`. */
export const ENTRY_JOINS = `
  LEFT JOIN receipts r ON e.doc_type = 'receipt' AND r.id = e.doc_id
  LEFT JOIN supplier_payments sp ON e.doc_type = 'supplier_payment' AND sp.id = e.doc_id
  LEFT JOIN customer_refunds cr ON e.doc_type = 'customer_refund' AND cr.id = e.doc_id
  LEFT JOIN supplier_refunds sr ON e.doc_type = 'supplier_refund' AND sr.id = e.doc_id
  LEFT JOIN bank_transactions bt ON e.doc_type = 'bank_transaction' AND bt.id = e.doc_id
  LEFT JOIN bank_transfers tr ON e.doc_type = 'bank_transfer' AND tr.id = e.doc_id
  LEFT JOIN bank_accounts other ON other.id = CASE WHEN tr.from_bank_account_id = e.bank_account_id THEN tr.to_bank_account_id ELSE tr.from_bank_account_id END
  LEFT JOIN salary_payments sal ON e.doc_type = 'salary_payment' AND sal.id = e.doc_id
  LEFT JOIN employee_advance_repayments er ON e.doc_type = 'employee_advance_repayment' AND er.id = e.doc_id
  LEFT JOIN employee_advances ea ON ea.id = CASE e.doc_type WHEN 'employee_advance' THEN e.doc_id WHEN 'employee_advance_repayment' THEN er.advance_id END
  LEFT JOIN manual_journals mj ON e.doc_type = 'manual_journal' AND mj.id = e.doc_id
  LEFT JOIN customers c ON c.id = COALESCE(r.customer_id, cr.customer_id)
  LEFT JOIN suppliers s ON s.id = COALESCE(sp.supplier_id, sr.supplier_id)`;

const typed = (...columns: string[]) => `COALESCE(${columns.map((column) => `NULLIF(TRIM(${column}), '')`).join(", ")}, NULL)`;
/** Payroll shows its number only: whoever reads the bank may not see who earns what. */
const IS_PAYROLL = `e.doc_type IN ('${PAYROLL_DAY}', 'salary_payment', 'employee_advance', 'employee_advance_repayment')`;
const NUMBER = `COALESCE(r.receipt_number, sp.payment_number, cr.refund_number, sr.refund_number, bt.transaction_number, tr.transfer_number, sal.payment_number, ea.advance_number, CASE WHEN e.doc_type NOT IN ('opening_balance', '${PAYROLL_DAY}') THEN e.entry_number END)`;
const NAME = `COALESCE(c.name, s.name, ${typed("bt.contact_name")}, other.name)`;
const REFERENCE = `COALESCE(${typed("r.reference", "sp.reference", "cr.reference", "sr.reference", "bt.reference", "tr.reference", "mj.reference")},
  CASE WHEN e.doc_type NOT IN (${MATCH_SOURCE_TYPES.map((type) => `'${type}'`).join(", ")}) THEN ${typed("e.line_reference")} END)`;
/** What was typed on it; for a receipt or payment without words, what it settles. */
const DESCRIPTION = `CASE
  WHEN ${IS_PAYROLL} OR e.doc_type = 'opening_balance' THEN NULL
  WHEN r.id IS NOT NULL THEN COALESCE(${typed("r.description")}, (SELECT GROUP_CONCAT(i.invoice_number, ', ') FROM receipt_allocations a INNER JOIN sales_invoices i ON i.id = a.sales_invoice_id WHERE a.receipt_id = r.id))
  WHEN sp.id IS NOT NULL THEN COALESCE(${typed("sp.description")}, (SELECT GROUP_CONCAT(${purchaseDocumentNameSql("i")}, ', ') FROM supplier_payment_allocations a INNER JOIN purchase_invoices i ON i.id = a.purchase_invoice_id WHERE a.payment_id = sp.id))
  WHEN cr.id IS NOT NULL THEN ${typed("cr.description")}
  WHEN sr.id IS NOT NULL THEN ${typed("sr.description")}
  WHEN bt.id IS NOT NULL THEN ${typed("bt.description")}
  WHEN tr.id IS NOT NULL THEN ${typed("tr.description")}
  ELSE ${typed("mj.narration", "e.line_description", "e.entry_description")} END`;

/** Number, name, what for and the reference typed (the bank's own, usually), for entries `e` with ENTRY_JOINS. */
export const ENTRY_TEXTS = `${NUMBER} AS number, ${NAME} AS name, ${DESCRIPTION} AS description, ${REFERENCE} AS reference`;

export type EntryTexts = { number: string | null; name: string | null; description: string | null; reference: string | null };

/** CTE: the day of each account's first statement line, looked up once and not for every entry. */
const FIRST_LINES = "first_lines AS MATERIALIZED (SELECT bank_account_id, MIN(transaction_date) AS date FROM bank_statement_lines GROUP BY bank_account_id)";
const MATCHED = "SELECT 1 FROM bank_statement_match_items mi WHERE mi.bank_account_id = e.bank_account_id AND mi.source_type = e.source_type AND mi.source_id = e.source_id";
const RECONCILED = `EXISTS (
    SELECT 1 FROM bank_statement_match_items mi
    INNER JOIN bank_reconciliation_items bri ON bri.statement_line_id = mi.statement_line_id
    INNER JOIN bank_reconciliations br ON br.id = bri.reconciliation_id AND br.status = 'completed'
    WHERE mi.bank_account_id = e.bank_account_id AND mi.source_type = e.source_type AND mi.source_id = e.source_id
    UNION ALL
    SELECT 1 FROM bank_reconciliation_items t INNER JOIN bank_reconciliations tr ON tr.id = t.reconciliation_id AND tr.status = 'completed'
    WHERE t.statement_line_id IS NULL AND t.journal_entry_id = e.journal_entry_id AND tr.bank_account_id = e.bank_account_id
  )`;
/**
 * Where an entry stands, in a query with FIRST_LINES. Opening balances, an
 * entry and its void, and what lies before the first statement: no statement
 * shows them, so nothing is said about them.
 */
const STATE = `CASE
  WHEN e.day_state IS NOT NULL THEN e.day_state
  WHEN ${RECONCILED} THEN 'reconciled'
  WHEN EXISTS (${MATCHED}) THEN 'matched'
  WHEN e.amount_minor = 0 OR e.doc_type = 'opening_balance' OR e.source_type <> e.doc_type
    OR EXISTS (SELECT 1 FROM journal_entries undone WHERE undone.source_type = e.source_type || '_void' AND undone.source_id = e.source_id)
    OR e.date < COALESCE((SELECT date FROM first_lines WHERE first_lines.bank_account_id = e.bank_account_id), '9999-12-31') THEN ''
  ELSE 'open' END`;

/**
 * The entries for whoever may not see what each person earns: the payroll of a
 * day on an account is one of them, still open while anything of it is. The
 * balances run over these, so none tells an amount in between.
 */
const payrollInOne = (entries: string) => `
  WITH each AS (${entries})
  SELECT * FROM each WHERE NOT ${payrollSourceSql("source_type")}
  UNION ALL
  SELECT '${PAYROLL_DAY}-' || date, '', date, MAX(posted_at), '${PAYROLL_DAY}', '', '', '${PAYROLL_DAY}', '', bank_account_id, bank_account_name, currency_code, is_cash_account, NULL, NULL,
    SUM(money_in_minor), SUM(money_out_minor), SUM(amount_minor), SUM(base_amount_minor),
    CASE WHEN SUM(state = 'open') THEN 'open' WHEN SUM(state = 'matched') THEN 'matched' WHEN SUM(state = 'reconciled') THEN 'reconciled' ELSE '' END
  FROM (SELECT e.*, ${STATE} AS state FROM each e WHERE ${payrollSourceSql("e.source_type")}) GROUP BY bank_account_id, date`;

export type BankEntry = EntryTexts & {
  journal_entry_id: string; entry_number: string; date: string; source_type: string; source_id: string;
  bank_account_id: string; bank_account_name: string; currency_code: string;
  money_in_minor: number; money_out_minor: number; base_amount_minor: number;
  /** What the account held after it, whatever is filtered. */
  balance_minor: number;
  state: EntryState; reconciled: number;
};

export type BankEntryFilters = {
  bankAccountId?: string; dateFrom?: string; dateTo?: string; sourceType?: string;
  reconciled?: "yes" | "no"; state?: string; q?: string;
};

const SEARCHABLE_TYPES = [PAYROLL_DAY, "opening_balance", "manual_journal", ...MATCH_SOURCE_TYPES].flatMap((type) => [type, `${type}_void`]);

/** The CTE `found`: the entries of the filters, each with its balance. */
function foundEntries(filters: BankEntryFilters, pay: boolean) {
  const params: Record<string, string> = {};
  const taken = [CURRENT_ENTRIES_SQL];
  const dateTo = validIsoDate(filters.dateTo);
  if (filters.bankAccountId) { taken.push("ba.id = @account"); params.account = filters.bankAccountId; }
  if (dateTo) { taken.push("je.date <= @to"); params.to = dateTo; }
  // A filter leaves out rows, not their amounts: each row keeps the balance the account had after it.
  const shown: string[] = [];
  const dateFrom = validIsoDate(filters.dateFrom);
  if (dateFrom) { shown.push("e.date >= @from"); params.from = dateFrom; }
  if (filters.sourceType) { shown.push("e.source_type = @type"); params.type = !pay && isPayrollSource(filters.sourceType) ? PAYROLL_DAY : filters.sourceType; }
  if (filters.reconciled) shown.push(`(${STATE}) ${filters.reconciled === "yes" ? "=" : "<>"} 'reconciled'`);
  if (filters.state) { shown.push(`(${STATE}) = @state`); params.state = filters.state; }
  const like = buildLikePattern(filters.q);
  if (like) {
    const words = filters.q!.trim().toLowerCase();
    params.types = JSON.stringify(SEARCHABLE_TYPES.filter((type) => journalSourceLabel(type).toLowerCase().includes(words)));
    params.q = like;
    shown.push(`(e.source_type IN (SELECT value FROM json_each(@types)) OR lower(CONCAT_WS(' ', ${NUMBER}, ${NAME}, ${DESCRIPTION}, ${REFERENCE})) LIKE @q ESCAPE '\\')`);
  }
  const entries = bankEntriesSql(taken.join(" AND "));
  const sql = `WITH ${FIRST_LINES}, entries AS (${pay ? entries : payrollInOne(entries)}),
    ledger AS (SELECT *, SUM(amount_minor) OVER (PARTITION BY bank_account_id ORDER BY date, entry_number) AS balance_minor FROM entries),
    found AS (SELECT e.* FROM ledger e ${like ? ENTRY_JOINS : ""} ${shown.length ? `WHERE ${shown.join(" AND ")}` : ""})`;
  return { sql, params };
}

const NEWEST_FIRST = "date DESC, entry_number DESC, bank_account_name";
const SORT = { date: "date", money_in_minor: "money_in_minor", money_out_minor: "money_out_minor" };

function selectEntries(sqlite: Database.Database, { sql, params }: ReturnType<typeof foundEntries>, order: string, page?: { pageSize: number; offset: number }) {
  // Texts are looked up for the rows of the page only.
  const rows = sqlite.prepare(`${sql}
    SELECT e.journal_entry_id, e.entry_number, e.date, e.source_type, e.source_id, e.bank_account_id, e.bank_account_name, e.currency_code,
      e.money_in_minor, e.money_out_minor, e.base_amount_minor, e.balance_minor,
      CASE WHEN e.is_cash_account = 1 THEN '' ELSE ${STATE} END AS state, ${ENTRY_TEXTS}
    FROM (SELECT *, ROW_NUMBER() OVER (ORDER BY ${order}) AS place FROM found ORDER BY place ${page ? "LIMIT @limit OFFSET @offset" : ""}) e
    ${ENTRY_JOINS}
    ORDER BY e.place
  `).all({ ...params, ...(page ? { limit: page.pageSize, offset: page.offset } : {}) }) as Omit<BankEntry, "reconciled">[];
  return rows.map((row): BankEntry => ({ ...row, reconciled: row.state === "reconciled" ? 1 : 0 }));
}

/** Every entry of the filters, newest first (`oldestFirst` for a running list). For CSV and PDF; pages take `pageBankEntries`. */
export function listBankEntries(businessId: string, userId: string, filters: BankEntryFilters, options: { oldestFirst?: boolean } = {}) {
  return selectEntries(getBusinessDb(businessId, userId).sqlite, foundEntries(filters, maySeePay(businessId, userId)), options.oldestFirst ? "date, entry_number" : NEWEST_FIRST);
}

export type BankEntriesPage = ReturnType<typeof pageBankEntries>;

/** One page of them, with the sums of all that match. */
export function pageBankEntries(businessId: string, userId: string, filters: BankEntryFilters, query: Pick<DocumentListQuery, "sort" | "dir" | "page" | "pageSize">) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const found = foundEntries(filters, maySeePay(businessId, userId));
  const totals = sqlite.prepare(`${found.sql} SELECT COUNT(*) AS total, COALESCE(SUM(money_in_minor), 0) AS moneyInMinor, COALESCE(SUM(money_out_minor), 0) AS moneyOutMinor FROM found`)
    .get(found.params) as { total: number; moneyInMinor: number; moneyOutMinor: number };
  const { offset, ...info } = resolvePage(totals.total, query);
  return { rows: selectEntries(sqlite, found, resolveSortSql(query.sort, query.dir, SORT, NEWEST_FIRST), { pageSize: info.pageSize, offset }), ...info, moneyInMinor: totals.moneyInMinor, moneyOutMinor: totals.moneyOutMinor };
}

/** Where the entry of a document stands on its bank's statement, as the lists say it; "" without an entry. */
export function entryStateOf(sqlite: Database.Database, bankAccountId: string, sourceType: string, sourceId: string) {
  return (sqlite.prepare(`WITH ${FIRST_LINES} SELECT ${STATE} FROM (${bankEntriesSql("ba.id = ? AND je.source_type = ? AND je.source_id = ?")}) e`)
    .pluck().get(bankAccountId, sourceType, sourceId) ?? "") as EntryState;
}

/** The filters of an account's list, as its address holds them. */
export const accountEntryFilters = (bankAccountId: string, query: DocumentListQuery): BankEntryFilters =>
  ({ bankAccountId, dateFrom: query.from, dateTo: query.to, state: query.status, q: query.q });

/** What the report's address asks for: up to today without an end date. */
export function bankReportFilters(query: Record<string, string | string[] | undefined>): BankEntryFilters {
  const one = (key: string) => (typeof query[key] === "string" && query[key] ? query[key] as string : undefined);
  const reconciled = one("reconciled");
  return { bankAccountId: one("bankAccountId"), dateFrom: one("dateFrom"), dateTo: reportEnd(one("dateTo"), one("dateFrom")), sourceType: one("sourceType"), reconciled: reconciled === "yes" || reconciled === "no" ? reconciled : undefined };
}
