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
  sourceType: "receipt" | "customer_refund" | "supplier_payment" | "supplier_refund";
  /** The side of the account it counts on. */
  side: "debit_total" | "credit_total";
  /** `extra` keeps or drops the columns only the list needs. */
  sql: (extra: (columns: string) => string, where: string) => string;
};

const lineAccount = (alias: string) => `CASE WHEN ${alias}.item_id IS NOT NULL AND acct_line.type NOT IN ('income', 'expense') THEN ii.cost_of_sales_account_id ELSE ${alias}.expense_account_id END`;
const purchaseLineAmount = (alias: string) => `${alias}.net_amount_minor + CASE WHEN COALESCE(tc.is_recoverable, 0) = 0 THEN ${alias}.tax_amount_minor ELSE 0 END`;
const settledBase = (alias: string, docAlias: string) => `CASE WHEN ${alias}.base_carrying_amount_released > 0 THEN ${alias}.base_carrying_amount_released ELSE CAST(ROUND(${alias}.amount_minor * 1.0 * ${docAlias}.base_total_minor / ${docAlias}.total_minor) AS INTEGER) END`;
const ACCOUNT = "a.id, a.name, a.type, a.subtype";

const SOURCES: Source[] = [
  // Cash collected on sales invoices via receipts
  { sourceType: "receipt", side: "credit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, sil.net_amount_minor AS amountMinor, ${settledBase("ra", "si")} AS allocatedMinor, si.total_minor AS totalMinor
      ${extra(", r.id AS documentId, r.receipt_number AS documentNumber, r.date AS date, (SELECT name FROM customers WHERE id = r.customer_id) AS partyName, si.id AS settledId, si.invoice_number AS settledNumber, sil.description AS lineDescription, sil.position AS position")}
    FROM receipt_allocations ra
    INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted' AND r.date >= @from AND r.date <= @to
    INNER JOIN sales_invoices si ON si.id = ra.sales_invoice_id
    INNER JOIN sales_invoice_lines sil ON sil.invoice_id = si.id
    INNER JOIN accounts a ON a.id = sil.sales_account_id
    WHERE si.total_minor > 0 AND ${where}` },
  // Cash refunded to customers on credit notes (reduces the income)
  { sourceType: "customer_refund", side: "debit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, cnl.net_amount_minor AS amountMinor, cr.released_carrying_amount_minor AS allocatedMinor, cn.total_minor AS totalMinor
      ${extra(", cr.id AS documentId, cr.refund_number AS documentNumber, cr.date AS date, (SELECT name FROM customers WHERE id = cr.customer_id) AS partyName, cn.id AS settledId, cn.credit_note_number AS settledNumber, cnl.description AS lineDescription, cnl.position AS position")}
    FROM ${REFUND_LINES.customer} cr
    INNER JOIN sales_credit_notes cn ON cn.id = cr.credit_note_id
    INNER JOIN sales_credit_note_lines cnl ON cnl.credit_note_id = cn.id
    INNER JOIN accounts a ON a.id = cnl.sales_account_id
    WHERE cr.document_status = 'posted' AND cr.date >= @from AND cr.date <= @to AND cn.total_minor > 0 AND ${where}` },
  // Cash paid on purchase invoices via supplier payments
  { sourceType: "supplier_payment", side: "debit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, ${purchaseLineAmount("pil")} AS amountMinor, ${settledBase("spa", "pi")} AS allocatedMinor, pi.total_minor AS totalMinor
      ${extra(", sp.id AS documentId, sp.payment_number AS documentNumber, sp.date AS date, (SELECT name FROM suppliers WHERE id = sp.supplier_id) AS partyName, pi.id AS settledId, pi.internal_number AS settledNumber, pil.description AS lineDescription, pil.position AS position")}
    FROM supplier_payment_allocations spa
    INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted' AND sp.date >= @from AND sp.date <= @to
    INNER JOIN purchase_invoices pi ON pi.id = spa.purchase_invoice_id
    INNER JOIN purchase_invoice_lines pil ON pil.purchase_invoice_id = pi.id
    INNER JOIN accounts acct_line ON acct_line.id = pil.expense_account_id
    LEFT JOIN inventory_items ii ON ii.id = pil.item_id
    LEFT JOIN tax_codes tc ON tc.id = pil.tax_code_id
    INNER JOIN accounts a ON a.id = ${lineAccount("pil")}
    WHERE pi.total_minor > 0 AND ${where}` },
  // Cash refunded by suppliers on debit notes (reduces the cost)
  { sourceType: "supplier_refund", side: "credit_total", sql: (extra, where) => `
    SELECT ${ACCOUNT}, ${purchaseLineAmount("dnl")} AS amountMinor, sr.released_carrying_amount_minor AS allocatedMinor, dn.total_minor AS totalMinor
      ${extra(", sr.id AS documentId, sr.refund_number AS documentNumber, sr.date AS date, (SELECT name FROM suppliers WHERE id = sr.supplier_id) AS partyName, dn.id AS settledId, dn.debit_note_number AS settledNumber, dnl.description AS lineDescription, dnl.position AS position")}
    FROM ${REFUND_LINES.supplier} sr
    INNER JOIN debit_notes dn ON dn.id = sr.debit_note_id
    INNER JOIN debit_note_lines dnl ON dnl.debit_note_id = dn.id
    INNER JOIN accounts acct_line ON acct_line.id = dnl.expense_account_id
    LEFT JOIN inventory_items ii ON ii.id = dnl.item_id
    LEFT JOIN tax_codes tc ON tc.id = dnl.tax_code_id
    INNER JOIN accounts a ON a.id = ${lineAccount("dnl")}
    WHERE sr.document_status = 'posted' AND sr.date >= @from AND sr.date <= @to AND dn.total_minor > 0 AND ${where}` },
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
