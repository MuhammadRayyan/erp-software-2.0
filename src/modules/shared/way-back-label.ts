import "server-only";

import { primaryNav, settingsNav } from "@/components/app-shell/nav-items";
import { requireUser } from "@/core/auth/session";
import { getBusinessDb } from "@/core/db/business";
import { moduleForBusinessPath } from "@/core/permissions/module-access";
import { hasActionPermission } from "@/core/permissions/permissions";
import { pageSearch } from "@/lib/open-saved";
import { wayBackOf } from "@/lib/way-back";
import { SETTINGS_GROUPS } from "@/modules/settings/settings-registry";

/** Where the number or name of the record on a page is kept: its section, and the table and column. */
const RECORDS: Record<string, [table: string, column: string]> = {
  customers: ["customers", "name"],
  suppliers: ["suppliers", "name"],
  "sales/quotes": ["sales_quotes", "quote_number"],
  "sales/orders": ["sales_orders", "order_number"],
  "sales/proformas": ["sales_proformas", "proforma_number"],
  "sales/invoices": ["sales_invoices", "invoice_number"],
  "sales/credit-notes": ["sales_credit_notes", "credit_note_number"],
  "sales/delivery-notes": ["delivery_notes", "delivery_number"],
  "sales/receipts": ["receipts", "receipt_number"],
  "sales/refunds": ["customer_refunds", "refund_number"],
  "purchases/quotes": ["purchase_quotes", "quote_number"],
  "purchases/orders": ["purchase_orders", "order_number"],
  "purchases/proformas": ["purchase_proformas", "proforma_number"],
  "purchases/invoices": ["purchase_invoices", "internal_number"],
  "purchases/debit-notes": ["debit_notes", "debit_note_number"],
  "purchases/goods-receipts": ["goods_receipts", "receipt_number"],
  "purchases/payments": ["supplier_payments", "payment_number"],
  "purchases/refunds": ["supplier_refunds", "refund_number"],
  "banking/accounts": ["bank_accounts", "name"],
  "banking/transactions": ["bank_transactions", "transaction_number"],
  "banking/transfers": ["bank_transfers", "transfer_number"],
  "banking/pdcs": ["post_dated_cheques", "pdc_number"],
  "inventory/items": ["inventory_items", "name"],
  "inventory/locations": ["inventory_locations", "name"],
  "inventory/adjustments": ["stock_adjustments", "adjustment_number"],
  projects: ["projects", "name"],
  "accounting/journal": ["manual_journals", "journal_number"],
  "payroll/employees": ["employees", "name"],
  "payroll/end-of-service": ["employees", "name"],
  "payroll/payslips": ["payslips", "payslip_number"],
  "payroll/payments": ["salary_payments", "payment_number"],
  "payroll/advances": ["employee_advances", "advance_number"],
};

const PAGES: { label: string; path: string; also?: readonly string[] }[] = [
  ...primaryNav.flatMap((group) => group.items),
  settingsNav,
  ...SETTINGS_GROUPS.flatMap((group) => group.items.map((page) => ({ label: page.title, path: page.path }))),
];

/** What the link back is called: the record's number or name, or the page's. `href`: a checked way back (`wayBackOf`). */
export async function wayBackLabel(businessId: string, href: string): Promise<string> {
  const pathname = href.split(/[?#]/, 1)[0];
  const path = pathname.replace(`/b/${businessId}/`, "");
  const page = PAGES.filter((item) => [item.path, ...(item.also ?? [])].some((own) => `/${path}` === own || `/${path}`.startsWith(`${own}/`)))
    .sort((a, b) => b.path.length - a.path.length)[0]?.label ?? "Back";
  const [, section, id, rest] = /^(.+?)\/([^/]+)(?:\/(edit|reconcile))?$/.exec(path) ?? [];
  const record = section ? RECORDS[section] : undefined;
  if (!record) return page;
  if (id === "new") return `New ${page.replace(/ies$/, "y").replace(/s$/, "").toLowerCase()}`;
  const user = await requireUser();
  const scope = moduleForBusinessPath(pathname);
  if (scope && !hasActionPermission(businessId, user.id, scope.module, "view")) return page;
  const row = getBusinessDb(businessId, user.id).sqlite.prepare(`SELECT ${record[1]} AS name FROM ${record[0]} WHERE id = ?`).get(id) as { name: string | null } | undefined;
  return row?.name ? (rest === "reconcile" ? `${row.name}: reconciliation` : row.name) : page;
}

/** The way back for a settings page's `SettingsShell`; nothing without one. */
export async function settingsWayBack(businessId: string): Promise<{ backHref?: string; backLabel?: string }> {
  const back = wayBackOf(await pageSearch(), businessId);
  return back ? { backHref: back.href, backLabel: await wayBackLabel(businessId, back.href) } : {};
}
