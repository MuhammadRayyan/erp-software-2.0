import assert from "node:assert/strict";
import test from "node:test";

// What a form refuses, asked of the code behind it: each of these had a browser
// test of its own before, which took seconds to say the same.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { bankTransferInputSchema } = await import("../../src/modules/banking/bank-transfer-input");
const { getBankTransactionFormData } = await import("../../src/modules/banking/bank-transaction-form-data");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { customerInputSchema } = await import("../../src/modules/customers/customer-input");
const { saveDeliveryNote } = await import("../../src/modules/inventory/delivery-note-service");
const items = await import("../../src/modules/inventory/inventory-item-service");
const { saveStockAdjustment } = await import("../../src/modules/inventory/stock-adjustment-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { getOpenInvoiceOptions } = await import("../../src/modules/receipts/receipt-form-data");
const { saveCurrency, saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");

const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const template = items.inventoryItemToInput(items.getInventoryItem(b, u, String(items.listInventoryItems(b, u)[0].id))!.item);
let made = 0;
const item = () => idOf(items.saveInventoryItem(b, u, { ...template, sku: `GUARD-${++made}`, name: `Guard ${made}`, trackStock: true } as never));
const adjust = (extra: object) => saveStockAdjustment(b, u, { date: today, quantityChange: "10", reason: "Stock count correction", ...extra } as never, "post");

test("stock: none to deliver, none counted without a cost, no quantity beyond what can be stored", () => {
  const customerId = createCustomer(b, u, { name: "Guard Customer", isActive: true });
  assert.throws(() => saveDeliveryNote(b, u, { customerId, date: today, updatesStock: true, lines: [{ itemId: item(), description: "Goods", quantity: "5", projectId: "" }] } as never, "post"), /Only 0|available/i);
  assert.throws(() => adjust({ itemId: item() }), /Use Opening Balance with a unit cost when no valued stock exists/);
  assert.throws(() => adjust({ itemId: item(), reason: "Opening Balance", unitCost: "10.00", quantityChange: "9999999999999" }));
});

test("transfers: two different accounts and a positive amount", () => {
  const [from, to] = ["11111111-1111-4111-8111-111111111111", "22222222-2222-4222-8222-222222222222"];
  const messages = (input: object) => bankTransferInputSchema.safeParse({ fromBankAccountId: from, toBankAccountId: to, date: today, amount: "250.00", ...input }).error?.issues.map((issue) => issue.message) ?? [];
  assert.deepEqual(messages({}), []);
  assert.deepEqual(messages({ toBankAccountId: from }), ["Source and destination accounts must differ"]);
  assert.match(messages({ amount: "-50.00" })[0], /valid positive amount/);
});

test("other money never offers the accounts of customers and suppliers", () => {
  const offered = new Set(getBankTransactionFormData(b, u).counterAccounts.map((account) => account.id));
  const { receivable, payable } = sqlite.prepare("SELECT accounts_receivable_account_id AS receivable, accounts_payable_account_id AS payable FROM business_accounting_settings").get() as { receivable: string; payable: string };
  assert.ok(offered.size > 0);
  assert.deepEqual([offered.has(receivable), offered.has(payable)], [false, false]);
});

test("a customer needs a name and a real email address", () => {
  const fields = customerInputSchema.safeParse({ name: "", email: "not-an-email" }).error!.issues.map((issue) => issue.path[0]);
  assert.ok(fields.includes("name") && fields.includes("email"));
});

test("a customer who owes dollars only: his open invoice says so, and the receipt starts in them", () => {
  saveCurrency(b, u, { code: "USD", name: "US Dollar", symbol: "$", minorUnit: 2, isActive: true } as never);
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: today, rateToBase: "3.6725", source: "CBUAE", sourceReference: "guard" } as never);
  const customerId = createCustomer(b, u, { name: "Guard Dollars", isActive: true });
  createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "USD", exchangeRateToBase: "3.6725", exchangeRateDate: today, exchangeRateSource: "CBUAE", lines: [{ description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", salesAccountId: "acct-sales-4000", taxCodeId: "tax-uae-vat-5", projectId: "" }] } as never, "post");
  assert.deepEqual(getOpenInvoiceOptions(b, u, customerId).map((row) => [row.currencyCode, row.minorUnit]), [["USD", 2]]);
});
