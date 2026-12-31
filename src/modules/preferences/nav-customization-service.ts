import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { eq } from "drizzle-orm";
import { getBusinessDb } from "@/core/db/business";
import { formDefaults } from "@/core/db/business-schema";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { approvalsEnabled } from "@/modules/approvals/approvals-switch";
import { eInvoicingOn } from "@/modules/einvoicing/settings-service";
import { showsOtherCurrencies } from "@/modules/currency/exchange-rate";
import {
  APPROVAL_QUEUE_PATH,
  EINVOICING_PATH,
  FX_REVALUATION_PATH,
  NAV_CUSTOMIZATION_FORM_TYPE,
  normalizeHiddenNavPaths,
  normalizeNavGroups,
  type NavCustomization,
} from "@/components/app-shell/nav-customization";

const DEFAULT_CUSTOMIZATION: NavCustomization = { hiddenPaths: [], groups: null };

/**
 * What makes a page of the short menu show by itself. A page without a line
 * here (the chart of accounts always has records) waits for somebody to tick it.
 */
const HAS_RECORDS: Record<string, string> = {
  "/sales/orders": "SELECT 1 FROM sales_orders",
  "/sales/proformas": "SELECT 1 FROM sales_proformas",
  "/sales/credit-notes": "SELECT 1 FROM sales_credit_notes",
  "/sales/delivery-notes": "SELECT 1 FROM delivery_notes",
  "/purchases/quotes": "SELECT 1 FROM purchase_quotes",
  "/purchases/orders": "SELECT 1 FROM purchase_orders",
  "/purchases/proformas": "SELECT 1 FROM purchase_proformas",
  "/purchases/debit-notes": "SELECT 1 FROM debit_notes",
  "/purchases/goods-receipts": "SELECT 1 FROM goods_receipts",
  "/banking/transactions": "SELECT 1 FROM bank_transfers",
  "/banking/pdcs": "SELECT 1 FROM post_dated_cheques",
  "/projects": "SELECT 1 FROM projects",
  "/inventory/items": "SELECT 1 FROM inventory_items",
  "/inventory/locations": "SELECT 1 FROM inventory_locations LIMIT 1 OFFSET 1",
  "/inventory/adjustments": "SELECT 1 FROM stock_adjustments",
  "/accounting/journal": "SELECT 1 FROM manual_journals",
  [FX_REVALUATION_PATH]: "SELECT 1 FROM bank_accounts WHERE currency_code <> (SELECT code FROM currencies WHERE is_base = 1)",
  "/payroll/payments": "SELECT 1 FROM salary_payments",
  "/payroll/advances": "SELECT 1 FROM employee_advances",
  "/payroll/end-of-service": "SELECT 1 FROM employees WHERE leaving_date IS NOT NULL",
};

/** Of the pages that wait for their first record, those still waiting. */
function stillWaiting(sqlite: Database.Database, paths: readonly string[]): string[] {
  const known = paths.filter((path) => HAS_RECORDS[path]);
  if (!known.length) return [...paths];
  const used = sqlite.prepare(`SELECT ${known.map((path, index) => `EXISTS(${HAS_RECORDS[path]}) AS p${index}`).join(", ")}`).get() as Record<string, number>;
  return paths.filter((path) => !known.includes(path) || !used[`p${known.indexOf(path)}`]);
}

/** The menu a new business starts with: these pages wait for their first record. */
export function storeShortMenu(sqlite: Database.Database, untilUsed: readonly string[]) {
  store(sqlite, { hiddenPaths: [], groups: null, untilUsed: normalizeHiddenNavPaths(untilUsed) });
}

type StoredNav = NavCustomization & { /** Hidden until they have records. */ untilUsed?: string[] };

function store(sqlite: Database.Database, nav: StoredNav) {
  const payloadJson = JSON.stringify(nav);
  if (payloadJson.length > 16_384) throw new Error("Navigation customization payload exceeds size limit.");
  sqlite.prepare(`INSERT INTO form_defaults (id, form_type, payload_json, updated_at) VALUES (?, ?, ?, ?)
    ON CONFLICT(form_type) DO UPDATE SET payload_json = excluded.payload_json, updated_at = excluded.updated_at`)
    .run(randomUUID(), NAV_CUSTOMIZATION_FORM_TYPE, payloadJson, new Date().toISOString());
}

/** The sidebar setup of a business: hidden items (`waiting`: those of them that show by themselves with their first record), and its own order and groups if it has any. */
export function readNavCustomization(businessId: string, userId: string): NavCustomization & { waiting: string[] } {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { untilUsed = [], ...nav } = readStored(businessId, userId);
  const waiting = untilUsed.length ? stillWaiting(sqlite, untilUsed) : [];
  return { ...nav, hiddenPaths: waiting.length ? normalizeHiddenNavPaths([...nav.hiddenPaths, ...waiting]) : nav.hiddenPaths, waiting };
}

export function getNavCustomization(businessId: string, userId: string): NavCustomization {
  const { hiddenPaths, groups } = readNavCustomization(businessId, userId);
  return { hiddenPaths, groups };
}

function readStored(businessId: string, userId: string): StoredNav {
  const { db } = getBusinessDb(businessId, userId);
  const row = db
    .select()
    .from(formDefaults)
    .where(eq(formDefaults.formType, NAV_CUSTOMIZATION_FORM_TYPE))
    .get();
  if (!row) return DEFAULT_CUSTOMIZATION;
  try {
    const parsed = JSON.parse(row.payloadJson) as Partial<Record<keyof StoredNav, unknown>> | null;
    return { hiddenPaths: normalizeHiddenNavPaths(parsed?.hiddenPaths), groups: normalizeNavGroups(parsed?.groups), untilUsed: normalizeHiddenNavPaths(parsed?.untilUsed) };
  } catch {
    return DEFAULT_CUSTOMIZATION;
  }
}

/** Pages of something that is switched off: they are neither in the menu nor in its setup. */
export function switchedOffNavPaths(businessId: string, userId: string): string[] {
  return [
    ...(approvalsEnabled() ? [] : [APPROVAL_QUEUE_PATH]),
    ...(eInvoicingOn(businessId, userId) ? [] : [EINVOICING_PATH]),
    ...(showsOtherCurrencies(businessId, userId) ? [] : [FX_REVALUATION_PATH]),
  ];
}

/** What the sidebar leaves out: what the business hid, and what is switched off. */
export function getHiddenNavPaths(businessId: string, userId: string): string[] {
  return [...getNavCustomization(businessId, userId).hiddenPaths, ...switchedOffNavPaths(businessId, userId)];
}

/** Save the sidebar setup of a business in `form_defaults` without modifying user `FORM_TYPES`. */
export function saveNavCustomization(
  businessId: string,
  userId: string,
  raw: { hiddenPaths?: unknown; groups?: unknown } | null | undefined,
): NavCustomization {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const saved: NavCustomization = { hiddenPaths: normalizeHiddenNavPaths(raw?.hiddenPaths), groups: normalizeNavGroups(raw?.groups) };
  const { sqlite } = getBusinessDb(businessId, userId);
  // A page that waits for its first record keeps waiting, unless it is ticked, or was unticked although it has records.
  const untilUsed = readNavCustomization(businessId, userId).waiting.filter((path) => saved.hiddenPaths.includes(path));
  store(sqlite, untilUsed.length ? { ...saved, hiddenPaths: saved.hiddenPaths.filter((path) => !untilUsed.includes(path)), untilUsed } : saved);

  recordActivity(businessId, { userId, action: "updated", entityType: "settings", entityId: "nav-customization", summary: "Customized the menu", sqlite });
  return saved;
}
