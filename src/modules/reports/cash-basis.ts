import type Database from "better-sqlite3";
import { REFUND_LINES } from "@/modules/settlement/refund-sql";

/**
 * Documents settled in cash in a date range, spread over their lines pro rata
 * (line amount / document total × base amount settled), for the cash-basis
 * profit and loss and the list behind each of its figures. Only P&L accounts
 * count: a bill line for a stock item (Inventory asset) counts as that item's
 * cost of sales when paid. Non-recoverable VAT is part of the cost, as on the
 * accrual basis. Refunds of credit / debit notes reverse the income or cost
 * they carried.
 *
 * Salaries count when they are paid, spread over the payslip's lines. An
 * advance given is money owed back, so it is no cost on its day; the payslip
 * that takes it back counts the whole wage once its net pay is paid. Over time
 * that is all the money the employee got.
 */
export type CashAllocationRow = {
  id: string; name: string; type: string; subtype: string;
  amountMinor: number; allocatedMinor: number; totalMinor: number;
};
/** With the money document and what it settled or paid back, for the list. */
export type CashAllocationDetail = CashAllocationRow & {
  documentId: string; documentNumber: string; date: string; partyName: string; settledId: string; settledNumber: string; lineDescription: string;
};

type Source = {
  sourceType: "receipt" | "customer_refund" | "supplier_payment" | "supplier_refund" | "salary_payment" | "payslip";
  /** The side of the account it counts on. */
  side: "debit_total" | "credit_total";
  /** `extra` keeps or drops the columns only the list needs. */
  sql: (extra: (columns: string) => string, where: string) => string;
};

/** An entry `je` in which money moved, by its account `account`; what the owner paid or took himself counts as money too. */
export const movedMoneySql = (account: string) => `(${account}.subtype IN ('bank', 'cash') OR (je.source_type IN ('bank_transaction', 'receipt', 'supplier_payment') AND ${account}.id IN (SELECT ledger_account_id FROM bank_accounts WHERE is_owner = 1)))`;

const lineAccount = (alias: string) => `CASE WHEN ${alias}.item_id IS NOT NULL AND acct_line.type NOT IN ('income', 'expense') THEN ii.cost_of_sales_account_id ELSE ${alias}.expense_account_id END`;
const purchaseLineAmount = (alias: string) => `${alias}.net_amount_minor + CASE WHEN COALESCE(tc.is_recoverable, 0) = 0 THEN ${alias}.tax_amount_minor ELSE 0 END`;
const settledBase = (alias: string, docAlias: string) => `CASE WHEN ${alias}.base_carrying_amount_released > 0 THEN ${alias}.base_carrying_amount_released ELSE CAST(ROUND(${alias}.amount_minor * 1.0 * ${docAlias}.base_total_minor / ${docAlias}.total_minor) AS INTEGER) END`;
const ACCOUNT = "a.id, a.name, a.type, a.subtype";

/** What salary payments paid of each payslip: `before` this one, and `amount` by it, of its net pay; `payslips`: how many it paid. */
const SALARIES_PAID = `
    SELECT l.payslip_id, sp.id AS document_id, sp.payment_number AS number, sp.date, l.amount_minor AS amount, p.net_amount_minor AS net, COUNT(*) OVER (PARTITION BY sp.id) AS payslips,
      p.settled_minor + COALESCE((SELECT SUM(o.amount_minor) FROM salary_payment_lines o INNER JOIN salary_payments os ON os.id = o.payment_id AND os.document_status = 'posted'
        WHERE o.payslip_id = p.id AND (os.date, os.id) < (sp.date, sp.id)), 0) AS before
    FROM salary_payments sp
    INNER JOIN salary_payment_lines l ON l.payment_id = sp.id
    INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status = 'posted'
    WHERE sp.document_status = 'posted' AND sp.date >= @from AND sp.date <= @to`;
/**
 * Payslips no salary payment belongs to, on their own date: those with nothing
 * left to pay (an advance took it all), and what was paid before salary
 * payments were kept here (its day is not on record).
 */
const PAYSLIPS_WITHOUT_PAYMENT = `
    SELECT p.id AS payslip_id, p.id AS document_id, p.payslip_number AS number, p.date, CASE WHEN p.net_amount_minor = 0 THEN 1 ELSE p.settled_minor END AS amount, MAX(p.net_amount_minor, 1) AS net, 1 AS payslips, 0 AS before
    FROM payslips p
    WHERE p.document_status = 'posted' AND (p.net_amount_minor = 0 OR p.settled_minor > 0) AND p.date >= @from AND p.date <= @to`;

/**
 * A payslip's lines for what was paid of it, in whole minor units. The payslip
 * is one row of lines ending at its net pay (earnings first, deductions off
 * again); each line gets the paid part of the row up to its end, less that up
 * to its start, less what earlier payments gave it. So the lines of a payment
 * add up to exactly what it paid, and the payments of a payslip to its lines.
 * The list shows a payment once and names no employee: more people read it than
 * may see salaries, and a year of them is long.
 */
function salaries(sourceType: "salary_payment" | "payslip", type: "earnings" | "deduction", paid: string): Source {
  const upTo = (minor: string, paidMinor: string) => `CAST((2 * (${minor}) * (${paidMinor}) + paid.net) / (2 * paid.net) AS INTEGER)`;
  const share = (paidMinor: string) => `${upTo("line.until", paidMinor)} - ${upTo("line.until - line.signed", paidMinor)}`;
  return { sourceType, side: type === "earnings" ? "debit_total" : "credit_total", sql: (extra, where) => `
    WITH paid AS (${paid}
    ),
    line AS (
      SELECT payslip_id, type, account_id, description, position, signed, SUM(signed) OVER (PARTITION BY payslip_id ORDER BY type DESC, position, id ROWS UNBOUNDED PRECEDING) AS until
      FROM (SELECT *, CASE type WHEN 'earnings' THEN amount_minor ELSE -amount_minor END AS signed FROM payslip_lines WHERE payslip_id IN (SELECT payslip_id FROM paid))
    )
    SELECT ${ACCOUNT}, ${type === "earnings" ? "" : "-"}((${share("paid.before + paid.amount")}) - (${share("paid.before")})) AS amountMinor, 1 AS allocatedMinor, 1 AS totalMinor
      ${extra(", paid.document_id AS documentId, paid.number AS documentNumber, paid.date AS date, '' AS partyName, paid.document_id AS settledId, CASE paid.payslips WHEN 1 THEN p.payslip_number ELSE paid.payslips || ' payslips' END AS settledNumber, line.description AS lineDescription, line.position AS position")}
    FROM paid
    INNER JOIN line ON line.payslip_id = paid.payslip_id AND line.type = '${type}'
    INNER JOIN payslips p ON p.id = paid.payslip_id
    INNER JOIN accounts a ON a.id = line.account_id
    WHERE ${where}` };
}

/** Money that counts: what is posted, and what was taken back on a later day (void-day-service.ts), on its own day and turned round on that one. */
const moved = (table: "receipts" | "supplier_payments" | "customer_refunds" | "supplier_refunds", type: string) => {
  const cancelled = `SELECT je.source_id FROM journal_entries je WHERE je.source_type = '${type}_void'`;
  return `(SELECT id, date, 1 AS sign FROM ${table} WHERE date >= @from AND date <= @to AND (document_status = 'posted' OR (document_status = 'void' AND id IN (${cancelled})))
    UNION ALL SELECT je.source_id, je.date, -1 FROM journal_entries je WHERE je.source_type = '${type}_void' AND je.date >= @from AND je.date <= @to)`;
};

const SOURCES: Source[] = [
  // Cash collected on sales invoices via receipts
  { sourceType: "receipt", side: "credit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, sil.net_amount_minor AS amountMinor, moved.sign * (${settledBase("ra", "si")}) AS allocatedMinor, si.total_minor AS totalMinor
      ${extra(", r.id AS documentId, r.receipt_number AS documentNumber, moved.date AS date, (SELECT name FROM customers WHERE id = r.customer_id) AS partyName, si.id AS settledId, si.invoice_number AS settledNumber, sil.description AS lineDescription, sil.position AS position")}
    FROM receipt_allocations ra
    INNER JOIN receipts r ON r.id = ra.receipt_id
    INNER JOIN ${moved("receipts", "receipt")} moved ON moved.id = r.id
    INNER JOIN sales_invoices si ON si.id = ra.sales_invoice_id
    INNER JOIN sales_invoice_lines sil ON sil.invoice_id = si.id
    INNER JOIN accounts a ON a.id = sil.sales_account_id
    WHERE si.total_minor > 0 AND ${where}` },
  // Cash refunded to customers on credit notes (reduces the income)
  { sourceType: "customer_refund", side: "debit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, cnl.net_amount_minor AS amountMinor, moved.sign * cr.released_carrying_amount_minor AS allocatedMinor, cn.total_minor AS totalMinor
      ${extra(", cr.id AS documentId, cr.refund_number AS documentNumber, moved.date AS date, (SELECT name FROM customers WHERE id = cr.customer_id) AS partyName, cn.id AS settledId, cn.credit_note_number AS settledNumber, cnl.description AS lineDescription, cnl.position AS position")}
    FROM ${REFUND_LINES.customer} cr
    INNER JOIN ${moved("customer_refunds", "customer_refund")} moved ON moved.id = cr.id
    INNER JOIN sales_credit_notes cn ON cn.id = cr.credit_note_id
    INNER JOIN sales_credit_note_lines cnl ON cnl.credit_note_id = cn.id
    INNER JOIN accounts a ON a.id = cnl.sales_account_id
    WHERE cn.total_minor > 0 AND ${where}` },
  // Cash paid on purchase invoices via supplier payments
  { sourceType: "supplier_payment", side: "debit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, ${purchaseLineAmount("pil")} AS amountMinor, moved.sign * (${settledBase("spa", "pi")}) AS allocatedMinor, pi.total_minor AS totalMinor
      ${extra(", sp.id AS documentId, sp.payment_number AS documentNumber, moved.date AS date, (SELECT name FROM suppliers WHERE id = sp.supplier_id) AS partyName, pi.id AS settledId, pi.internal_number AS settledNumber, pil.description AS lineDescription, pil.position AS position")}
    FROM supplier_payment_allocations spa
    INNER JOIN supplier_payments sp ON sp.id = spa.payment_id
    INNER JOIN ${moved("supplier_payments", "supplier_payment")} moved ON moved.id = sp.id
    INNER JOIN purchase_invoices pi ON pi.id = spa.purchase_invoice_id
    INNER JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
    INNER JOIN accounts acct_line ON acct_line.id = pil.expense_account_id
    LEFT JOIN inventory_items ii ON ii.id = pil.item_id
    LEFT JOIN tax_codes tc ON tc.id = pil.tax_code_id
    INNER JOIN accounts a ON a.id = ${lineAccount("pil")}
    WHERE pi.total_minor > 0 AND ${where}` },
  // Cash refunded by suppliers on debit notes (reduces the cost)
  { sourceType: "supplier_refund", side: "credit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, ${purchaseLineAmount("dnl")} AS amountMinor, moved.sign * sr.released_carrying_amount_minor AS allocatedMinor, dn.total_minor AS totalMinor
      ${extra(", sr.id AS documentId, sr.refund_number AS documentNumber, moved.date AS date, (SELECT name FROM suppliers WHERE id = sr.supplier_id) AS partyName, dn.id AS settledId, dn.debit_note_number AS settledNumber, dnl.description AS lineDescription, dnl.position AS position")}
    FROM ${REFUND_LINES.supplier} sr
    INNER JOIN ${moved("supplier_refunds", "supplier_refund")} moved ON moved.id = sr.id
    INNER JOIN debit_notes dn ON dn.id = sr.debit_note_id
    INNER JOIN debit_note_lines dnl ON dnl.debit_note_id = dn.id
    INNER JOIN accounts acct_line ON acct_line.id = dnl.expense_account_id
    LEFT JOIN inventory_items ii ON ii.id = dnl.item_id
    LEFT JOIN tax_codes tc ON tc.id = dnl.tax_code_id
    INNER JOIN accounts a ON a.id = ${lineAccount("dnl")}
    WHERE dn.total_minor > 0 AND ${where}` },
  // Salaries paid, by the lines of their payslips: what is earned, less what is deducted
  salaries("salary_payment", "earnings", SALARIES_PAID),
  salaries("salary_payment", "deduction", SALARIES_PAID),
  salaries("payslip", "earnings", PAYSLIPS_WITHOUT_PAYMENT),
  salaries("payslip", "deduction", PAYSLIPS_WITHOUT_PAYMENT),
];

/** Every line of every account, by where the cash came from or went to. */
export function listCashAllocations(sqlite: Database.Database, from: string, to: string) {
  return SOURCES.map(({ sourceType, side, sql }) => ({
    sourceType, side,
    rows: sqlite.prepare(sql(() => "", "a.type IN ('income', 'expense')")).all({ from, to }) as CashAllocationRow[],
  }));
}

/** The lines of one account, with their documents, in the order they are listed. */
export function listCashAllocationsOf(sqlite: Database.Database, accountId: string, from: string, to: string) {
  return SOURCES.map(({ sourceType, side, sql }) => ({
    sourceType, side,
    rows: sqlite.prepare(`${sql((columns) => columns, "a.id = @accountId")} ORDER BY date, documentNumber, settledNumber, position`).all({ from, to, accountId }) as CashAllocationDetail[],
  }));
}
