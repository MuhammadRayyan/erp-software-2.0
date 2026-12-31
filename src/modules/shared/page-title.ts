import { BULK_ACCOUNT_CHANGE, MONTH_END_RATES } from "@/modules/accounting/journal-source";
import "server-only";

import { primaryNav, settingsNav } from "@/components/app-shell/nav-items";
import { getCurrentSession } from "@/core/auth/session";
import { getBusinessDb } from "@/core/db/business";
import { moduleForBusinessPath } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { pageSearch } from "@/lib/open-saved";
import { wayBackOf } from "@/lib/way-back";
import { documentTitle, isDraftNumber } from "@/lib/document-name";
import { RECORD_NAMES } from "@/modules/documents/record-names";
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
  "accounting/find-and-recode": BULK_ACCOUNT_CHANGE,
  "accounting/fx-revaluation": MONTH_END_RATES,
  forbidden: "No access",
};

const PAGES = new Map([
  ...SETTINGS_GROUPS.flatMap((group) => group.items.map((page) => [page.path, page.title] as const)),
  ...[...primaryNav.flatMap((group) => group.items), settingsNav].map((page) => [page.path, page.label] as const),
].map(([path, name]) => [path.replace(/^\//, ""), name]));

/** The menu page of a list that shares it: supplier refunds stand under Receipts. */
const SHARED = new Map(primaryNav.flatMap((group) => group.items).flatMap((item) => (item.also ?? []).map((path) => [path.slice(1), item.label] as const)));

function recordName(businessId: string, userId: string, page: RecordPage, id: string) {
  const [table, key] = page.of ?? [];
  const named = RECORD_NAMES[page.table];
  const sql = `SELECT d.${page.column} AS number, ${table ? "p.name" : "NULL"} AS owner${named ? `, ${named.columns}` : ""}
    FROM ${page.table} d ${table ? `LEFT JOIN ${table} p ON p.id = d.${key}` : ""} WHERE d.id = ?`;
  const row = getBusinessDb(businessId, userId).sqlite.prepare(sql).get(id) as (Record<string, string | null> & { number: string | null; owner: string | null }) | undefined;
  if (!row?.number) return undefined;
  const name = named ? named.name(row) : documentTitle(row.number, page.noun);
  // A name that says whose it is has the number behind it, a number whose it is.
  return { name, behind: row.owner && !name.includes(row.owner) ? row.owner : named && !isDraftNumber(row.number) && row.number !== name ? row.number : null };
}

/**
 * What stands at an address inside a business: a page with a fixed name, a form
 * for a new record, or a record (`found` only for those who may open it).
 */
async function placeOf(businessId: string, pathname: string) {
  const path = pathname.replace(`/b/${businessId}`, "").replace(/^\/|\/$/g, "");
  const page = NAMES[path] ?? PAGES.get(path);
  if (page) return { path, page };
  const [, section, id, part] = /^(.+?)\/([^/]+)(?:\/(edit|reconcile|import|statement))?$/.exec(path) ?? [];
  const record = RECORDS[section];
  if (!record) return { path };
  if (id === "new") return { path, page: `${MONEY.has(section) ? "Record" : "New"} ${record.noun}` };
  const session = await getCurrentSession();
  const scope = moduleForBusinessPath(pathname);
  const found = session?.user && (!scope || hasActionPermission(businessId, session.user.id, scope.module, "view"))
    ? recordName(businessId, session.user.id, record, id) : undefined;
  return { path, record, part, found };
}

/**
 * The name of a page in the browser's tab, history and bookmarks, from its
 * address: "INV-00050 · Palm Court Restaurant LLC", "New quote", "General
 * ledger". One place for all pages of a business (its layout uses it); a page
 * with a `metadata` title of its own keeps that.
 */
export async function pageTitle(businessId: string, pathname: string): Promise<string | undefined> {
  const { path, page, record, part, found } = await placeOf(businessId, pathname);
  if (page || !path) return page;
  if (record) {
    if (!found) return undefined;
    if (part === "edit") return `Edit ${found.name}`;
    if (part) return `${PARTS[part]} · ${found.name}`;
    if (record.named) return `${record.named} · ${found.name}`;
    return [found.name, found.behind].filter(Boolean).join(" · ");
  }
  const last = path.split("/").pop()!;
  if (/^[0-9a-f]{8}-/.test(last)) return undefined;
  const words = last.replaceAll("-", " ");
  return `${words[0].toUpperCase()}${words.slice(1)}`;
}

/** The menu's own page above an address: "Sales invoices" for a tab or a record of that list. */
function pageAbove(path: string) {
  const parts = path.split("/");
  for (let length = parts.length; length > 0; length -= 1) {
    const above = parts.slice(0, length).join("/");
    const page = PAGES.get(above) ?? SHARED.get(above);
    if (page) return page;
  }
  return "Back";
}

/** What the link back is called: the record's number or name ("INV-00055"), or the page's. `href`: a checked way back (`wayBackOf`). */
export async function wayBackLabel(businessId: string, href: string): Promise<string> {
  const { path, page, part, found } = await placeOf(businessId, href.split(/[?#]/, 1)[0]);
  if (page) return page;
  if (!found) return pageAbove(path);
  return part && part !== "edit" ? `${PARTS[part]} · ${found.name}` : found.name;
}

/** The way back for a settings page's `SettingsShell`; nothing without one. */
export async function settingsWayBack(businessId: string): Promise<{ backHref?: string; backLabel?: string }> {
  const back = wayBackOf(await pageSearch(), businessId);
  return back ? { backHref: back.href, backLabel: await wayBackLabel(businessId, back.href) } : {};
}
