import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// The owner's rule of 2 January 2027: what was cancelled and never reached the
// other side can be deleted, its links go with it, and a copy stays in the
// history, listed under Deleted documents.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-delete-cancelled-")), BETTER_AUTH_SECRET: "delete-cancelled-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const sales = await import("../../src/modules/sales-invoices/invoice-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const purchases = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const notes = await import("../../src/modules/sales-credit-notes/credit-note-service");
const deliveries = await import("../../src/modules/inventory/delivery-note-service");
const { getTrialBalance } = await import("../../src/modules/reports/report-service");
const { getDocumentHistory, isStillThere } = await import("../../src/modules/history/history-view");
const { deleteCancelledDocument, listDeletedDocuments } = await import("../../src/modules/history/delete-cancelled-service");
const { listActivityLogs } = await import("../../src/modules/activity-log/activity-log-service");
const { activityEntityHref } = await import("../../src/modules/activity-log/activity-entities");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

const DAY = "2026-12-10";
const ALL = new Set(["sales", "purchases", "inventory"]);
const idOf = (made: unknown) => (typeof made === "string" ? made : (made as { id: string }).id);
const b = createBusiness({ name: "Deleting LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
const customerId = idOf(createCustomer(b, u, { name: "Palm Trading", countryCode: "AE" } as never));
const supplierId = idOf(createSupplier(b, u, { name: "Gulf Steel", countryCode: "AE" } as never));
const line = { description: "Work", quantity: "1", unitPrice: "1000", taxCodeId: "tax-uae-vat-5", projectId: "" };
const sell = () => idOf(sales.createInvoice(b, u, { customerId, invoiceDate: DAY, taxDate: DAY, dueDate: DAY, lines: [{ ...line, salesAccountId: "acct-sales-4000" }] } as never, "post"));
const buy = (number: string) => idOf(purchases.savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: number, invoiceDate: DAY, taxDate: DAY, dueDate: DAY, lines: [{ ...line, expenseAccountId: "acct-operating-expenses-6000" }] } as never, "post"));
const deliver = (salesInvoiceId = "") => idOf(deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, salesInvoiceId, updatesStock: false, lines: [{ description: "Fan", quantity: "2", unitPrice: "" }] } as never, "post"));
const numberOf = (table: string, column: string, id: string) => sqlite.prepare(`SELECT ${column} FROM ${table} WHERE id = ?`).pluck().get(id) as string;
const there = (table: string, id: string) => Boolean(sqlite.prepare(`SELECT 1 FROM ${table} WHERE id = ?`).get(id));
const deleted = (search = "") => listDeletedDocuments(b, u, ALL, { search }).rows;

test("a cancelled invoice goes, its delivery note is free again, and the history keeps a copy", () => {
  const books = JSON.stringify(getTrialBalance(b, u));
  const invoice = sell();
  const note = deliver(invoice);
  const number = numberOf("sales_invoices", "invoice_number", invoice);
  assert.throws(() => deleteCancelledDocument(b, u, "sales_invoice", invoice), /Only a cancelled sales invoice can be deleted/);
  // A cancelled delivery note that still names the invoice doesn't hold it.
  const second = deliver(invoice);
  deliveries.voidDeliveryNote(b, u, second);
  sales.voidInvoice(b, u, invoice, { reason: "Typed twice" });
  deleteCancelledDocument(b, u, "sales_invoice", invoice);

  assert.equal(there("sales_invoices", invoice), false);
  assert.equal(there("delivery_notes", note), true);
  for (const id of [note, second]) assert.equal(sqlite.prepare("SELECT sales_invoice_id FROM delivery_notes WHERE id = ?").pluck().get(id), null);
  assert.equal(JSON.stringify(getTrialBalance(b, u)), books, "the books are as before it was made");
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);

  assert.equal(isStillThere(b, u, "sales_invoice", invoice), false);
  assert.deepEqual(getDocumentHistory(b, u, "sales_invoice", invoice).map((step) => [step.action, step.reason]), [["deleted", null], ["voided", "Typed twice"]]);
  const [row] = deleted(number);
  assert.deepEqual([row.label, row.number, row.party, row.totalMinor, row.currencyCode, row.date], ["Sales invoice", number, "Palm Trading", 105_000, "AED", DAY]);
  const entry = listActivityLogs(b, u, { action: "deleted", search: number }).logs.find((log) => log.entityType === "sales_invoice")!;
  assert.match(String(activityEntityHref(b, entry)), new RegExp(`/history/sales_invoice/${invoice}$`), "the log opens the copy");
  // Its number isn't given to another one.
  assert.notEqual(numberOf("sales_invoices", "invoice_number", sell()), number);
});

test("what the customer may have stays: emailed, sent as an e-invoice, or with a credit note made for it", () => {
  const emailed = sell();
  sqlite.prepare("INSERT INTO sent_emails (id, message_id, from_address, to_addresses, subject, body_html, status, related_entity_type, related_entity_id, created_by, created_at) VALUES ('mail-1', 'm', 'a@b.test', 'c@d.test', 's', '', 'sent', 'sales_invoice', ?, ?, ?)").run(emailed, u, new Date().toISOString());
  sales.voidInvoice(b, u, emailed);
  assert.throws(() => deleteCancelledDocument(b, u, "sales_invoice", emailed), /was emailed, so the other side may have it/);
  assert.equal(there("sales_invoices", emailed), true);

  const credited = sell();
  const note = notes.cancelInvoiceWithCreditNote(b, u, credited, { day: DAY });
  notes.voidCreditNote(b, u, note);
  sales.voidInvoice(b, u, credited);
  const noteNumber = numberOf("sales_credit_notes", "credit_note_number", note);
  assert.throws(() => deleteCancelledDocument(b, u, "sales_invoice", credited), (error: Error & { links?: { path: string }[] }) => {
    assert.match(error.message, new RegExp(`${noteNumber} is made for .*\\. Delete it first\\.`));
    return true;
  });
  deleteCancelledDocument(b, u, "sales_credit_note", note);
  deleteCancelledDocument(b, u, "sales_invoice", credited);
  assert.deepEqual([there("sales_credit_notes", note), there("sales_invoices", credited)], [false, false]);
});

test("a corrected copy stands on its own once the cancelled original is deleted", () => {
  const original = sell();
  sales.voidInvoice(b, u, original);
  const copy = idOf(sales.duplicateInvoice(b, u, original, { replacesInvoiceId: original }));
  deleteCancelledDocument(b, u, "sales_invoice", original);
  assert.equal(sqlite.prepare("SELECT replaces_invoice_id FROM sales_invoices WHERE id = ?").pluck().get(copy), null);
  assert.ok(sales.getInvoice(b, u, copy));
});

test("purchase invoices and delivery notes the same; one that left the books on a later day stays", () => {
  const bill = buy("GS-1");
  purchases.voidPurchaseInvoice(b, u, bill);
  deleteCancelledDocument(b, u, "purchase_invoice", bill);
  assert.equal(there("purchase_invoices", bill), false);
  buy("GS-1"); // The supplier's number is free again.

  const note = deliver();
  assert.throws(() => deleteCancelledDocument(b, u, "delivery_note", note), /Only a cancelled delivery note/);
  deliveries.voidDeliveryNote(b, u, note);
  deleteCancelledDocument(b, u, "delivery_note", note);
  assert.equal(there("delivery_notes", note), false);
  assert.ok(deleted().some((row) => row.type === "delivery_note" && row.id === note));

  const late = sell();
  sales.voidInvoice(b, u, late, { day: "2026-12-20" });
  assert.throws(() => deleteCancelledDocument(b, u, "sales_invoice", late), /on a later day than its own/);
  assert.equal(there("sales_invoices", late), true);
});

test("a delivery note that moved stock goes with its way out and back, unless the goods came back on another day", () => {
  const unitId = sqlite.prepare("SELECT id FROM units_of_measure LIMIT 1").pluck().get();
  const itemId = idOf(saveInventoryItem(b, u, { trackStock: true, sku: "PUMP", name: "Pump", unitId, salesPrice: "20.00", purchasePrice: "10.00", salesAccountId: "acct-sales-4000", inventoryAssetAccountId: "acct-inventory-1210", costOfSalesAccountId: "acct-cost-sales-5000", isActive: true } as never));
  const locationId = sqlite.prepare("SELECT id FROM inventory_locations LIMIT 1").pluck().get() as string;
  saveStockAdjustment(b, u, { date: "2026-12-01", itemId, locationId, quantityChange: "10", unitCost: "10.00", reason: "Opening Balance" } as never, "post");
  const stock = () => sqlite.prepare("SELECT date, SUM(quantity_delta_micros) AS quantity, SUM(value_delta_minor) AS value FROM inventory_movements WHERE item_id = ? GROUP BY date HAVING quantity <> 0 ORDER BY date").all(itemId);
  const before = JSON.stringify([stock(), getTrialBalance(b, u)]);
  const send = () => idOf(deliveries.saveDeliveryNote(b, u, { customerId, date: DAY, locationId, updatesStock: true, lines: [{ itemId, description: "Pump", quantity: "4", unitPrice: "" }] } as never, "post"));

  const note = send();
  assert.notEqual(JSON.stringify([stock(), getTrialBalance(b, u)]), before, "it moved stock and its cost");
  deliveries.voidDeliveryNote(b, u, note);
  deleteCancelledDocument(b, u, "delivery_note", note);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM inventory_movements WHERE source_id = ?").pluck().get(note), 0);
  assert.equal(JSON.stringify([stock(), getTrialBalance(b, u)]), before, "stock on every day and the books are as before");

  const late = send();
  deliveries.voidDeliveryNote(b, u, late, { day: "2026-12-20" });
  assert.throws(() => deleteCancelledDocument(b, u, "delivery_note", late), /later day|another day/);
  assert.equal(there("delivery_notes", late), true);
});

test("it takes the right to delete, and the list shows only the modules one may see", async () => {
  const { userId: seller } = await createAndAddBusinessUser(b, u, { name: "Sam", email: "sam@delete.test", password: "password123", role: "standard", capabilities: { sales: ["view", "create", "edit", "post"] } } as never);
  const invoice = sell();
  sales.voidInvoice(b, u, invoice);
  assert.throws(() => deleteCancelledDocument(b, seller, "sales_invoice", invoice));
  assert.equal(there("sales_invoices", invoice), true);
  const types = new Set(listDeletedDocuments(b, u, new Set(["purchases"])).rows.map((row) => row.type));
  assert.deepEqual([...types], ["purchase_invoice"]);
});
