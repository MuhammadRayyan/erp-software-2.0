import { isPeriod, periodLabel } from "@/modules/payroll/payroll-periods";
import { shownNumber } from "@/lib/document-name";
import { purchaseDocumentNameSql } from "./engine/purchase-document-name";

/**
 * Money and pay are called by whose they are or what they were for; their
 * number stands small beside it. Written once for titles, tabs, links and
 * search. Pure.
 */
export const receiptName = (customer: string) => `Receipt from ${customer}`;
export const paymentName = (supplier: string) => `Payment to ${supplier}`;
export const refundName = (side: "customer" | "supplier", party: string) => `Refund ${side === "customer" ? "to" : "from"} ${party}`;
export const otherMoneyName = (money: { type: unknown; description?: unknown; contactName?: unknown }) =>
  String(money.description ?? "").trim() || String(money.contactName ?? "").trim() || (money.type === "money_in" ? "Receipt" : "Payment");
export const transferName = (from: string, to: string) => `${from} to ${to}`;
export const payslipName = (employee: string, period: string) => (isPeriod(period) ? `${employee}, ${periodLabel(period)}` : employee);
export const advanceName = (employee: string) => `Advance to ${employee}`;
/** `periods`: the months it pays. */
export function salaryPaymentName(periods: readonly string[]) {
  const months = [...new Set(periods.filter(isPeriod))].sort();
  if (!months.length) return "Salaries";
  return `Salaries ${periodLabel(months[0])}${months.length > 1 ? ` to ${periodLabel(months.at(-1)!)}` : ""}`;
}

/** What a supplier's quote, pro forma or goods receipt is called: the number on his paper, and ours when he gave none. */
export const supplierPaperName = (paper: { reference?: string | null; number: string }) => paper.reference?.trim() || shownNumber(paper.number);
/** The same in SQL; `alias` is the table of the query. */
export const supplierPaperNameSql = (alias: string, numberColumn: string) => `COALESCE(NULLIF(TRIM(${alias}.reference), ''), ${alias}.${numberColumn})`;
/** A delivery note's number, or what a goods receipt is called; `alias` is the table of the query. */
export const deliveryNameSql = (side: { documents: string; documentNumber: string }, alias: string) =>
  (side.documents === "goods_receipts" ? supplierPaperNameSql(alias, side.documentNumber) : `${alias}.${side.documentNumber}`);

type Row = Record<string, string | null>;
type RecordName = {
  /** What the name is made of: columns of the record (`d`) and of whose it is (`p`). */
  columns: string;
  name: (row: Row) => string;
};

const who = (name: (party: string) => string): RecordName => ({ columns: "p.name AS who", name: (row) => name(row.who ?? "") });
const paper = (numberColumn: string): RecordName => ({ columns: `${supplierPaperNameSql("d", numberColumn)} AS paper`, name: (row) => shownNumber(row.paper ?? "") });
const account = (column: string) => `(SELECT a.name FROM bank_accounts a WHERE a.id = d.${column})`;
const salaryPeriods = "(SELECT GROUP_CONCAT(DISTINCT s.period) FROM salary_payment_lines l INNER JOIN payslips s ON s.id = l.payslip_id WHERE l.payment_id = d.id)";

/** The records whose name is not their number, by table. */
export const RECORD_NAMES: Record<string, RecordName | undefined> = {
  receipts: who(receiptName),
  supplier_payments: who(paymentName),
  customer_refunds: who((party) => refundName("customer", party)),
  supplier_refunds: who((party) => refundName("supplier", party)),
  bank_transactions: { columns: "d.type, d.description, d.contact_name AS contactName", name: (row) => otherMoneyName(row as { type: string }) },
  bank_transfers: { columns: `${account("from_bank_account_id")} AS source, ${account("to_bank_account_id")} AS target`, name: (row) => transferName(row.source ?? "", row.target ?? "") },
  payslips: { columns: "p.name AS who, d.period", name: (row) => payslipName(row.who ?? "", row.period ?? "") },
  employee_advances: who(advanceName),
  salary_payments: { columns: `${salaryPeriods} AS periods`, name: (row) => salaryPaymentName((row.periods ?? "").split(",")) },
  purchase_invoices: { columns: `${purchaseDocumentNameSql("d")} AS paper`, name: (row) => row.paper ?? "" },
  purchase_quotes: paper("quote_number"),
  purchase_proformas: paper("proforma_number"),
  goods_receipts: paper("receipt_number"),
};
