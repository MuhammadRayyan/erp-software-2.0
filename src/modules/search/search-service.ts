import { documentTitle, isDraftNumber } from "@/lib/document-name";
import { supplierDateSql } from "@/modules/purchase-invoices/late-bill";
import { RECORD_NAMES } from "@/modules/documents/record-names";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, formatMoney } from "@/core/format";
import type { PermissionScope } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { payrollSourceSql } from "@/modules/accounting/services/payroll-privacy";

/** One thing found: what it is, its name or number, and its page inside the business (employees share their list). */
export type SearchResult = { id: string; kind: string; label: string; detail: string; path: string };

type Source = {
  kind: string;
  scope: PermissionScope;
  path: string;
  /** The columns searched, the first its number or name (`RECORD_NAMES` says what stands in its place). */
  columns: string[];
  table: string;
  /** Documents: whose it is, its date and total. */
  party?: "customers" | "suppliers" | "employees";
  date?: string;
  /** SQL on `d` in the place of `date`: the day its list shows. */
  dateSql?: string;
  total?: string;
  /** Another column shown beside the name (an item's SKU). */
  detail?: string;
  where?: string;
};

const document = (kind: string, scope: PermissionScope, path: string, table: string, number: string, party: "customers" | "suppliers", date: string, options: Partial<Source> = {}): Source =>
  ({ kind, scope, path, table, columns: [number, "reference"], party, date, total: "total_minor", ...options });

/** What Ctrl+K finds, in the order it is listed. Quotes and orders: their latest revision. */
const SOURCES: Source[] = [
  { kind: "Customer", scope: "sales", path: "/customers", table: "customers", columns: ["name", "email", "phone", "trn"] },
  { kind: "Supplier", scope: "purchases", path: "/suppliers", table: "suppliers", columns: ["name", "email", "phone", "trn"] },
  document("Sales invoice", "sales", "/sales/invoices", "sales_invoices", "invoice_number", "customers", "invoice_date"),
  document("Sales quote", "sales", "/sales/quotes", "sales_quotes", "quote_number", "customers", "quote_date", { where: "d.is_latest_revision = 1" }),
  document("Sales order", "sales", "/sales/orders", "sales_orders", "order_number", "customers", "order_date", { where: "d.is_latest_revision = 1" }),
  document("Pro forma invoice", "sales", "/sales/proformas", "sales_proformas", "proforma_number", "customers", "proforma_date"),
  document("Credit note", "sales", "/sales/credit-notes", "sales_credit_notes", "credit_note_number", "customers", "date"),
  document("Receipt", "sales", "/sales/receipts", "receipts", "receipt_number", "customers", "date", { total: "amount_minor" }),
  document("Customer refund", "sales", "/sales/refunds", "customer_refunds", "refund_number", "customers", "date", { total: "amount_minor" }),
  document("Delivery note", "delivery-notes", "/sales/delivery-notes", "delivery_notes", "delivery_number", "customers", "date", { total: undefined }),
  document("Purchase invoice", "purchases", "/purchases/invoices", "purchase_invoices", "internal_number", "suppliers", "invoice_date", { columns: ["internal_number", "supplier_invoice_number", "reference"], dateSql: supplierDateSql("d") }),
  document("Purchase quote", "purchases", "/purchases/quotes", "purchase_quotes", "quote_number", "suppliers", "quote_date", { where: "d.is_latest_revision = 1" }),
  document("Purchase order", "purchases", "/purchases/orders", "purchase_orders", "order_number", "suppliers", "date", { where: "d.is_latest_revision = 1" }),
  document("Supplier pro forma", "purchases", "/purchases/proformas", "purchase_proformas", "proforma_number", "suppliers", "proforma_date"),
  document("Debit note", "purchases", "/purchases/debit-notes", "debit_notes", "debit_note_number", "suppliers", "debit_note_date"),
  document("Payment", "purchases", "/purchases/payments", "supplier_payments", "payment_number", "suppliers", "date", { total: "amount_minor" }),
  document("Supplier refund", "purchases", "/purchases/refunds", "supplier_refunds", "refund_number", "suppliers", "date", { total: "amount_minor" }),
  document("Goods receipt", "goods-receipts", "/purchases/goods-receipts", "goods_receipts", "receipt_number", "suppliers", "date", { total: undefined }),
  { kind: "Item", scope: "inventory", path: "/inventory/items", table: "inventory_items", columns: ["name", "sku"], detail: "sku" },
  { kind: "Project", scope: "projects", path: "/projects", table: "projects", columns: ["name", "code"], detail: "code" },
  { kind: "Employee", scope: "payroll", path: "/payroll/employees", table: "employees", columns: ["name", "code"], detail: "code" },
  { kind: "Payslip", scope: "payroll", path: "/payroll/payslips", table: "payslips", columns: ["payslip_number"], party: "employees", date: "date" },
  { kind: "Advance", scope: "payroll", path: "/payroll/advances", table: "employee_advances", columns: ["advance_number", "reference"], party: "employees", date: "date" },
  { kind: "Salary payment", scope: "payroll", path: "/payroll/payments", table: "salary_payments", columns: ["payment_number", "reference"], date: "date" },
  { kind: "Account", scope: "banking", path: "/banking/accounts", table: "bank_accounts", columns: ["name", "bank_name", "account_number_masked", "iban"], detail: "bank_name", where: "d.is_owner = 0" },
  { kind: "Cheque", scope: "banking", path: "/banking/pdcs", table: "post_dated_cheques", columns: ["cheque_number", "pdc_number", "reference"], date: "maturity_date", total: "amount_minor" },
  { kind: "Bank transaction", scope: "banking", path: "/banking/transactions", table: "bank_transactions", columns: ["transaction_number", "description", "contact_name", "reference"], detail: "contact_name", date: "date" },
  { kind: "Transfer", scope: "banking", path: "/banking/transfers", table: "bank_transfers", columns: ["transfer_number", "reference"], date: "date" },
  { kind: "Journal entry", scope: "accounting", path: "/accounting/journal", table: "journal_entries", columns: ["entry_number"], date: "date" },
];

const PER_KIND = 5;
const MAX_RESULTS = 25;
const PARTY_COLUMN = { customers: "customer_id", suppliers: "supplier_id", employees: "employee_id" };

/**
 * Finds customers, suppliers, documents, items, projects, employees and
 * journal entries by number, name or reference, among what the user may view.
 * An exact match comes first, then what starts with the text, then the rest,
 * newest first.
 */
export function searchBusiness(businessId: string, userId: string, text: string): SearchResult[] {
  const query = text.trim().slice(0, 100);
  if (query.length < 2) return [];
  const { sqlite } = getBusinessDb(businessId, userId);
  const escaped = query.replace(/[\\%_]/g, (character) => `\\${character}`);
  const allowed = new Map<PermissionScope, boolean>();
  const may = (scope: PermissionScope) => {
    if (!allowed.has(scope)) allowed.set(scope, hasActionPermission(businessId, userId, scope, "view"));
    return allowed.get(scope)!;
  };

  const asked = SOURCES.map((source, order) => ({ ...source, order, named: RECORD_NAMES[source.table] })).filter((source) => may(source.scope));
  const selectOf = ({ columns, table, party, date, dateSql = date && `d.${date}`, total, detail, named, order, where: only }: (typeof asked)[number]) => {
    // An entry of payroll opens only for who may see what each person earns.
    const where = table === "journal_entries" && !may("payroll") ? `NOT ${payrollSourceSql("d.source_type")}` : only;
    return `SELECT * FROM (
      SELECT ${order} AS source, d.id, d.${columns[0]} AS number,${named ? ` ${named.columns},` : ""}
        ${detail ? `d.${detail}` : "NULL"} AS detail,
        ${party ? "p.name" : "NULL"} AS party,
        ${dateSql ?? "NULL"} AS date,
        ${total ? `d.${total}` : "NULL"} AS total,
        ${total ? "d.currency_code" : "NULL"} AS currency,
        ${total ? "(SELECT c.minor_unit FROM currencies c WHERE c.code = d.currency_code)" : "NULL"} AS minorUnit,
        CASE WHEN ${columns.map((column) => `d.${column} = @exact COLLATE NOCASE`).join(" OR ")} THEN 0
             WHEN d.${columns[0]} LIKE @start ESCAPE '\\' THEN 1 ELSE 2 END AS rank
      FROM ${table} d
      ${party ? `LEFT JOIN ${party} p ON p.id = d.${PARTY_COLUMN[party]}` : ""}
      WHERE (${columns.map((column) => `d.${column} LIKE @any ESCAPE '\\'`).join(" OR ")}) ${where ? `AND ${where}` : ""}
      ORDER BY rank, ${dateSql ? `${dateSql} DESC,` : ""} d.${columns[0]}
      LIMIT ${PER_KIND})`;
  };
  // Kinds called by their number or name have the same columns, so one question finds them all; the others are asked one by one.
  const alike = asked.filter((source) => !source.named).map(selectOf);
  const questions = [...(alike.length ? [alike.join(" UNION ALL ")] : []), ...asked.filter((source) => source.named).map(selectOf)];
  type Row = { source: number; id: string; number: string | null; detail: string | null; party: string | null; date: string | null; total: number | null; currency: string | null; minorUnit: number | null; rank: number };
  const rows = questions.flatMap((sql) => sqlite.prepare(sql).all({ any: `%${escaped}%`, start: `${escaped}%`, exact: query }) as Row[]);

  const found = rows.map((row) => {
    const { kind, path, table } = SOURCES[row.source];
    const named = RECORD_NAMES[table];
    const number = row.number ?? "";
    const label = named ? named.name(row as unknown as Record<string, string | null>) : documentTitle(number, kind.toLowerCase());
    // What the name says already is not repeated behind it.
    const more = (text: string | null) => (text && !label.includes(text) ? text : null);
    return {
      rank: row.rank,
      order: row.source,
      result: {
        id: `${table}/${row.id}`,
        kind,
        label,
        detail: [isDraftNumber(number) ? null : more(number), more(row.detail), more(row.party), row.date ? formatDate(row.date) : null, row.total !== null && row.currency ? formatMoney(row.total, row.currency, row.minorUnit ?? undefined) : null].filter(Boolean).join(" · "),
        path: `${path}/${row.id}`,
      },
    };
  });
  return found.sort((a, b) => a.rank - b.rank || a.order - b.order).slice(0, MAX_RESULTS).map((entry) => entry.result);
}
