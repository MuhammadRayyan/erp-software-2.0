/**
 * Characterization ("golden master") test for the six non-invoice trade
 * documents: sales quotes, sales orders, purchase quotes, purchase orders,
 * delivery notes and goods receipts; then receipts and supplier payments
 * (create, approval, revert, submit, delete, void, apply credit, lists, detail)
 * and the customer / supplier statement, aging and totals read models.
 *
 * It drives every service command (create, edit, issue, close, cancel, delete,
 * revise, convert via source links, post, void) including the error paths, and
 * after each step records:
 *   - the command's return value or error message,
 *   - every business-database row the step inserted, changed or deleted
 *     (documents, lines, numbering, stock movements, journals, activity log,
 *     approvals, custom field values ...).
 *
 * UUIDs are replaced by stable tokens (#1, #2 ... in order of first
 * appearance), ISO timestamps by <ts> and the business "today" by <today>, so
 * the transcript is deterministic. The transcript is compared with the
 * committed snapshot; any change in validation messages, DB writes, journals,
 * stock movements or activity entries fails the test.
 *
 * Regenerate (only when a behaviour change is intended):
 *   UPDATE_SNAPSHOTS=1 node --import tsx --import ./scripts/test-isolation.mjs \
 *     --test tests/integration/document-engine-characterization.test.ts
 */
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-doc-engine-")),
  BETTER_AUTH_SECRET: "document-engine-characterization-secret",
  NODE_ENV: "test",
  ERP_APPROVALS: "on",
});

const SNAPSHOT = path.join(import.meta.dirname, "fixtures", "document-engine-characterization.snapshot.txt");

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createProject } = await import("../../src/modules/projects/project-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveInventoryLocation } = await import("../../src/modules/inventory/inventory-location-service");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const sq = await import("../../src/modules/sales-quotes/quote-service");
const so = await import("../../src/modules/sales-orders/sales-order-service");
const pq = await import("../../src/modules/purchase-quotes/purchase-quote-service");
const po = await import("../../src/modules/purchase-orders/purchase-order-service");
const dn = await import("../../src/modules/inventory/delivery-note-service");
const gr = await import("../../src/modules/inventory/goods-receipt-service");
const rc = await import("../../src/modules/receipts/receipt-service");
const sp = await import("../../src/modules/supplier-payments/supplier-payment-service");
const cst = await import("../../src/modules/reports/customer-statement-service");
const sst = await import("../../src/modules/reports/supplier-statement-service");
const { saveApprovalRules } = await import("../../src/modules/approvals/approval-policy");
const { createCustomerRefund, createSupplierRefund } = await import("../../src/modules/settlement/party-credit-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveDebitNote } = await import("../../src/modules/debit-notes/debit-note-service");
const { getSystemDb } = await import("../../src/core/db/system");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { users, memberships } = await import("../../src/core/db/system-schema");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const adminId = seeded.admin.id;
const standardId = seeded.standard.id;
const { sqlite } = getBusinessDb(businessId, adminId);

// ---------------------------------------------------------------------------
// Fixture data (created before recording starts; not part of the transcript)
// ---------------------------------------------------------------------------
const settings = sqlite.prepare(`
  SELECT default_sales_account_id AS sales, default_purchase_expense_account_id AS expense
  FROM business_accounting_settings WHERE id = 'default'
`).get() as { sales: string; expense: string };
const salesVat = (sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('sales','both') AND rate_basis_points = 500 AND is_active = 1 ORDER BY id LIMIT 1").get() as { id: string }).id;
const purchaseVat = (sqlite.prepare("SELECT id FROM tax_codes WHERE direction IN ('purchases','both') AND rate_basis_points = 500 AND is_active = 1 ORDER BY id LIMIT 1").get() as { id: string }).id;
const seedItem = sqlite.prepare("SELECT sales_account_id, inventory_asset_account_id, cost_of_sales_account_id FROM inventory_items WHERE is_active = 1 ORDER BY name LIMIT 1").get() as {
  sales_account_id: string; inventory_asset_account_id: string; cost_of_sales_account_id: string;
};
const customerId = createCustomer(businessId, adminId, { name: "Characterization Customer LLC", isActive: true });
const customer2Id = createCustomer(businessId, adminId, { name: "Characterization Other Customer", isActive: true });
const supplierId = createSupplier(businessId, adminId, { name: "Characterization Supplier FZE", isActive: true });
const projectId = createProject(businessId, adminId, { code: "CHAR-PRJ", name: "Characterization Project", customerId, status: "active" });
const itemA = saveInventoryItem(businessId, adminId, {
  trackStock: true,
  sku: "CHAR-A", name: "Characterization Widget A", unitId: "pcs", salesPrice: "50.00", purchasePrice: "20.00",
  salesAccountId: seedItem.sales_account_id, inventoryAssetAccountId: seedItem.inventory_asset_account_id, costOfSalesAccountId: seedItem.cost_of_sales_account_id,
});
const itemB = saveInventoryItem(businessId, adminId, {
  trackStock: true,
  sku: "CHAR-B", name: "Characterization Widget B", unitId: "box", salesPrice: "80.00", purchasePrice: "30.00",
  salesAccountId: seedItem.sales_account_id, inventoryAssetAccountId: seedItem.inventory_asset_account_id, costOfSalesAccountId: seedItem.cost_of_sales_account_id,
});
const itemC = saveInventoryItem(businessId, adminId, {
  trackStock: true,
  sku: "CHAR-C", name: "Characterization Widget C", unitId: "kg", salesPrice: "", purchasePrice: "",
  salesAccountId: seedItem.sales_account_id, inventoryAssetAccountId: seedItem.inventory_asset_account_id, costOfSalesAccountId: seedItem.cost_of_sales_account_id,
});
const locationId = saveInventoryLocation(businessId, adminId, { code: "CHAR", name: "Characterization Store", isActive: true });
const sqLineField = createCustomFieldDefinition(businessId, adminId, { entityType: "sales_quote_line", name: "Char Serial", fieldType: "text" });
const soLineField = createCustomFieldDefinition(businessId, adminId, { entityType: "sales_order_line", name: "Char Serial", fieldType: "text" });
const pqLineField = createCustomFieldDefinition(businessId, adminId, { entityType: "purchase_quote_line", name: "Char Serial", fieldType: "text" });
const poLineField = createCustomFieldDefinition(businessId, adminId, { entityType: "purchase_order_line", name: "Char Serial", fieldType: "text" });

const D = (day: number) => `2035-03-${String(day).padStart(2, "0")}`;
const rate = (date: string) => ({ currencyCode: "AED", exchangeRateToBase: "1", exchangeRateDate: date, exchangeRateSource: "Base" as const });

// A posted sales invoice for itemA (delivery-note source) and a posted
// purchase invoice for itemB with a discount (goods-receipt costing source).
const salesInvoiceId = createInvoice(businessId, adminId, {
  ...rate(D(1)), customerId, invoiceDate: D(1), taxDate: D(1), dueDate: D(28), supplyEmirate: "dubai", reference: "CHAR-SI",
  lines: [{ itemId: itemA, description: "Widget A invoiced", quantity: "4", unitPrice: "50.00", salesAccountId: settings.sales, taxCodeId: salesVat }],
}, "post");
const salesInvoiceLineId = (sqlite.prepare("SELECT id FROM sales_invoice_lines WHERE invoice_id = ?").get(salesInvoiceId) as { id: string }).id;
const purchaseInvoiceId = savePurchaseInvoice(businessId, adminId, {
  ...rate(D(1)), supplierId, supplierInvoiceNumber: "CHAR-PI", invoiceDate: D(1), taxDate: D(1), dueDate: D(28),
  lines: [{ itemId: itemB, description: "Widget B invoiced", quantity: "3", unitPrice: "33.33", discountType: "percentage", discountValue: "10", expenseAccountId: seedItem.inventory_asset_account_id, taxCodeId: purchaseVat }],
}, "post");
const purchaseInvoiceLineId = (sqlite.prepare("SELECT id FROM purchase_invoice_lines WHERE purchase_invoice_id = ?").get(purchaseInvoiceId) as { id: string }).id;

// Receipts / supplier payments use the default bank and a non-admin purchases
// user (the seeded standard user has sales only), added to the business when
// the settlement scenario starts so earlier approval notifications stay as they were.
const bankId = (sqlite.prepare("SELECT default_bank_account_id AS id FROM business_accounting_settings WHERE id = 'default'").get() as { id: string }).id;
const clerkId = randomUUID();

// ---------------------------------------------------------------------------
// Transcript machinery
// ---------------------------------------------------------------------------
const today = getBusinessTodayIso();
const tokens = new Map<string, string>();
const UUID = /[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}/gi;
const ISO_TS = /\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}(?:\.\d+)?Z/g;
function normalize(text: string) {
  return text
    .replaceAll(adminId, "<admin>")
    .replaceAll(standardId, "<standard>")
    .replaceAll(clerkId, "<clerk>")
    .replace(UUID, (id) => {
      const key = id.toLowerCase();
      if (!tokens.has(key)) tokens.set(key, `#${tokens.size + 1}`);
      return tokens.get(key)!;
    })
    .replace(ISO_TS, "<ts>")
    .replace(/\\?"content_hash\\?":\\?"[0-9a-f]{64}\\?"/g, `"content_hash":"<hash>"`)
    .replace(ISO_DATE, relativeDate);
}

// The demo business is seeded relative to today, so dates near today are
// recorded as offsets ("<today-5>") and the transcript does not change daily.
// The characterization documents themselves use fixed dates far in the future.
const ISO_DATE = /\b\d{4}-\d{2}-\d{2}\b/g;
const DAY_MS = 86_400_000;
function relativeDate(date: string) {
  const days = Math.round((Date.parse(`${date}T00:00:00Z`) - Date.parse(`${today}T00:00:00Z`)) / DAY_MS);
  if (Number.isNaN(days) || Math.abs(days) > 400) return date;
  return days === 0 ? "<today>" : `<today${days > 0 ? "+" : ""}${days}>`;
}

type Dump = Map<string, Map<number, string>>;
const tableNames = (sqlite.prepare("SELECT name FROM sqlite_master WHERE type = 'table' AND name NOT LIKE 'sqlite_%' ORDER BY name").all() as { name: string }[])
  .map((row) => row.name)
  // FTS shadow tables mirror activity_logs; the base table is enough.
  .filter((name) => !/_fts(_|$)/.test(name));
function dump(): Dump {
  const result: Dump = new Map();
  for (const table of tableNames) {
    let rows: Record<string, unknown>[];
    try {
      rows = sqlite.prepare(`SELECT rowid AS __rowid, * FROM "${table}" ORDER BY rowid`).all() as Record<string, unknown>[];
    } catch {
      continue;
    }
    const byRowid = new Map<number, string>();
    for (const row of rows) {
      const rowid = Number(row.__rowid);
      delete row.__rowid;
      byRowid.set(rowid, JSON.stringify(row));
    }
    result.set(table, byRowid);
  }
  return result;
}

const baseline = dump();
const baselineMaxRowid = new Map([...baseline].map(([table, rows]) => [table, Math.max(0, ...rows.keys())]));
let previous = baseline;
const transcript: string[] = [];

function rowLabel(table: string, rowid: number) {
  const max = baselineMaxRowid.get(table) ?? 0;
  return rowid > max ? `${table}[+${rowid - max}]` : `${table}[seed]`;
}

function record(name: string, outcome: { result?: unknown; error?: string }) {
  const current = dump();
  transcript.push(`## ${name}`);
  if (outcome.error !== undefined) transcript.push(`error: ${normalize(outcome.error)}`);
  else transcript.push(`result: ${normalize(JSON.stringify(outcome.result) ?? "undefined")}`);
  for (const table of tableNames) {
    const before = previous.get(table) ?? new Map();
    const after = current.get(table) ?? new Map();
    for (const [rowid, json] of after) {
      const old = before.get(rowid);
      if (old === undefined) transcript.push(`+ ${rowLabel(table, rowid)} ${normalize(json)}`);
      else if (old !== json) transcript.push(`~ ${rowLabel(table, rowid)} ${normalize(json)}`);
    }
    for (const rowid of before.keys()) {
      if (!after.has(rowid)) transcript.push(`- ${rowLabel(table, rowid)}`);
    }
  }
  previous = current;
}

function step<T>(name: string, fn: () => T): T | undefined {
  try {
    const result = fn();
    record(name, { result });
    return result;
  } catch (error) {
    record(name, { error: error instanceof Error ? error.message : String(error) });
    return undefined;
  }
}

// ---------------------------------------------------------------------------
// Inputs
// ---------------------------------------------------------------------------
function salesLines(variant: number, field: string) {
  return [
    { itemId: itemA, description: `Widget A v${variant}`, quantity: `${variant + 1}`, unitPrice: "50.00", discountType: "percentage" as const, discountValue: "5", salesAccountId: "", taxCodeId: salesVat, projectId: "", customFields: { [field]: `SER-${variant}` } },
    { itemId: "", description: `Installation v${variant}`, quantity: "1.5", unitPrice: "120.25", discountType: "fixed" as const, discountValue: "10.00", salesAccountId: settings.sales, taxCodeId: salesVat, projectId },
  ];
}
function purchaseLines(variant: number, field: string) {
  return [
    { itemId: itemB, description: `Widget B v${variant}`, quantity: `${variant + 2}`, unitPrice: "30.00", discountType: "none" as const, discountValue: "0", expenseAccountId: "", taxCodeId: purchaseVat, projectId, customFields: { [field]: `PSER-${variant}` } },
    { itemId: "", description: `Freight v${variant}`, quantity: "1", unitPrice: "75.50", discountType: "percentage" as const, discountValue: "2.5", expenseAccountId: settings.expense, taxCodeId: purchaseVat, projectId: "" },
  ];
}
const salesQuoteInput = (variant: number, extra: Record<string, unknown> = {}) => ({
  ...rate(D(2)), customerId, projectId, amountsIncludeTax: variant % 2 === 0, date: D(2), expectedDate: D(20),
  reference: `SQ-REF-${variant}`, notes: `Quote notes ${variant}`, terms: "Net 30", lines: salesLines(variant, sqLineField), ...extra,
});
const salesOrderInput = (variant: number, extra: Record<string, unknown> = {}) => ({
  ...rate(D(3)), customerId, projectId: "", amountsIncludeTax: false, date: D(3), expectedDate: variant % 2 ? D(15) : "",
  reference: `SO-REF-${variant}`, notes: `Order notes ${variant}`, terms: "", lines: salesLines(variant, soLineField), ...extra,
});
const purchaseQuoteInput = (variant: number, extra: Record<string, unknown> = {}) => ({
  ...rate(D(2)), supplierId, projectId: "", amountsIncludeTax: variant % 2 === 1, date: D(2), expiryDate: D(25),
  reference: `PQ-REF-${variant}`, notes: `PQ notes ${variant}`, terms: "COD", lines: purchaseLines(variant, pqLineField), ...extra,
});
const purchaseOrderInput = (variant: number, extra: Record<string, unknown> = {}) => ({
  ...rate(D(3)), supplierId, projectId, amountsIncludeTax: false, date: D(3), expectedDate: variant % 2 ? D(12) : "",
  reference: `PO-REF-${variant}`, notes: `PO notes ${variant}`, terms: "Net 45", lines: purchaseLines(variant, poLineField), ...extra,
});

// ---------------------------------------------------------------------------
// Scenario
// ---------------------------------------------------------------------------
function runScenario() {
  // ---- Sales quotes -------------------------------------------------------
  const sq1 = step("SQ create draft", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(1), "draft"))!;
  step("SQ edit draft", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(2), "draft", sq1));
  step("SQ edit draft and issue", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(3), "issue", sq1));
  step("SQ edit sent stays sent", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(4), "draft", sq1));
  step("SQ issue non-draft rejected", () => sq.issueSalesQuote(businessId, adminId, sq1));
  const sq2 = step("SQ create draft 2", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(5), "draft"))!;
  step("SQ close draft rejected", () => sq.closeSalesQuote(businessId, adminId, sq2));
  step("SQ issue draft", () => sq.issueSalesQuote(businessId, adminId, sq2));
  step("SQ close sent", () => sq.closeSalesQuote(businessId, adminId, sq2));
  step("SQ edit accepted rejected", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(6), "draft", sq2));
  step("SQ cancel accepted rejected", () => sq.cancelSalesQuote(businessId, adminId, sq2));
  const sq3 = step("SQ create issued directly", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(7), "issue"))!;
  step("SQ cancel sent", () => sq.cancelSalesQuote(businessId, adminId, sq3));
  step("SQ cancel twice rejected", () => sq.cancelSalesQuote(businessId, adminId, sq3));
  step("SQ create with inactive customer rejected", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(8, { customerId: "00000000-0000-4000-8000-000000000000" }), "draft"));
  step("SQ create invalid schema rejected", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(8, { lines: [] }), "draft"));
  step("SQ standard user cannot issue", () => sq.saveSalesQuote(businessId, standardId, salesQuoteInput(8), "issue"));
  step("SQ revision of sent quote", () => sq.createSalesQuoteRevision(businessId, adminId, sq1));
  const sq1r1 = (sqlite.prepare("SELECT id FROM sales_quotes WHERE root_quote_id = ? AND revision_number = 1").get(sq1) as { id: string }).id;
  step("SQ second draft revision rejected", () => sq.createSalesQuoteRevision(businessId, adminId, sq1r1));
  step("SQ edit in force beside a draft revision", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(9), "draft", sq1));
  step("SQ delete cancelled", () => sq.deleteSalesQuote(businessId, adminId, sq3));
  step("SQ delete draft revision leaves parent", () => sq.deleteSalesQuote(businessId, adminId, sq1r1));
  step("SQ delete missing rejected", () => sq.deleteSalesQuote(businessId, adminId, "00000000-0000-4000-8000-000000000001"));
  const sq4 = step("SQ create draft to delete", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(10), "draft"))!;
  step("SQ delete draft", () => sq.deleteSalesQuote(businessId, adminId, sq4));
  step("SQ revision R1 then issue it", () => {
    const id = sq.createSalesQuoteRevision(businessId, adminId, sq1);
    sq.saveSalesQuote(businessId, adminId, salesQuoteInput(11), "issue", id);
    return id;
  });
  step("SQ edit replaced rejected", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(9), "draft", sq1));
  step("SQ list all", () => sq.listSalesQuotes(businessId, adminId));
  step("SQ list filtered latest", () => sq.listSalesQuotes(businessId, adminId, { customerId, from: D(1), to: D(3), onlyLatest: true }));
  step("SQ get", () => sq.getSalesQuote(businessId, adminId, sq1));
  step("SQ get missing", () => sq.getSalesQuote(businessId, adminId, "00000000-0000-4000-8000-000000000002"));
  step("SQ list revisions", () => sq.listSalesQuoteRevisions(businessId, adminId, sq1));

  // ---- Sales orders -------------------------------------------------------
  const sq5 = step("SQ create issued for conversion", () => sq.saveSalesQuote(businessId, adminId, salesQuoteInput(12), "issue"))!;
  const so1 = step("SO convert from quote (draft)", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(1, { reference: "Q", salesQuoteId: sq5 }), "draft"))!;
  step("SO from accepted quote rejected", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(2, { salesQuoteId: sq5 }), "draft"));
  step("SO edit draft keeps quote link", () => {
    const input: Record<string, unknown> = salesOrderInput(3);
    delete input.salesQuoteId;
    return so.saveSalesOrder(businessId, adminId, input as never, "draft", so1);
  });
  step("SO edit draft clears quote link", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(4, { salesQuoteId: "" }), "draft", so1));
  step("SO delete draft restores quote", () => {
    so.saveSalesOrder(businessId, adminId, salesOrderInput(4, { salesQuoteId: sq5 }), "draft", so1);
    return so.deleteSalesOrder(businessId, adminId, so1);
  });
  const sq5Number = (sqlite.prepare("SELECT quote_number FROM sales_quotes WHERE id = ?").get(sq5) as { quote_number: string }).quote_number;
  const so2 = step("SO resolves quote from reference", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(5, { reference: `Ref ${sq5Number} please` }), "draft"))!;
  step("SO issue draft", () => so.issueSalesOrder(businessId, adminId, so2));
  step("SO issue twice rejected", () => so.issueSalesOrder(businessId, adminId, so2));
  step("SO edit active stays active", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(6), "draft", so2));
  step("SO revision of active order", () => so.createSalesOrderRevision(businessId, adminId, so2));
  const so2r1 = (sqlite.prepare("SELECT id FROM sales_orders WHERE root_order_id = ? AND revision_number = 1").get(so2) as { id: string }).id;
  step("SO edit in force beside a draft revision", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(7), "draft", so2));
  step("SO delete draft revision", () => so.deleteSalesOrder(businessId, adminId, so2r1));
  step("SO close active", () => so.closeSalesOrder(businessId, adminId, so2));
  step("SO close twice rejected", () => so.closeSalesOrder(businessId, adminId, so2));
  step("SO reopen completed by hand", () => so.reopenSalesOrder(businessId, adminId, so2));
  step("SO reopen active rejected", () => so.reopenSalesOrder(businessId, adminId, so2));
  step("SO close again", () => so.closeSalesOrder(businessId, adminId, so2));
  step("SO cancel completed by hand", () => so.cancelSalesOrder(businessId, adminId, so2));
  step("SO edit cancelled rejected", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(8), "draft", so2));
  const so3 = step("SO create issued directly", () => so.saveSalesOrder(businessId, adminId, salesOrderInput(9), "issue"))!;
  step("SO cancel active", () => so.cancelSalesOrder(businessId, adminId, so3));
  step("SO cancel twice rejected", () => so.cancelSalesOrder(businessId, adminId, so3));
  step("SO delete cancelled", () => so.deleteSalesOrder(businessId, adminId, so3));
  step("SO standard user create draft", () => so.saveSalesOrder(businessId, standardId, salesOrderInput(10), "draft"));
  step("SO list", () => so.listSalesOrders(businessId, adminId));
  step("SO list filtered", () => so.listSalesOrders(businessId, adminId, { customerId: customer2Id, onlyLatest: true }));
  step("SO get", () => so.getSalesOrder(businessId, adminId, so2));
  step("SO list revisions", () => so.listSalesOrderRevisions(businessId, adminId, so2));
  step("SQ get with linked orders", () => sq.getSalesQuote(businessId, adminId, sq5));

  // ---- Purchase quotes ----------------------------------------------------
  const pq1 = step("PQ create draft", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(1), "draft"))!;
  step("PQ edit draft", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(2), "draft", pq1));
  step("PQ issue draft", () => pq.issuePurchaseQuote(businessId, adminId, pq1));
  step("PQ issue twice rejected", () => pq.issuePurchaseQuote(businessId, adminId, pq1));
  step("PQ edit sent stays sent", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(3), "draft", pq1));
  step("PQ revision", () => pq.createPurchaseQuoteRevision(businessId, adminId, pq1));
  const pq1r1 = (sqlite.prepare("SELECT id FROM purchase_quotes WHERE root_quote_id = ? AND revision_number = 1").get(pq1) as { id: string }).id;
  step("PQ second draft revision rejected", () => pq.createPurchaseQuoteRevision(businessId, adminId, pq1r1));
  step("PQ delete draft revision", () => pq.deletePurchaseQuote(businessId, adminId, pq1r1));
  step("PQ close sent", () => pq.closePurchaseQuote(businessId, adminId, pq1));
  step("PQ close twice rejected", () => pq.closePurchaseQuote(businessId, adminId, pq1));
  step("PQ cancel accepted rejected", () => pq.cancelPurchaseQuote(businessId, adminId, pq1));
  step("PQ edit accepted rejected", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(4), "draft", pq1));
  const pq2 = step("PQ create issued", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(5), "issue"))!;
  step("PQ cancel sent", () => pq.cancelPurchaseQuote(businessId, adminId, pq2));
  step("PQ cancel twice rejected", () => pq.cancelPurchaseQuote(businessId, adminId, pq2));
  step("PQ inactive supplier rejected", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(6, { supplierId: "00000000-0000-4000-8000-000000000003" }), "draft"));
  step("PQ standard user denied", () => pq.savePurchaseQuote(businessId, standardId, purchaseQuoteInput(6), "draft"));
  const pq3 = step("PQ create draft to delete", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(7), "draft"))!;
  step("PQ delete draft", () => pq.deletePurchaseQuote(businessId, adminId, pq3));
  step("PQ list", () => pq.listPurchaseQuotes(businessId, adminId));
  step("PQ list filtered", () => pq.listPurchaseQuotes(businessId, adminId, { supplierId, from: D(2), to: D(2), onlyLatest: true }));
  step("PQ get", () => pq.getPurchaseQuote(businessId, adminId, pq1));
  step("PQ list revisions", () => pq.listPurchaseQuoteRevisions(businessId, adminId, pq1));

  // ---- Purchase orders ----------------------------------------------------
  const pq4 = step("PQ create issued for conversion", () => pq.savePurchaseQuote(businessId, adminId, purchaseQuoteInput(8), "issue"))!;
  const po1 = step("PO convert from quote (draft)", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(1, { reference: "PQ", purchaseQuoteId: pq4 }), "draft"))!;
  step("PO from accepted quote rejected", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(2, { purchaseQuoteId: pq4 }), "draft"));
  step("PO edit draft keeps quote link", () => {
    const input: Record<string, unknown> = purchaseOrderInput(3);
    delete input.purchaseQuoteId;
    return po.savePurchaseOrder(businessId, adminId, input as never, "draft", po1);
  });
  step("PO delete draft restores quote", () => {
    po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(4, { purchaseQuoteId: pq4 }), "draft", po1);
    return po.deletePurchaseOrder(businessId, adminId, po1);
  });
  const pq4Number = (sqlite.prepare("SELECT quote_number FROM purchase_quotes WHERE id = ?").get(pq4) as { quote_number: string }).quote_number;
  const po2 = step("PO resolves quote from reference", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(5, { reference: pq4Number }), "draft"))!;
  step("PO submit for approval on edit", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(6), "submit_approval", po2));
  step("PO edit pending rejected", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(7), "draft", po2));
  step("PO revision of pending rejected", () => po.createPurchaseOrderRevision(businessId, adminId, po2));
  step("PO bypass approval edit of pending", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(8), "issue", po2, { bypassApprovalPolicy: true }));
  const po3 = step("PO create draft", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(9), "draft"))!;
  step("PO issue via submit_approval", () => po.issuePurchaseOrder(businessId, adminId, po3, "submit_approval"));
  step("PO revert pending to draft", () => po.revertPurchaseOrderToDraft(businessId, adminId, po3));
  step("PO revert draft rejected", () => po.revertPurchaseOrderToDraft(businessId, adminId, po3));
  step("PO issue draft", () => po.issuePurchaseOrder(businessId, adminId, po3));
  step("PO issue twice rejected", () => po.issuePurchaseOrder(businessId, adminId, po3));
  step("PO issue pending already issued is no-op", () => po.issuePendingPurchaseOrder(businessId, adminId, po3));
  const po4 = step("PO create submit_approval", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(10), "submit_approval"))!;
  step("PO issue pending", () => po.issuePendingPurchaseOrder(businessId, adminId, po4));
  step("PO close issued", () => po.closePurchaseOrder(businessId, adminId, po4));
  step("PO close twice rejected", () => po.closePurchaseOrder(businessId, adminId, po4));
  step("PO reopen closed by hand", () => po.reopenPurchaseOrder(businessId, adminId, po4));
  step("PO close again", () => po.closePurchaseOrder(businessId, adminId, po4));
  step("PO edit closed reopens", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(11), "draft", po4));
  step("PO issue pending after reopening", () => po.issuePendingPurchaseOrder(businessId, adminId, po4));
  const po5 = step("PO create issued", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(12), "issue"))!;
  step("PO edit issued stays issued", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(13), "draft", po5));
  step("PO revision of issued", () => po.createPurchaseOrderRevision(businessId, adminId, po5));
  const po5r1 = (sqlite.prepare("SELECT id FROM purchase_orders WHERE root_order_id = ? AND revision_number = 1").get(po5) as { id: string }).id;
  step("PO delete draft revision", () => po.deletePurchaseOrder(businessId, adminId, po5r1));
  step("PO cancel issued", () => po.cancelPurchaseOrder(businessId, adminId, po5));
  step("PO cancel twice rejected", () => po.cancelPurchaseOrder(businessId, adminId, po5));
  step("PO standard user denied", () => po.savePurchaseOrder(businessId, standardId, purchaseOrderInput(14), "draft"));
  step("PO list", () => po.listPurchaseOrders(businessId, adminId));
  step("PO list filtered", () => po.listPurchaseOrders(businessId, adminId, { supplierId, from: D(3), to: D(3) }));
  step("PO list revisions", () => po.listPurchaseOrderRevisions(businessId, adminId, po5));

  // ---- Goods receipts -----------------------------------------------------
  const po6 = step("PO create issued for receipt", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(15), "issue"))!;
  const po6Lines = sqlite.prepare("SELECT id, item_id FROM purchase_order_lines WHERE purchase_order_id = ? AND item_id IS NOT NULL ORDER BY position").all(po6) as { id: string; item_id: string }[];
  const grInput = (quantity: string, extra: Record<string, unknown> = {}) => ({
    supplierId, purchaseOrderId: po6, purchaseInvoiceId: "", date: D(5), locationId, reference: "GR-REF", projectId, notes: "Receipt notes",
    lines: [{ itemId: po6Lines[0].item_id, description: "Received B", quantity, unitCost: "30.00", projectId: "", purchaseOrderLineId: po6Lines[0].id, purchaseInvoiceLineId: "" }],
    ...extra,
  });
  step("GR source lines for PO", () => gr.getReceiptSourceLines(businessId, adminId, { orderId: po6 }));
  step("GR source lines for PI", () => gr.getReceiptSourceLines(businessId, adminId, { invoiceId: purchaseInvoiceId }));
  step("GR source lines none", () => gr.getReceiptSourceLines(businessId, adminId, {}));
  const gr1 = step("GR create draft against PO", () => gr.saveGoodsReceipt(businessId, adminId, grInput("5"), "draft"))!;
  step("GR edit draft", () => gr.saveGoodsReceipt(businessId, adminId, grInput("6"), "draft", gr1));
  // Since v76 an order can be edited after goods were received (the receipt lines stay with their items).
  step("PO edit after receipt", () => po.savePurchaseOrder(businessId, adminId, purchaseOrderInput(16), "draft", po6));
  step("GR void draft rejected", () => gr.voidGoodsReceipt(businessId, adminId, gr1));
  step("GR post draft", () => gr.saveGoodsReceipt(businessId, adminId, grInput("6"), "post", gr1));
  // No quantity limits (as in Manager): an over-receipt saves; the draft is removed again so later steps are unchanged.
  step("GR over-receipt allowed", () => {
    const id = gr.saveGoodsReceipt(businessId, adminId, grInput("100"), "draft");
    gr.deleteGoodsReceipt(businessId, adminId, id);
    return id;
  });
  step("GR edit posted reposts", () => gr.saveGoodsReceipt(businessId, adminId, grInput("4", { date: D(6) }), "draft", gr1));
  step("GR delete posted rejected", () => gr.deleteGoodsReceipt(businessId, adminId, gr1));
  step("PO get with receipts", () => po.getPurchaseOrder(businessId, adminId, po6));
  const gr2 = step("GR post against purchase invoice", () => gr.saveGoodsReceipt(businessId, adminId, {
    supplierId, purchaseOrderId: "", purchaseInvoiceId, date: D(7), locationId, reference: "", projectId: "", notes: "",
    lines: [{ itemId: itemB, description: "Invoiced B", quantity: "2", unitCost: "0.01", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId }],
  }, "post"))!;
  step("GR manual receipt of A", () => gr.saveGoodsReceipt(businessId, adminId, {
    supplierId, purchaseOrderId: "", purchaseInvoiceId: "", date: D(7), locationId, reference: "Manual", projectId: "", notes: "",
    lines: [
      { itemId: itemA, description: "Widget A lot 1", quantity: "3", unitCost: "21.10", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" },
      { itemId: itemA, description: "Widget A lot 2", quantity: "2.5", unitCost: "19.95", projectId, purchaseOrderLineId: "", purchaseInvoiceLineId: "" },
    ],
  }, "post"));
  step("GR inactive item rejected", () => gr.saveGoodsReceipt(businessId, adminId, grInput("1", { lines: [{ itemId: "00000000-0000-4000-8000-000000000004", description: "x", quantity: "1", unitCost: "1.00" }] }), "draft"));
  step("GR inactive location rejected", () => gr.saveGoodsReceipt(businessId, adminId, grInput("1", { locationId: "missing-location" }), "draft"));
  step("GR standard user denied", () => gr.saveGoodsReceipt(businessId, standardId, grInput("1"), "draft"));
  const gr3 = step("GR create draft to delete", () => gr.saveGoodsReceipt(businessId, adminId, grInput("1", { purchaseOrderId: "", lines: [{ itemId: itemB, description: "Loose", quantity: "1", unitCost: "1.00" }] }), "draft"))!;
  step("GR delete draft", () => gr.deleteGoodsReceipt(businessId, adminId, gr3));
  step("GR delete missing rejected", () => gr.deleteGoodsReceipt(businessId, adminId, gr3));

  // ---- Delivery notes -----------------------------------------------------
  const dnInput = (quantity: string, extra: Record<string, unknown> = {}) => ({
    customerId, salesInvoiceId, date: D(8), locationId, reference: "DN-REF", projectId: "", notes: "Delivery notes",
    lines: [{ itemId: itemA, description: "Deliver A", quantity, projectId: "", salesInvoiceLineId }],
    ...extra,
  });
  step("DN source lines", () => dn.getDeliverySourceLines(businessId, adminId, salesInvoiceId));
  const dn1 = step("DN create draft against invoice", () => dn.saveDeliveryNote(businessId, adminId, dnInput("1"), "draft"))!;
  step("DN edit draft", () => dn.saveDeliveryNote(businessId, adminId, dnInput("2"), "draft", dn1));
  step("DN void draft rejected", () => dn.voidDeliveryNote(businessId, adminId, dn1));
  step("DN post", () => dn.saveDeliveryNote(businessId, adminId, dnInput("2"), "post", dn1));
  step("DN over invoiced quantity allowed", () => {
    const id = dn.saveDeliveryNote(businessId, adminId, dnInput("3"), "draft");
    dn.deleteDeliveryNote(businessId, adminId, id);
    return id;
  });
  step("DN wrong customer for invoice rejected", () => dn.saveDeliveryNote(businessId, adminId, dnInput("1", { customerId: customer2Id }), "draft"));
  step("DN line link without invoice rejected", () => dn.saveDeliveryNote(businessId, adminId, dnInput("1", { salesInvoiceId: "" }), "draft"));
  step("DN edit posted reposts", () => dn.saveDeliveryNote(businessId, adminId, dnInput("1.5", { date: D(9) }), "draft", dn1));
  step("DN get", () => dn.getDeliveryNote(businessId, adminId, dn1));
  step("DN to input", () => dn.deliveryNoteToInput(dn.getDeliveryNote(businessId, adminId, dn1)!));
  const dn2 = step("DN manual post with project", () => dn.saveDeliveryNote(businessId, adminId, {
    customerId: customer2Id, salesInvoiceId: "", date: D(10), locationId, reference: "", projectId, notes: "",
    lines: [{ itemId: itemA, description: "Deliver more A", quantity: "1.25", projectId: "", salesInvoiceLineId: "" }, { itemId: itemB, description: "Deliver B", quantity: "1", projectId: "", salesInvoiceLineId: "" }],
  }, "post"))!;
  step("DN insufficient stock rejected", () => dn.saveDeliveryNote(businessId, adminId, {
    customerId: customer2Id, salesInvoiceId: "", date: D(11), locationId, reference: "", projectId: "", notes: "",
    lines: [{ itemId: itemA, description: "Too many", quantity: "999", projectId: "", salesInvoiceLineId: "" }],
  }, "post"));
  step("DN void earlier delivery blocked by chronology", () => dn.voidDeliveryNote(businessId, adminId, dn1));
  step("GR void consumed stock rejected", () => gr.voidGoodsReceipt(businessId, adminId, gr2));
  step("DN void latest", () => dn.voidDeliveryNote(businessId, adminId, dn2));
  step("DN void twice rejected", () => dn.voidDeliveryNote(businessId, adminId, dn2));
  step("DN edit void rejected", () => dn.saveDeliveryNote(businessId, adminId, dnInput("1"), "draft", dn2));
  step("DN delete posted rejected", () => dn.deleteDeliveryNote(businessId, adminId, dn1));
  step("DN standard user denied", () => dn.saveDeliveryNote(businessId, standardId, dnInput("1"), "draft"));
  const dn3 = step("DN create draft to delete", () => dn.saveDeliveryNote(businessId, adminId, dnInput("0.5"), "draft"))!;
  step("DN delete draft", () => dn.deleteDeliveryNote(businessId, adminId, dn3));
  step("DN delete missing rejected", () => dn.deleteDeliveryNote(businessId, adminId, dn3));
  step("DN void latest posted", () => dn.voidDeliveryNote(businessId, adminId, dn1));
  step("DN list", () => listDocuments("delivery-note", businessId, adminId).rows);
  step("DN list filtered", () => listDocuments("delivery-note", businessId, adminId, { from: D(9), to: D(9) }).rows);
  step("GR void latest", () => {
    const latest = sqlite.prepare("SELECT id FROM goods_receipts WHERE reference = 'Manual'").get() as { id: string };
    return gr.voidGoodsReceipt(businessId, adminId, latest.id);
  });
  step("GR void twice rejected", () => {
    const latest = sqlite.prepare("SELECT id FROM goods_receipts WHERE reference = 'Manual'").get() as { id: string };
    return gr.voidGoodsReceipt(businessId, adminId, latest.id);
  });
  step("GR edit void rejected", () => {
    const latest = sqlite.prepare("SELECT id FROM goods_receipts WHERE reference = 'Manual'").get() as { id: string };
    return gr.saveGoodsReceipt(businessId, adminId, grInput("1"), "draft", latest.id);
  });
  const gr4 = step("GR post item C", () => gr.saveGoodsReceipt(businessId, adminId, {
    supplierId, purchaseOrderId: "", purchaseInvoiceId: "", date: D(12), locationId, reference: "C", projectId, notes: "",
    lines: [{ itemId: itemC, description: "Widget C", quantity: "7.125", unitCost: "3.33", projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" }],
  }, "post"))!;
  step("GR void item C", () => gr.voidGoodsReceipt(businessId, adminId, gr4));
  step("GR get void", () => gr.getGoodsReceipt(businessId, adminId, gr4));
  step("GR get", () => gr.getGoodsReceipt(businessId, adminId, gr1));
  step("GR to input", () => gr.goodsReceiptToInput(gr.getGoodsReceipt(businessId, adminId, gr1)!));
  step("GR list", () => listDocuments("goods-receipt", businessId, adminId).rows);
  step("GR list filtered", () => listDocuments("goods-receipt", businessId, adminId, { from: D(6), to: D(6) }).rows);

  runSettlementScenario();
  runStatementScenario();
}

// ---- Receipts and supplier payments ----------------------------------------
const usd = (date: string, value = "3.672500") => ({ currencyCode: "USD", exchangeRateToBase: value, exchangeRateDate: date, exchangeRateSource: "CBUAE" as const });
function settlementInvoice(party: string, date: string, due: string, amount: string, extra: Record<string, unknown> = {}) {
  return createInvoice(businessId, adminId, {
    ...rate(date), customerId: party, invoiceDate: date, taxDate: date, dueDate: due, supplyEmirate: "dubai", ...extra,
    lines: [{ description: `Service ${amount}`, quantity: "1", unitPrice: amount, salesAccountId: settings.sales, taxCodeId: salesVat }],
  }, "post");
}
function settlementBill(party: string, date: string, due: string, amount: string, number: string, extra: Record<string, unknown> = {}) {
  return savePurchaseInvoice(businessId, adminId, {
    ...rate(date), supplierId: party, supplierInvoiceNumber: number, invoiceDate: date, taxDate: date, dueDate: due, ...extra,
    lines: [{ description: `Supplies ${amount}`, quantity: "1", unitPrice: amount, expenseAccountId: settings.expense, taxCodeId: purchaseVat }],
  }, "post");
}

/**
 * The per-party payment lists name the settled invoices with GROUP_CONCAT and
 * pick one `invoice_id` without an ORDER BY, so with several allocations the
 * order follows the random allocation ids. Sort the names; mark the id.
 */
function stableAllocationList<Row extends { invoice_id: string | null }>(rows: Row[], numberKey: keyof Row & string) {
  return rows.map((row) => {
    const numbers = String(row[numberKey]).split(", ");
    return { ...row, [numberKey]: [...numbers].sort().join(", "), invoice_id: numbers.length > 1 ? "<one of them>" : row.invoice_id };
  });
}

function runSettlementScenario() {
  // System-database rows only; not part of the transcript.
  getSystemDb().insert(users).values({
    id: clerkId, name: "Characterization Purchases Clerk", email: "clerk@characterization.local", emailVerified: true, createdAt: new Date(), updatedAt: new Date(),
  }).run();
  getSystemDb().insert(memberships).values({
    id: randomUUID(), businessId, userId: clerkId, role: "standard", modulesJson: JSON.stringify(["purchases"]), createdAt: new Date().toISOString(),
  }).run();
  step("RC/SP USD rates", () => {
    saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: D(14), rateToBase: "3.672500", source: "CBUAE", sourceReference: "characterization" });
    saveExchangeRate(businessId, adminId, { currencyCode: "USD", rateDate: D(17), rateToBase: "3.700000", source: "CBUAE", sourceReference: "characterization" });
  });
  step("RC/SP approval rules", () => saveApprovalRules(businessId, adminId, [
    { entityType: "receipt", isEnabled: true, thresholdMinor: 100_000, requireCheckerSeparation: true },
    { entityType: "supplier_payment", isEnabled: true, thresholdMinor: 100_000, requireCheckerSeparation: true },
  ]));

  // ---- Receipts -----------------------------------------------------------
  const si1 = step("RC invoice 1", () => settlementInvoice(customerId, D(13), D(14), "1000.00"))!;
  const si2 = step("RC invoice 2", () => settlementInvoice(customerId, D(14), D(28), "400.00", { reference: "CHAR-SI-2" }))!;
  const si3 = step("RC invoice USD", () => settlementInvoice(customerId, D(14), D(20), "200.00", usd(D(14))))!;
  const rc1 = step("RC create allocated (admin)", () => rc.createReceipt(businessId, adminId, {
    ...rate(D(15)), customerId, date: D(15), bankAccountId: bankId, amount: "600.00", reference: "RC-1", description: "Part payment",
    allocations: [{ invoiceId: si1, amount: "600.00" }],
  }))!;
  step("RC create via invoiceId only", () => rc.createReceipt(businessId, adminId, {
    ...rate(D(15)), customerId, invoiceId: si2, date: D(15), bankAccountId: bankId, amount: "100.00",
  }));
  const rc3 = step("RC create overpayment keeps credit", () => rc.createReceipt(businessId, adminId, {
    ...rate(D(16)), customerId, date: D(16), bankAccountId: bankId, amount: "700.00", reference: "RC-OVER",
    allocations: [{ invoiceId: si1, amount: "450.00" }],
  }))!;
  const rc4 = step("RC create advance (no allocation)", () => rc.createReceipt(businessId, adminId, {
    ...rate(D(16)), customerId, date: D(16), bankAccountId: bankId, amount: "250.00", reference: "RC-ADV",
  }))!;
  step("RC create USD at another rate", () => rc.createReceipt(businessId, adminId, {
    ...usd(D(17), "3.700000"), customerId, date: D(17), bankAccountId: bankId, amount: "100.00", allocations: [{ invoiceId: si3, amount: "100.00" }],
  }));
  step("RC over-allocation rejected", () => rc.createReceipt(businessId, adminId, {
    ...rate(D(17)), customerId, date: D(17), bankAccountId: bankId, amount: "5000.00", allocations: [{ invoiceId: si2, amount: "5000.00" }],
  }));
  step("RC currency mismatch rejected", () => rc.createReceipt(businessId, adminId, {
    ...rate(D(17)), customerId, date: D(17), bankAccountId: bankId, amount: "10.00", allocations: [{ invoiceId: si3, amount: "10.00" }],
  }));
  step("RC wrong customer invoice rejected", () => rc.createReceipt(businessId, adminId, {
    ...rate(D(17)), customerId: customer2Id, date: D(17), bankAccountId: bankId, amount: "10.00", allocations: [{ invoiceId: si2, amount: "10.00" }],
  }));
  step("RC invalid schema rejected", () => rc.createReceipt(businessId, adminId, { customerId: "nope", date: D(17), bankAccountId: bankId, amount: "1.00" } as never));
  const rc5 = step("RC standard user over threshold goes to approval", () => rc.createReceipt(businessId, standardId, {
    ...rate(D(18)), customerId, date: D(18), bankAccountId: bankId, amount: "1500.00", reference: "RC-PENDING",
  }))!;
  step("RC standard user under threshold posts", () => rc.createReceipt(businessId, standardId, {
    ...rate(D(18)), customerId, date: D(18), bankAccountId: bankId, amount: "20.00", allocations: [{ invoiceId: si2, amount: "20.00" }],
  }));
  step("RC clerk denied", () => rc.createReceipt(businessId, clerkId, { ...rate(D(18)), customerId, date: D(18), bankAccountId: bankId, amount: "1.00" }));
  step("RC post pending", () => rc.postPendingReceipt(businessId, adminId, rc5.id));
  step("RC post pending twice rejected", () => rc.postPendingReceipt(businessId, adminId, rc5.id));
  const rc6 = step("RC standard user pending 2", () => rc.createReceipt(businessId, standardId, {
    ...rate(D(19)), customerId, date: D(19), bankAccountId: bankId, amount: "1200.00", allocations: [{ invoiceId: si2, amount: "200.00" }],
  }))!;
  step("RC revert pending to draft", () => rc.revertReceiptToDraft(businessId, adminId, rc6.id));
  step("RC revert draft rejected", () => rc.revertReceiptToDraft(businessId, adminId, rc6.id));
  step("RC submit draft for approval", () => rc.submitOrPostDraftReceipt(businessId, adminId, rc6.id, "submit_approval"));
  step("RC revert again", () => rc.revertReceiptToDraft(businessId, adminId, rc6.id));
  step("RC standard user posts draft over threshold goes to approval", () => rc.submitOrPostDraftReceipt(businessId, standardId, rc6.id));
  step("RC revert third time", () => rc.revertReceiptToDraft(businessId, adminId, rc6.id));
  step("RC post draft (admin)", () => rc.submitOrPostDraftReceipt(businessId, adminId, rc6.id));
  step("RC post posted rejected", () => rc.submitOrPostDraftReceipt(businessId, adminId, rc6.id));
  const rc7 = step("RC standard user pending 3", () => rc.createReceipt(businessId, standardId, {
    ...rate(D(19)), customerId, date: D(19), bankAccountId: bankId, amount: "1100.00",
  }))!;
  step("RC delete pending rejected", () => rc.deleteDraftReceipt(businessId, adminId, rc7.id));
  step("RC revert 3 to draft", () => rc.revertReceiptToDraft(businessId, adminId, rc7.id));
  step("RC delete draft", () => rc.deleteDraftReceipt(businessId, adminId, rc7.id));
  step("RC delete posted rejected", () => rc.deleteDraftReceipt(businessId, adminId, rc1.id));
  step("RC apply credit", () => rc.applyReceiptCredit(businessId, adminId, { receiptId: rc3.id, invoiceId: si2, amount: "80.00" }));
  step("RC apply credit over balance rejected", () => rc.applyReceiptCredit(businessId, adminId, { receiptId: rc4.id, invoiceId: si2, amount: "240.00" }));
  step("RC apply credit invalid schema rejected", () => rc.applyReceiptCredit(businessId, adminId, { receiptId: "x", invoiceId: si2, amount: "1.00" }));
  step("RC apply credit clerk denied", () => rc.applyReceiptCredit(businessId, clerkId, { receiptId: rc4.id, invoiceId: si2, amount: "1.00" }));
  step("RC refund part of advance", () => createCustomerRefund(businessId, adminId, { sourceKind: "payment", sourceId: rc4.id, date: D(20), bankAccountId: bankId, amount: "50.00", reference: "RF-1" }));
  step("RC void refunded rejected", () => rc.voidReceipt(businessId, adminId, rc4.id));
  step("RC void", () => rc.voidReceipt(businessId, adminId, rc1.id));
  step("RC void twice rejected", () => rc.voidReceipt(businessId, adminId, rc1.id));
  step("RC void missing", () => rc.voidReceipt(businessId, adminId, "00000000-0000-4000-8000-000000000010"));
  step("RC list filtered", () => listDocuments("receipts", businessId, adminId, { q: "characterization", from: D(1), to: D(31), sort: "amount_minor", dir: "desc" }).rows);
  step("RC list status", () => listDocuments("receipts", businessId, adminId, { status: "void", q: "characterization" }).rows);
  step("RC list paginated", () => listDocuments("receipts", businessId, adminId, { q: "characterization", page: 2, pageSize: 3, sort: "receipt_number", dir: "asc" }));
  step("RC get", () => rc.getReceipt(businessId, adminId, rc3.id));
  step("RC get void", () => rc.getReceipt(businessId, adminId, rc1.id));
  step("RC get missing", () => rc.getReceipt(businessId, adminId, "00000000-0000-4000-8000-000000000011"));
  step("RC unallocated credit", () => rc.getCustomerUnallocatedCredit(businessId, adminId, customerId));
  step("RC list for customer", () => stableAllocationList(rc.listReceiptsForCustomer(businessId, adminId, customerId), "invoice_number"));

  // ---- Supplier payments --------------------------------------------------
  const pi1 = step("SP bill 1", () => settlementBill(supplierId, D(13), D(14), "1000.00", "CHAR-B1"))!;
  const pi2 = step("SP bill 2", () => settlementBill(supplierId, D(14), D(28), "400.00", "CHAR-B2", { reference: "CHAR-PI-2" }))!;
  const pi3 = step("SP bill USD", () => settlementBill(supplierId, D(14), D(20), "200.00", "CHAR-B3", usd(D(14))))!;
  const sp1 = step("SP create allocated (admin)", () => sp.createSupplierPayment(businessId, adminId, {
    ...rate(D(15)), supplierId, date: D(15), bankAccountId: bankId, amount: "600.00", reference: "SP-1", description: "Part payment",
    allocations: [{ invoiceId: pi1, amount: "600.00" }],
  }))!;
  step("SP create via purchaseInvoiceId only", () => sp.createSupplierPayment(businessId, adminId, {
    ...rate(D(15)), supplierId, purchaseInvoiceId: pi2, date: D(15), bankAccountId: bankId, amount: "100.00",
  }));
  step("SP create via invoiceId only", () => sp.createSupplierPayment(businessId, adminId, {
    ...rate(D(15)), supplierId, invoiceId: pi2, date: D(15), bankAccountId: bankId, amount: "10.00",
  }));
  const sp3 = step("SP create overpayment keeps credit", () => sp.createSupplierPayment(businessId, adminId, {
    ...rate(D(16)), supplierId, date: D(16), bankAccountId: bankId, amount: "700.00", reference: "SP-OVER",
    allocations: [{ invoiceId: pi1, amount: "350.00" }],
  }))!;
  const sp4 = step("SP create advance (no allocation)", () => sp.createSupplierPayment(businessId, adminId, {
    ...rate(D(16)), supplierId, date: D(16), bankAccountId: bankId, amount: "250.00", reference: "SP-ADV",
  }))!;
  step("SP create USD at another rate", () => sp.createSupplierPayment(businessId, adminId, {
    ...usd(D(17), "3.700000"), supplierId, date: D(17), bankAccountId: bankId, amount: "100.00", allocations: [{ invoiceId: pi3, amount: "100.00" }],
  }));
  step("SP over-allocation rejected", () => sp.createSupplierPayment(businessId, adminId, {
    ...rate(D(17)), supplierId, date: D(17), bankAccountId: bankId, amount: "5000.00", allocations: [{ invoiceId: pi2, amount: "5000.00" }],
  }));
  step("SP currency mismatch rejected", () => sp.createSupplierPayment(businessId, adminId, {
    ...rate(D(17)), supplierId, date: D(17), bankAccountId: bankId, amount: "10.00", allocations: [{ invoiceId: pi3, amount: "10.00" }],
  }));
  step("SP invalid schema rejected", () => sp.createSupplierPayment(businessId, adminId, { supplierId: "nope", date: D(17), bankAccountId: bankId, amount: "1.00" } as never));
  step("SP standard user denied", () => sp.createSupplierPayment(businessId, standardId, { ...rate(D(18)), supplierId, date: D(18), bankAccountId: bankId, amount: "1.00" }));
  const sp5 = step("SP clerk over threshold goes to approval", () => sp.createSupplierPayment(businessId, clerkId, {
    ...rate(D(18)), supplierId, date: D(18), bankAccountId: bankId, amount: "1500.00", reference: "SP-PENDING",
  }))!;
  step("SP clerk under threshold posts", () => sp.createSupplierPayment(businessId, clerkId, {
    ...rate(D(18)), supplierId, date: D(18), bankAccountId: bankId, amount: "20.00", allocations: [{ invoiceId: pi2, amount: "20.00" }],
  }));
  step("SP post pending", () => sp.postPendingSupplierPayment(businessId, adminId, sp5.id));
  step("SP post pending twice rejected", () => sp.postPendingSupplierPayment(businessId, adminId, sp5.id));
  const sp6 = step("SP clerk pending 2", () => sp.createSupplierPayment(businessId, clerkId, {
    ...rate(D(19)), supplierId, date: D(19), bankAccountId: bankId, amount: "1200.00", allocations: [{ invoiceId: pi2, amount: "200.00" }],
  }))!;
  step("SP revert pending to draft", () => sp.revertSupplierPaymentToDraft(businessId, adminId, sp6.id));
  step("SP revert draft rejected", () => sp.revertSupplierPaymentToDraft(businessId, adminId, sp6.id));
  step("SP submit draft for approval", () => sp.submitOrPostDraftSupplierPayment(businessId, adminId, sp6.id, "submit_approval"));
  step("SP revert again", () => sp.revertSupplierPaymentToDraft(businessId, adminId, sp6.id));
  step("SP clerk posts draft over threshold goes to approval", () => sp.submitOrPostDraftSupplierPayment(businessId, clerkId, sp6.id));
  step("SP revert third time", () => sp.revertSupplierPaymentToDraft(businessId, adminId, sp6.id));
  step("SP post draft (admin)", () => sp.submitOrPostDraftSupplierPayment(businessId, adminId, sp6.id));
  step("SP post posted rejected", () => sp.submitOrPostDraftSupplierPayment(businessId, adminId, sp6.id));
  const sp7 = step("SP clerk pending 3", () => sp.createSupplierPayment(businessId, clerkId, {
    ...rate(D(19)), supplierId, date: D(19), bankAccountId: bankId, amount: "1100.00",
  }))!;
  step("SP delete pending rejected", () => sp.deleteDraftSupplierPayment(businessId, adminId, sp7.id));
  step("SP revert 3 to draft", () => sp.revertSupplierPaymentToDraft(businessId, adminId, sp7.id));
  step("SP delete draft", () => sp.deleteDraftSupplierPayment(businessId, adminId, sp7.id));
  step("SP delete posted rejected", () => sp.deleteDraftSupplierPayment(businessId, adminId, sp1.id));
  step("SP apply credit", () => sp.applySupplierPaymentCredit(businessId, adminId, { paymentId: sp3.id, invoiceId: pi2, amount: "60.00" }));
  step("SP apply credit over balance rejected", () => sp.applySupplierPaymentCredit(businessId, adminId, { paymentId: sp4.id, invoiceId: pi2, amount: "240.00" }));
  step("SP apply credit standard denied", () => sp.applySupplierPaymentCredit(businessId, standardId, { paymentId: sp4.id, invoiceId: pi2, amount: "1.00" }));
  step("SP refund part of advance", () => createSupplierRefund(businessId, adminId, { sourceKind: "payment", sourceId: sp4.id, date: D(20), bankAccountId: bankId, amount: "50.00", reference: "SRF-1" }));
  step("SP void refunded rejected", () => sp.voidSupplierPayment(businessId, adminId, sp4.id));
  step("SP void", () => sp.voidSupplierPayment(businessId, adminId, sp1.id));
  step("SP void twice rejected", () => sp.voidSupplierPayment(businessId, adminId, sp1.id));
  step("SP void missing", () => sp.voidSupplierPayment(businessId, adminId, "00000000-0000-4000-8000-000000000012"));
  step("SP list filtered", () => listDocuments("payments", businessId, adminId, { q: "characterization", from: D(1), to: D(31), sort: "amount_minor", dir: "desc" }).rows);
  step("SP list status", () => listDocuments("payments", businessId, adminId, { status: "void", q: "characterization" }).rows);
  step("SP list paginated", () => listDocuments("payments", businessId, adminId, { q: "characterization", page: 2, pageSize: 3, sort: "payment_number", dir: "asc" }));
  step("SP get", () => sp.getSupplierPayment(businessId, adminId, sp3.id));
  step("SP get void", () => sp.getSupplierPayment(businessId, adminId, sp1.id));
  step("SP get missing", () => sp.getSupplierPayment(businessId, adminId, "00000000-0000-4000-8000-000000000013"));
  step("SP unallocated credit", () => sp.getSupplierUnallocatedCredit(businessId, adminId, supplierId));
  step("SP list for supplier", () => stableAllocationList(sp.listSupplierPayments(businessId, adminId, supplierId), "internal_number"));
}

// ---- Customer and supplier statements (read-only) -------------------------
function runStatementScenario() {
  const si4 = step("ST invoice for credit note", () => settlementInvoice(customerId, D(21), D(22), "300.00"))!;
  step("ST credit note", () => saveCreditNote(businessId, adminId, {
    ...rate(D(22)), customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: si4, date: D(22), reason: "Return",
    lines: [{ description: "Return", quantity: "1", unitPrice: "100.00", salesAccountId: settings.sales, taxCodeId: salesVat }],
  } as never, "post"));
  const pi4 = step("ST bill for debit note", () => settlementBill(supplierId, D(21), D(22), "300.00", "CHAR-B4"))!;
  step("ST debit note", () => saveDebitNote(businessId, adminId, {
    ...rate(D(22)), supplierId, purchaseInvoiceId: pi4, date: D(22), taxDate: D(22),
    lines: [{ description: "Return", quantity: "1", unitPrice: "100.00", expenseAccountId: settings.expense, taxCodeId: purchaseVat }],
  } as never, "post"));

  // Customer 2 / supplier 2: documents due in every aging bucket as of 2035-06-30,
  // part-paid, plus an unallocated advance that the aging deducts from the newest bucket.
  const agingDue = ["2035-03-25", "2035-04-15", "2035-05-15", "2035-06-10", "2035-07-15"];
  const c2Invoices = agingDue.map((due, index) => step(`ST customer 2 invoice due ${due}`, () => settlementInvoice(customer2Id, D(20), due, `${(index + 1) * 100}.00`))!);
  step("ST customer 2 part payment", () => rc.createReceipt(businessId, adminId, { ...rate(D(23)), customerId: customer2Id, date: D(23), bankAccountId: bankId, amount: "50.00", allocations: [{ invoiceId: c2Invoices[1], amount: "50.00" }] }));
  step("ST customer 2 advance", () => rc.createReceipt(businessId, adminId, { ...rate(D(23)), customerId: customer2Id, date: D(23), bankAccountId: bankId, amount: "700.00" }));
  const supplier2Id = step("ST supplier 2", () => createSupplier(businessId, adminId, { name: "Characterization Aging Supplier", isActive: true }))!;
  const s2Bills = agingDue.map((due, index) => step(`ST supplier 2 bill due ${due}`, () => settlementBill(supplier2Id, D(20), due, `${(index + 1) * 100}.00`, `CHAR-AGE-${index}`))!);
  step("ST supplier 2 part payment", () => sp.createSupplierPayment(businessId, adminId, { ...rate(D(23)), supplierId: supplier2Id, date: D(23), bankAccountId: bankId, amount: "50.00", allocations: [{ invoiceId: s2Bills[1], amount: "50.00" }] }));
  step("ST supplier 2 advance", () => sp.createSupplierPayment(businessId, adminId, { ...rate(D(23)), supplierId: supplier2Id, date: D(23), bankAccountId: bankId, amount: "700.00" }));

  step("ST customer all", () => cst.getCustomerStatement(businessId, adminId, customerId));
  step("ST customer currency string", () => cst.getCustomerStatement(businessId, adminId, customerId, "usd"));
  step("ST customer to date", () => cst.getCustomerStatement(businessId, adminId, customerId, { toDate: D(16) }));
  step("ST customer from/to", () => cst.getCustomerStatement(businessId, adminId, customerId, { fromDate: D(16), toDate: D(20) }));
  step("ST customer from with currency", () => cst.getCustomerStatement(businessId, adminId, customerId, { fromDate: D(18), currencyCode: "aed" }));
  step("ST customer from with absent currency", () => cst.getCustomerStatement(businessId, adminId, customerId, { fromDate: D(18), currencyCode: "EUR" }));
  const customer3Id = step("ST customer without documents", () => createCustomer(businessId, adminId, { name: "Characterization Empty Customer", isActive: true, defaultCurrencyCode: "USD" } as never))!;
  step("ST customer without documents from date", () => cst.getCustomerStatement(businessId, adminId, customer3Id, { fromDate: D(18) }));
  step("ST customer without documents aging", () => cst.getCustomerAging(businessId, adminId, customer3Id, D(18)));
  step("ST customer 2 statement", () => cst.getCustomerStatement(businessId, adminId, customer2Id, { fromDate: D(21) }));
  step("ST customer 2 aging", () => cst.getCustomerAging(businessId, adminId, customer2Id, "2035-06-30"));
  step("ST customer 2 aging before advance", () => cst.getCustomerAging(businessId, adminId, customer2Id, "2035-03-22"));
  step("ST customer 2 aging later", () => cst.getCustomerAging(businessId, adminId, customer2Id, "2035-09-30"));
  step("ST customer aging", () => cst.getCustomerAging(businessId, adminId, customerId, "2035-06-30"));
  step("ST customer aging mid", () => cst.getCustomerAging(businessId, adminId, customerId, "2035-04-20", "aed"));
  step("ST customer aging USD", () => cst.getCustomerAging(businessId, adminId, customerId, "2035-05-10", "USD"));
  step("ST customer aging before documents", () => cst.getCustomerAging(businessId, adminId, customerId, D(1)));
  step("ST customer aging other customer", () => cst.getCustomerAging(businessId, adminId, customer2Id, D(1)));
  step("ST customer summary", () => cst.getCustomerAccountingSummary(businessId, adminId, customerId));

  step("ST supplier all", () => sst.getSupplierStatement(businessId, adminId, supplierId));
  step("ST supplier currency string", () => sst.getSupplierStatement(businessId, adminId, supplierId, "usd"));
  step("ST supplier to date", () => sst.getSupplierStatement(businessId, adminId, supplierId, { toDate: D(16) }));
  step("ST supplier from/to", () => sst.getSupplierStatement(businessId, adminId, supplierId, { fromDate: D(16), toDate: D(20) }));
  step("ST supplier from with currency", () => sst.getSupplierStatement(businessId, adminId, supplierId, { fromDate: D(18), currencyCode: "aed" }));
  step("ST supplier from with absent currency", () => sst.getSupplierStatement(businessId, adminId, supplierId, { fromDate: D(18), currencyCode: "EUR" }));
  const supplier3Id = step("ST supplier without documents", () => createSupplier(businessId, adminId, { name: "Characterization Empty Supplier", isActive: true }))!;
  step("ST supplier without documents from date", () => sst.getSupplierStatement(businessId, adminId, supplier3Id, { fromDate: D(18) }));
  step("ST supplier 2 statement", () => sst.getSupplierStatement(businessId, adminId, supplier2Id, { fromDate: D(21) }));
  step("ST supplier 2 aging", () => sst.getSupplierAging(businessId, adminId, supplier2Id, "2035-06-30"));
  step("ST supplier 2 aging before advance", () => sst.getSupplierAging(businessId, adminId, supplier2Id, "2035-03-22"));
  step("ST supplier 2 aging later", () => sst.getSupplierAging(businessId, adminId, supplier2Id, "2035-09-30"));
  step("ST supplier aging", () => sst.getSupplierAging(businessId, adminId, supplierId, "2035-06-30"));
  step("ST supplier aging mid", () => sst.getSupplierAging(businessId, adminId, supplierId, "2035-04-20", "aed"));
  step("ST supplier aging USD", () => sst.getSupplierAging(businessId, adminId, supplierId, "2035-05-10", "USD"));
  step("ST supplier aging before documents", () => sst.getSupplierAging(businessId, adminId, supplierId, D(1)));
  step("ST supplier aging other supplier", () => sst.getSupplierAging(businessId, adminId, supplier3Id, D(1)));
  step("ST supplier summary", () => sst.getSupplierAccountingSummary(businessId, adminId, supplierId));
}

test("non-invoice trade documents keep their exact behaviour (characterization)", () => {
  runScenario();
  const actual = transcript.join("\n") + "\n";
  if (process.env.UPDATE_SNAPSHOTS === "1" || !existsSync(SNAPSHOT)) {
    writeFileSync(SNAPSHOT, actual);
    if (process.env.UPDATE_SNAPSHOTS !== "1") assert.fail(`Snapshot was missing and has been written to ${SNAPSHOT}; rerun the test.`);
    return;
  }
  const expected = readFileSync(SNAPSHOT, "utf8");
  if (actual !== expected) {
    const a = actual.split("\n"), e = expected.split("\n");
    let index = 0;
    while (index < Math.max(a.length, e.length) && a[index] === e[index]) index++;
    const heading = [...e.slice(0, index + 1)].reverse().find((line) => line.startsWith("## "));
    const out = SNAPSHOT.replace(/\.snapshot\.txt$/, ".actual.txt");
    writeFileSync(out, actual);
    assert.fail(`Transcript differs at line ${index + 1} (step ${heading ?? "?"}).\nexpected: ${e[index]}\nactual:   ${a[index]}\nFull actual transcript: ${out}`);
  }
});
