import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { asOldDraft } from "../support/draft-money";

// v104 (business) and v19 (system): the approval process was taken out. What
// waited for one is a draft again, its tables go, and nothing that was posted
// or logged changes. Addresses in old emails lead somewhere.

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-remove-approvals-")),
  BETTER_AUTH_SECRET: "remove-approvals-secret-0123456789-0123456789",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemSqlite, migrateSystemDatabase } = await import("../../src/core/db/system");
const { migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { recordActivity, listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const payments = await import("../../src/modules/supplier-payments/supplier-payment-service");
const refunds = await import("../../src/modules/settlement/refund-service");

const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const DAY = "2026-03-10";
const bank = pluck<string>("SELECT default_bank_account_id FROM business_accounting_settings");
const line = { description: "Work", quantity: "1", unitPrice: "100.00", taxCodeId: "tax-out-of-scope", salesAccountId: pluck("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1"), expenseAccountId: pluck("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 LIMIT 1") };
const customerId = idOf(createCustomer(b, u, { name: "Waiting customer" } as never));
const supplierId = idOf(createSupplier(b, u, { name: "Waiting supplier" } as never));
const money = (party: object, amount: string) => ({ ...party, date: DAY, bankAccountId: bank, currencyCode: "AED", amount, allocations: [] }) as never;
const paidIn = receipts.createReceipt(b, u, money({ customerId }, "900.00")).id;
const paidOut = payments.createSupplierPayment(b, u, money({ supplierId }, "900.00")).id;
const back = (sourceId: string) => ({ date: DAY, bankAccountId: bank, lines: [{ sourceKind: "payment", sourceId, amount: "50.00" }] }) as never;

/** Each kind of document that could wait, as an older version left it: nothing of it is in the ledger. */
const waiting: Record<string, { make: () => string; post: (id: string) => unknown; status?: string; done?: string }> = {
  sales_invoices: { make: () => idOf(invoices.createInvoice(b, u, { customerId, currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line] } as never, "draft")), post: (id) => invoices.postInvoice(b, u, id) },
  purchase_invoices: { make: () => idOf(bills.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: "W-1", currencyCode: "AED", invoiceDate: DAY, dueDate: DAY, lines: [line] } as never, "draft")), post: (id) => bills.postPurchaseInvoiceDoc(b, u, id) },
  purchase_orders: { make: () => idOf(orders.savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [line] } as never, "draft")), post: (id) => orders.issuePurchaseOrder(b, u, id), status: "status", done: "issued" },
  receipts: { make: () => asOldDraft(sqlite, "receipts", receipts.createReceipt(b, u, money({ customerId }, "100.00")).id), post: (id) => receipts.postDraftReceipt(b, u, id) },
  supplier_payments: { make: () => asOldDraft(sqlite, "supplier_payments", payments.createSupplierPayment(b, u, money({ supplierId }, "100.00")).id), post: (id) => payments.postDraftSupplierPayment(b, u, id) },
  customer_refunds: { make: () => asOldDraft(sqlite, "customer_refunds", refunds.createRefund(b, u, "customer", back(paidIn)).id), post: (id) => refunds.postDraftRefund(b, u, "customer", id) },
  supplier_refunds: { make: () => asOldDraft(sqlite, "supplier_refunds", refunds.createRefund(b, u, "supplier", back(paidOut)).id), post: (id) => refunds.postDraftRefund(b, u, "supplier", id) },
};
const TABLES = ["approval_rules", "approval_requests", "notifications"];
const tablesLeft = () => TABLES.filter((table) => pluck("SELECT 1 FROM sqlite_master WHERE name = ?", table));

test("v104: documents that wait are drafts that can be posted, the tables are gone, the rest is untouched", () => {
  const made = Object.entries(waiting).map(([table, { make, status = "document_status" }]) => {
    const id = make();
    sqlite.prepare(`UPDATE ${table} SET ${status} = 'pending_approval' WHERE id = ?`).run(id);
    return { table, id, status };
  });
  sqlite.exec(`DELETE FROM schema_migrations WHERE version >= 104;
    CREATE TABLE approval_rules (id TEXT PRIMARY KEY, entity_type TEXT NOT NULL);
    CREATE TABLE approval_requests (id TEXT PRIMARY KEY, entity_id TEXT NOT NULL, status TEXT NOT NULL);
    CREATE TABLE notifications (id TEXT PRIMARY KEY, title TEXT NOT NULL);
    INSERT INTO approval_rules VALUES ('rule-receipt', 'receipt');`);
  for (const { id } of made) sqlite.prepare("INSERT INTO approval_requests VALUES (?, ?, 'pending')").run(`request-${id}`, id);
  recordActivity(b, { userId: u, action: "approved", entityType: "sales_invoice", entityId: made[0]!.id, entityNumber: "INV-1", summary: "Approved sales invoice INV-1" });
  const rest = () => JSON.stringify([
    sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all(), sqlite.prepare("SELECT * FROM activity_logs ORDER BY id").all(),
    ...Object.entries(waiting).map(([table, { status = "document_status" }]) => sqlite.prepare(`SELECT * FROM ${table} WHERE ${status} NOT IN ('pending_approval', 'draft') ORDER BY id`).all()),
  ]);
  const before = rest();

  migrateBusinessDatabase(sqlite, "test");
  assert.equal(pluck("SELECT name FROM schema_migrations WHERE version = 104"), "remove_approvals");
  assert.deepEqual(tablesLeft(), []);
  assert.equal(rest(), before);
  for (const { table, id, status } of made) assert.equal(pluck(`SELECT ${status} FROM ${table} WHERE id = ?`, id), "draft", table);
  assert.ok(listActivityLogs(b, u, { limit: 200 } as never).logs.some((entry) => entry.summary === "Approved sales invoice INV-1"), "what was logged then is still shown");

  for (const { table, id, status } of made) {
    waiting[table]!.post(id);
    assert.equal(pluck(`SELECT ${status} FROM ${table} WHERE id = ?`, id), waiting[table]!.done ?? "posted", table);
  }
  assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
});

test("system v19: the mark of a member goes, the member stays", () => {
  const system = getSystemSqlite();
  const members = () => system.prepare("SELECT id, role, modules_json, status FROM business_memberships ORDER BY id").all();
  const before = members();
  system.exec("ALTER TABLE business_memberships ADD COLUMN requires_approval INTEGER NOT NULL DEFAULT 0; UPDATE business_memberships SET requires_approval = 1; DELETE FROM schema_migrations WHERE version >= 19;");
  migrateSystemDatabase(system);
  assert.ok(!(system.pragma("table_info(business_memberships)") as { name: string }[]).some((column) => column.name === "requires_approval"));
  assert.deepEqual(members(), before);
});

test("old addresses lead to the overview and to Settings, and a stored menu forgets the queue", async () => {
  const goesTo = (address: string) => (error: unknown) => {
    assert.equal(String((error as { digest?: string }).digest).split(";")[2], `/b/${b}${address}`);
    return true;
  };
  const params = Promise.resolve({ businessId: b });
  const queue = (await import("../../src/app/b/[businessId]/approvals/page")).default;
  const rules = (await import("../../src/app/b/[businessId]/settings/approvals/page")).default;
  await assert.rejects(queue({ params }), goesTo("/overview"));
  await assert.rejects(rules({ params }), goesTo("/settings"));

  const { completeNavGroups, normalizeHiddenNavPaths } = await import("../../src/components/app-shell/nav-customization");
  assert.deepEqual(normalizeHiddenNavPaths(["/approvals", "/projects"]), ["/projects"]);
  assert.ok(!JSON.stringify(completeNavGroups([{ key: "general", items: ["/approvals", "/overview"] }])).includes("/approvals"));
});
