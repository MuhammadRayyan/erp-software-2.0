import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const customers = await import("../../src/modules/customers/customer-service");
const suppliers = await import("../../src/modules/suppliers/supplier-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const locations = await import("../../src/modules/inventory/inventory-location-service");
const adjustments = await import("../../src/modules/inventory/stock-adjustment-service");
const projects = await import("../../src/modules/projects/project-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const bills = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const quotes = await import("../../src/modules/sales-quotes/quote-service");
const orders = await import("../../src/modules/purchase-orders/purchase-order-service");
const credits = await import("../../src/modules/sales-credit-notes/credit-note-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const banking = await import("../../src/modules/banking/bank-transaction-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const profile = await import("../../src/modules/business-profile/business-profile-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { saveManualJournal } = await import("../../src/modules/accounting/services/manual-journal-service");
const { recordVersion } = await import("../../src/modules/shared/record-version");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const all = ["view", "create", "edit", "delete", "post", "approve", "export"];
const colleague = (await createAndAddBusinessUser(b, u, {
  name: "Huda Colleague", email: `${randomUUID()}@two.test`, password: "password123", role: "standard",
  capabilities: { sales: all, purchases: all, inventory: all, banking: all, payroll: all, projects: all, accounting: all, "delivery-notes": all },
} as never)).userId;

const income = pluck<string>("SELECT id FROM accounts WHERE type = 'income' LIMIT 1");
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const DAY = "2026-03-10";
const customerId = idOf(customers.createCustomer(b, u, { name: "Two Tabs Customer" } as never));
const supplierId = idOf(suppliers.createSupplier(b, u, { name: "Two Tabs Supplier" } as never));
const bankId = idOf(saveBankAccount(b, u, { name: "Two Tabs Bank", currencyCode: "AED" } as never));
const line = (unitPrice: string, extra: object = {}) => ({ itemId: "", description: "Work", quantity: "1", unitPrice, taxCodeId: "tax-standard-5", projectId: "", discountType: "none", discountValue: "0", ...extra });
const tax = pluck<string>("SELECT id FROM tax_codes WHERE rate_basis_points = 500 LIMIT 1");
const taxed = (unitPrice: string, extra: object = {}) => ({ ...line(unitPrice, extra), taxCodeId: tax });

const invoice = (reference: string, version?: string) => ({ version, customerId, invoiceDate: DAY, dueDate: DAY, reference, lines: [taxed("100.00", { salesAccountId: income })] }) as never;
const bill = (reference: string, version?: string) => ({ version, supplierId, supplierInvoiceNumber: "TWO-1", invoiceDate: DAY, dueDate: DAY, reference, lines: [taxed("100.00", { expenseAccountId: expense })] }) as never;
const invoiceId = idOf(invoices.createInvoice(b, u, invoice("A"), "post"));
const projectInput = (name: string) => ({ name, code: "", customerId: "", status: "active", description: "", startDate: "", targetEndDate: "", actualEndDate: "", budgetRevenue: "", budgetCost: "", managerName: "" });
const itemInput = () => ({ ...items.newInventoryItemInput(b, u), name: "Two Tabs Item", sku: "" });

/** Each kind of record: how it is made, and how a form saves it again with the version it was opened with. */
const kinds: Record<string, { table: string; noun: string; make: () => string; save: (user: string, id: string, version?: string) => unknown }> = {
  customer: { table: "customers", noun: "customer", make: () => customerId, save: (user, id, version) => customers.updateCustomer(b, user, id, { name: "Two Tabs Customer", phone: "04 1", version } as never) },
  supplier: { table: "suppliers", noun: "supplier", make: () => supplierId, save: (user, id, version) => suppliers.updateSupplier(b, user, id, { name: "Two Tabs Supplier", version } as never) },
  item: { table: "inventory_items", noun: "item", make: () => items.saveInventoryItem(b, u, itemInput() as never), save: (user, id, version) => items.saveInventoryItem(b, user, { ...itemInput(), version } as never, id) },
  location: { table: "inventory_locations", noun: "location", make: () => locations.saveInventoryLocation(b, u, { code: "TWO", name: "Two", address: "", isDefault: false, isActive: true } as never), save: (user, id, version) => locations.saveInventoryLocation(b, user, { code: "TWO", name: "Two", address: "x", isDefault: false, isActive: true, version } as never, id) },
  project: { table: "projects", noun: "project", make: () => projects.createProject(b, u, projectInput("Two") as never), save: (user, id, version) => projects.updateProject(b, user, id, { ...projectInput("Two"), version } as never) },
  employee: { table: "employees", noun: "employee", make: () => saveEmployee(b, u, { name: "Two Tabs", payItems: [], documents: [] } as never), save: (user, id, version) => saveEmployee(b, user, { id, name: "Two Tabs", payItems: [], documents: [], version } as never) },
  "draft invoice": { table: "sales_invoices", noun: "invoice", make: () => idOf(invoices.createInvoice(b, u, invoice("A"), "draft")), save: (user, id, version) => invoices.updateInvoice(b, user, id, invoice("B", version), "draft") },
  "posted invoice": { table: "sales_invoices", noun: "invoice", make: () => invoiceId, save: (user, id, version) => invoices.updateInvoice(b, user, id, invoice("B", version), "post") },
  "purchase invoice": { table: "purchase_invoices", noun: "purchase invoice", make: () => idOf(bills.savePurchaseInvoice(b, u, bill("A"), "post")), save: (user, id, version) => bills.savePurchaseInvoice(b, user, bill("B", version), "post", id) },
  quote: { table: "sales_quotes", noun: "sales quote", make: () => quotes.saveSalesQuote(b, u, { customerId, date: DAY, expiryDate: DAY, lines: [taxed("10.00")] } as never, "draft"), save: (user, id, version) => quotes.saveSalesQuote(b, user, { version, customerId, date: DAY, expiryDate: DAY, lines: [taxed("11.00")] } as never, "draft", id) },
  "purchase order": { table: "purchase_orders", noun: "purchase order", make: () => orders.savePurchaseOrder(b, u, { supplierId, date: DAY, lines: [taxed("10.00")] } as never, "draft"), save: (user, id, version) => orders.savePurchaseOrder(b, user, { version, supplierId, date: DAY, lines: [taxed("11.00")] } as never, "draft", id) },
  "credit note": { table: "sales_credit_notes", noun: "credit note", make: () => credits.saveCreditNote(b, u, { customerId, sourceInvoiceId: invoiceId, date: DAY, lines: [taxed("1.00", { salesAccountId: income })] } as never, "draft"), save: (user, id, version) => credits.saveCreditNote(b, user, { version, customerId, sourceInvoiceId: invoiceId, date: DAY, lines: [taxed("2.00", { salesAccountId: income })] } as never, "draft", id) },
  "delivery note": { table: "delivery_notes", noun: "delivery note", make: () => deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, lines: [{ itemId: "", description: "Box", quantity: "1", projectId: "" }] } as never, "draft"), save: (user, id, version) => deliveries.saveDeliveryNote(b, user, { version, customerId, date: DAY, lines: [{ itemId: "", description: "Box", quantity: "2", projectId: "" }] } as never, "draft", id) },
  "other money": { table: "bank_transactions", noun: "payment", make: () => idOf(banking.saveBankTransaction(b, u, { bankAccountId: bankId, date: DAY, type: "money_out", description: "Fuel", lines: [{ accountId: expense, taxCodeId: "tax-out-of-scope", amount: "5.00" }] } as never, "draft")), save: (user, id, version) => banking.saveBankTransaction(b, user, { version, bankAccountId: bankId, date: DAY, type: "money_out", description: "Fuel", lines: [{ accountId: expense, taxCodeId: "tax-out-of-scope", amount: "6.00" }] } as never, "draft", id) },
  "journal entry": { table: "manual_journals", noun: "journal entry", make: () => idOf(saveManualJournal(b, u, { date: DAY, lines: [{ accountId: expense, debit: "5" }, { accountId: income, credit: "5" }] } as never, "post")), save: (user, id, version) => saveManualJournal(b, user, { version, date: DAY, narration: "x", lines: [{ accountId: expense, debit: "5" }, { accountId: income, credit: "5" }] } as never, "post", id) },
};

for (const [name, kind] of Object.entries(kinds)) {
  test(`${name}: the second of two saves is refused and undoes nothing`, async () => {
    const id = kind.make();
    // A version is a time in milliseconds: no two people are that fast.
    const pause = () => new Promise((resolve) => setTimeout(resolve, 3));
    await pause();
    const opened = recordVersion(b, u, kind.table, id)!;
    assert.ok(opened);
    kind.save(colleague, id, opened);
    const after = recordVersion(b, u, kind.table, id)!;
    assert.notEqual(after, opened);
    const row = JSON.stringify(sqlite.prepare(`SELECT * FROM ${kind.table} WHERE id = ?`).get(id));
    const entries = pluck<number>("SELECT COUNT(*) FROM journal_entries");
    const logged = pluck<number>("SELECT COUNT(*) FROM activity_logs");
    assert.throws(() => kind.save(u, id, opened), new RegExp(`^Error: Huda Colleague changed this ${kind.noun} at .+, after you opened it\\.$`));
    assert.equal(JSON.stringify(sqlite.prepare(`SELECT * FROM ${kind.table} WHERE id = ?`).get(id)), row);
    assert.deepEqual([pluck("SELECT COUNT(*) FROM journal_entries"), pluck("SELECT COUNT(*) FROM activity_logs")], [entries, logged]);
    await pause();
    // With the new version, or without one (an import), it saves.
    kind.save(u, id, after);
    kind.save(u, id);
  });
}

test("a draft posted meanwhile is not changed by the old form's Save draft", async () => {
  const id = idOf(bills.savePurchaseInvoice(b, u, { ...(bill("A") as object), supplierInvoiceNumber: "TWO-2" } as never, "draft"));
  const opened = recordVersion(b, u, "purchase_invoices", id);
  await new Promise((resolve) => setTimeout(resolve, 3));
  bills.postPurchaseInvoiceDoc(b, colleague, id);
  const total = pluck<number>("SELECT total_minor FROM purchase_invoices WHERE id = ?", id);
  assert.throws(() => bills.savePurchaseInvoice(b, u, { ...(bill("A", opened) as object), supplierInvoiceNumber: "TWO-2", lines: [taxed("990.00", { expenseAccountId: expense })] } as never, "draft", id), /after you opened it/);
  assert.equal(pluck("SELECT total_minor FROM purchase_invoices WHERE id = ?", id), total);
});

test("the business profile: a second tab does not put old values back", () => {
  const before = profile.getBusinessProfile(b, u);
  profile.updateBusinessProfile(b, u, { ...before, companyRegistrationNumber: "TAB-ONE", version: before.updatedAt } as never);
  assert.throws(() => profile.updateBusinessProfile(b, u, { ...before, legalName: "Other", version: before.updatedAt } as never), /changed (this business profile )?.*after you opened it/);
  assert.equal(pluck("SELECT company_registration_number FROM business_profile WHERE id = 'default'"), "TAB-ONE");
});
