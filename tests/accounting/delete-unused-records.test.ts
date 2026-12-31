import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// Customers, suppliers, items and bank accounts can be deleted while nothing
// refers to them. One in use stays, whatever the state of what uses it.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getSystemDb } = await import("../../src/core/db/system");
const { users, memberships } = await import("../../src/core/db/system-schema");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { newInventoryItemInput, saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveBankAccount, getBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { createReceipt } = await import("../../src/modules/receipts/receipt-service");
const { createInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
const { savePurchaseOrder } = await import("../../src/modules/purchase-orders/purchase-order-service");
const { createBankRule } = await import("../../src/modules/banking/bank-rule-service");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { deleteUnusedRecords, USED_BY } = await import("../../src/modules/shared/delete-unused-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const customer = (name: string, fields?: Record<string, string>) => idOf(createCustomer(b, u, { name, isActive: true } as never, fields));
const supplier = (name: string) => idOf(createSupplier(b, u, { name, isActive: true } as never));
const item = (name: string, extra: object = {}) => saveInventoryItem(b, u, { ...newInventoryItemInput(b, u), name, ...extra } as never);
const account = (name: string, extra: object = {}) => saveBankAccount(b, u, { name, accountCode: "", bankName: "", accountNumberMasked: "", iban: "", currencyCode: "AED", ledgerAccountId: "", isCashAccount: false, isActive: true, ...extra } as never);
const remove = (kind: Parameters<typeof deleteUnusedRecords>[2], ...ids: string[]) => deleteUnusedRecords(b, u, kind, ids);
const refusal = (kind: Parameters<typeof deleteUnusedRecords>[2], id: string) => {
  const result = remove(kind, id);
  assert.deepEqual([result.successCount, result.failedCount], [0, 1]);
  return result.errors[0].error;
};
const exists = (table: string, id: string) => Boolean(pluck(`SELECT 1 FROM ${table} WHERE id = ?`, id));
const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const line = (extra: object = {}) => ({ description: "Work", quantity: "1", unitPrice: "100.00", discountType: "none", discountValue: "0", taxCodeId: "tax-out-of-scope", ...extra });

test("unused ones go, with their custom fields, and the activity log keeps their name", () => {
  const field = idOf(createCustomFieldDefinition(b, u, { entityType: "customer", name: "Region", fieldType: "text", selectOptions: [], isRequired: false, showInList: false, showOnPdf: false } as never));
  const mistaken = customer("Typed twice", { [field]: "Dubai" });
  assert.equal(remove("customer", mistaken).successCount, 1);
  assert.equal(exists("customers", mistaken), false);
  assert.equal(pluck("SELECT COUNT(*) FROM custom_field_values WHERE entity_id = ?", mistaken), 0);
  assert.equal(listActivityLogs(b, u, { entityType: "customer", search: "Typed twice" }).logs[0].summary, 'Deleted customer "Typed twice"');
  const [someone, thing] = [supplier("Unused supplier"), item("Unused item")];
  assert.equal(remove("supplier", someone).successCount + remove("inventory_item", thing).successCount, 2);
  assert.match(refusal("customer", mistaken), /already deleted/);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("one in use stays, and says by what: drafts, void documents and stock count", () => {
  const quoted = customer("Quoted only");
  saveSalesQuote(b, u, { customerId: quoted, date: today, lines: [line()] } as never, "draft");
  assert.equal(refusal("customer", quoted), "Quoted only is used by sales quotes, so it can't be deleted. Make it inactive instead.");

  const [voided, sold] = [customer("Voided"), item("Sold once")];
  const invoiceId = idOf(createInvoice(b, u, { customerId: voided, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [line({ itemId: sold, salesAccountId: income })] } as never, "post"));
  voidInvoice(b, u, invoiceId);
  assert.match(refusal("customer", voided), /^Cancelled is used by sales invoices, so/, "the journal entries behind it go without saying");
  assert.match(refusal("inventory_item", sold), /used by sales invoices/);

  const ordered = supplier("Ordered from");
  savePurchaseOrder(b, u, { supplierId: ordered, date: today, lines: [line({ taxCodeId: pluck("SELECT id FROM tax_codes WHERE direction IN ('purchases', 'both') LIMIT 1") })] } as never, "draft");
  assert.match(refusal("supplier", ordered), /used by purchase orders/);
  const stocked = item("In stock", { openingQuantity: "3", openingUnitCost: "2.00" });
  assert.match(refusal("inventory_item", stocked), /used by stock adjustments, so/);

  const [free, alsoFree] = [customer("Free 1"), customer("Free 2")];
  const mixed = remove("customer", free, quoted, alsoFree, free);
  assert.deepEqual([mixed.successCount, mixed.failedCount, mixed.errors[0].number], [2, 1, "Quoted only"]);
  assert.ok(exists("customers", quoted) && !exists("customers", free));
});

test("bank and cash accounts: used through their ledger account too, which goes when it was made for them", () => {
  const spare = account("Spare account");
  const ledger = getBankAccount(b, u, spare)!.ledger_account_id;
  assert.equal(remove("bank_account", spare).successCount, 1);
  assert.deepEqual([exists("bank_accounts", spare), exists("accounts", ledger)], [false, false]);

  // Receipts name the ledger account, not the bank account.
  const paidInto = account("Paid into");
  createReceipt(b, u, { customerId: customer("Payer"), date: today, bankAccountId: getBankAccount(b, u, paidInto)!.ledger_account_id, currencyCode: "AED", amount: "10.00", allocations: [] } as never);
  assert.match(refusal("bank_account", paidInto), /^Paid into is used by receipts, so/);

  const ruled = account("Has a rule");
  createBankRule(b, u, { name: "Fees", direction: "money_out", matchField: "description", matchType: "contains", matchText: "fee", bankAccountId: ruled, targetAccountId: pluck("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1"), targetTaxCodeId: "", autoDescription: "", isActive: true } as never);
  assert.match(refusal("bank_account", ruled), /used by bank rules/);

  // A renamed or built-in ledger account stays in the chart.
  const kept = account("Renamed later");
  const keptLedger = getBankAccount(b, u, kept)!.ledger_account_id;
  sqlite.prepare("UPDATE accounts SET name = 'My own name' WHERE id = ?").run(keptLedger);
  assert.equal(remove("bank_account", kept).successCount, 1);
  assert.ok(exists("accounts", keptLedger));
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
});

test("every table that refers to a record has a name in the message", () => {
  const unnamed = (sqlite.prepare(`
    SELECT DISTINCT m.name FROM sqlite_master m, pragma_foreign_key_list(m.name) f
    WHERE m.type = 'table' AND f."table" IN ('customers', 'suppliers', 'inventory_items', 'bank_accounts') AND f.on_delete <> 'CASCADE'
  `).pluck().all() as string[]).filter((table) => !USED_BY[table]);
  // Match items only exist beside a statement line, which is named.
  assert.deepEqual(unnamed, ["bank_statement_match_items"]);
});

test("needs the right to delete, in the record's own area and business", () => {
  const target = customer("Guarded");
  const member = (modules: object) => {
    const id = `delete-${randomUUID().slice(0, 8)}`;
    getSystemDb().insert(users).values({ id, name: id, email: `${id}@example.test`, emailVerified: true, createdAt: new Date(), updatedAt: new Date() }).run();
    getSystemDb().insert(memberships).values({ id: randomUUID(), businessId: b, userId: id, role: "standard", modulesJson: JSON.stringify(modules), createdAt: new Date().toISOString() }).run();
    return id;
  };
  for (const modules of [{ sales: ["view", "create", "edit"] }, { purchases: ["view", "delete"] }]) assert.throws(() => deleteUnusedRecords(b, member(modules), "customer", [target]), /PERMISSION|permission|access/i);
  assert.ok(exists("customers", target));
  assert.equal(deleteUnusedRecords(b, member({ sales: ["view", "delete"] }), "customer", [target]).successCount, 1);
});
