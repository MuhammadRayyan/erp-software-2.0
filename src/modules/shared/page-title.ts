import "server-only";

import { primaryNav, settingsNav } from "@/components/app-shell/nav-items";
import { getCurrentSession } from "@/core/auth/session";
import { getBusinessDb } from "@/core/db/business";
import { moduleForBusinessPath } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { SETTINGS_GROUPS } from "@/modules/settings/settings-registry";

type RecordPage = { table: string; column: string; noun: string; /** Whose it is: the table and the column that points to it. */ of?: [table: string, key: string]; /** Said before a name that alone says too little. */ named?: string };

const customer: RecordPage["of"] = ["customers", "customer_id"];
const supplier: RecordPage["of"] = ["suppliers", "supplier_id"];
const employee: RecordPage["of"] = ["employees", "employee_id"];

/** The records with a page of their own, by the start of their address. */
const RECORDS: Record<string, RecordPage> = {
  customers: { table: "customers", column: "name", noun: "customer" },
  suppliers: { table: "suppliers", column: "name", noun: "supplier" },
  projects: { table: "projects", column: "name", noun: "project" },
  "sales/quotes": { table: "sales_quotes", column: "quote_number", noun: "quote", of: customer },
  "sales/orders": { table: "sales_orders", column: "order_number", noun: "sales order", of: customer },
  "sales/proformas": { table: "sales_proformas", column: "proforma_number", noun: "pro forma", of: customer },
  "sales/invoices": { table: "sales_invoices", column: "invoice_number", noun: "invoice", of: customer },
  "sales/credit-notes": { table: "sales_credit_notes", column: "credit_note_number", noun: "credit note", of: customer },
  "sales/delivery-notes": { table: "delivery_notes", column: "delivery_number", noun: "delivery note", of: customer },
  "sales/receipts": { table: "receipts", column: "receipt_number", noun: "receipt", of: customer },
  "sales/refunds": { table: "customer_refunds", column: "refund_number", noun: "refund", of: customer },
  "purchases/quotes": { table: "purchase_quotes", column: "quote_number", noun: "purchase quote", of: supplier },
  "purchases/orders": { table: "purchase_orders", column: "order_number", noun: "purchase order", of: supplier },
  "purchases/proformas": { table: "purchase_proformas", column: "proforma_number", noun: "supplier pro forma", of: supplier },
  "purchases/invoices": { table: "purchase_invoices", column: "internal_number", noun: "purchase invoice", of: supplier },
  "purchases/debit-notes": { table: "debit_notes", column: "debit_note_number", noun: "debit note", of: supplier },
  "purchases/goods-receipts": { table: "goods_receipts", column: "receipt_number", noun: "goods receipt", of: supplier },
  "purchases/payments": { table: "supplier_payments", column: "payment_number", noun: "payment", of: supplier },
  "purchases/refunds": { table: "supplier_refunds", column: "refund_number", noun: "refund", of: supplier },
  "banking/accounts": { table: "bank_accounts", column: "name", noun: "account" },
  "banking/transactions": { table: "bank_transactions", column: "transaction_number", noun: "bank transaction" },
  "banking/transfers": { table: "bank_transfers", column: "transfer_number", noun: "transfer" },
  "banking/pdcs": { table: "post_dated_cheques", column: "pdc_number", noun: "cheque" },
  "inventory/items": { table: "inventory_items", column: "name", noun: "item" },
  "inventory/locations": { table: "inventory_locations", column: "name", noun: "location" },
  "inventory/adjustments": { table: "stock_adjustments", column: "adjustment_number", noun: "stock adjustment", of: ["inventory_items", "item_id"] },
  "accounting/journal": { table: "journal_entries", column: "entry_number", noun: "journal entry" },
  "payroll/employees": { table: "employees", column: "name", noun: "employee" },
  "payroll/payslips": { table: "payslips", column: "payslip_number", noun: "payslip", of: employee },
  "payroll/payments": { table: "salary_payments", column: "payment_number", noun: "salary payment" },
  "payroll/advances": { table: "employee_advances", column: "advance_number", noun: "advance", of: employee },
  "payroll/end-of-service": { table: "employees", column: "name", noun: "settlement", named: "End of service" },
  "tax/vat/periods": { table: "vat_periods", column: "period_reference", noun: "VAT period", named: "VAT return" },
};

/** Money that came or went is recorded, not made: as the buttons say. */
const MONEY = new Set(["sales/receipts", "purchases/payments"]);

/** What follows a record's name on its other pages. */
const PARTS: Record<string, string> = { reconcile: "Reconciliation", import: "Import statement", statement: "Statement" };

/** Pages whose address doesn't read as their name. */
const NAMES: Record<string, string> = {
  "tax/vat": "VAT return",
  "tax/vat/review": "VAT data review",
  "reports/vat-transactions": "VAT transactions",
  forbidden: "No access",
};

const PAGES = new Map([
  ...SETTINGS_GROUPS.flatMap((group) => group.items.map((page) => [page.path, page.title] as const)),
  ...[...primaryNav.flatMap((group) => group.items), settingsNav].map((page) => [page.path, page.label] as const),
].map(([path, name]) => [path.replace(/^\//, ""), name]));

function recordName(businessId: string, userId: string, page: RecordPage, id: string) {
  const [table, key] = page.of ?? [];
  const sql = table
    ? `SELECT r.${page.column} AS name, o.name AS owner FROM ${page.table} r LEFT JOIN ${table} o ON o.id = r.${key} WHERE r.id = ?`
    : `SELECT ${page.column} AS name, NULL AS owner FROM ${page.table} WHERE id = ?`;
  return getBusinessDb(businessId, userId).sqlite.prepare(sql).get(id) as { name: string | null; owner: string | null } | undefined;
}

/**
 * The name of a page in the browser's tab, history and bookmarks, from its
 * address: "INV-00050 · Palm Court Restaurant LLC", "New quote", "General
 * ledger". One place for all pages of a business (its layout uses it); a page
 * with a `metadata` title of its own keeps that.
 */
export async function pageTitle(businessId: string, pathname: string): Promise<string | undefined> {
  const path = pathname.replace(`/b/${businessId}`, "").replace(/^\/|\/$/g, "");
  if (!path) return undefined;
  const known = NAMES[path] ?? PAGES.get(path);
  if (known) return known;
  const [, section, id, part] = /^(.+?)\/([^/]+)(?:\/(edit|reconcile|import|statement))?$/.exec(path) ?? [];
  const record = RECORDS[section];
  if (record && id === "new") return `${MONEY.has(section) ? "Record" : "New"} ${record.noun}`;
  if (record) {
    const session = await getCurrentSession();
    const scope = moduleForBusinessPath(pathname);
    // The name of a record is for those who may open it.
    if (!session?.user || (scope && !hasActionPermission(businessId, session.user.id, scope.module, "view"))) return undefined;
    const found = recordName(businessId, session.user.id, record, id);
    if (!found?.name) return undefined;
    if (part === "edit") return `Edit ${found.name}`;
    if (part) return `${PARTS[part]} · ${found.name}`;
    if (record.named) return `${record.named} · ${found.name}`;
    return [found.name, found.owner].filter(Boolean).join(" · ");
  }
  const last = path.split("/").pop()!;
  if (/^[0-9a-f]{8}-/.test(last)) return undefined;
  const words = last.replaceAll("-", " ");
  return `${words[0].toUpperCase()}${words.slice(1)}`;
}
