import assert from "node:assert/strict";
import test from "node:test";

// The forms for money, notes and deliveries get the documents of the customer or
// supplier they start with only, and read another one's when it is chosen.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { createReceipt, getReceipt } = await import("../../src/modules/receipts/receipt-service");
const { getOpenInvoiceOptions, getReceiptFormData } = await import("../../src/modules/receipts/receipt-form-data");
const { getOpenBillOptions, getSupplierPaymentFormData } = await import("../../src/modules/supplier-payments/supplier-payment-form-data");
const { getCreditableInvoices } = await import("../../src/modules/sales-credit-notes/creditable-invoices");
const { getDebitableBills } = await import("../../src/modules/debit-notes/debitable-bills");
const { getStockDocumentFormOptions, getStockDocumentLinks } = await import("../../src/modules/inventory/stock-document-form-data");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");

const seeded = await seedDemoData();
const [b, u] = [seeded.business.id, seeded.admin.id];
const { sqlite } = getBusinessDb(b, u);
const today = getBusinessTodayIso();
const idOf = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const BANK = sqlite.prepare("SELECT ledger_account_id FROM bank_accounts WHERE is_cash_account = 0 LIMIT 1").pluck().get() as string;
const line = { description: "Work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", projectId: "" };
const invoice = (customerId: string) => createInvoice(b, u, { customerId, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line, salesAccountId: "acct-sales-4000", taxCodeId: "tax-uae-vat-5" }] } as never, "post");
let made = 0;
const bill = (supplierId: string) => idOf(savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `ONE-${++made}`, invoiceDate: today, dueDate: today, currencyCode: "AED", lines: [{ ...line, expenseAccountId: "acct-purchases-6100", taxCodeId: "tax-uae-vat-5-purchases" }] } as never, "post"));
const ids = (rows: readonly { id: string }[]) => rows.map((row) => row.id).sort();

const [anna, omar] = ["Anna", "Omar"].map((name) => createCustomer(b, u, { name: `${name} One`, isActive: true }));
const [annas, omars] = [[invoice(anna), invoice(anna)], [invoice(omar)]];
const [cables, pipes] = ["Cables", "Pipes"].map((name) => idOf(createSupplier(b, u, { name: `${name} One` } as never)));
const [cableBills, pipeBills] = [[bill(cables)], [bill(pipes), bill(pipes)]];

test("receipts: nobody chosen sends no invoice, an invoice or a customer brings his own, another one's are read", () => {
  assert.deepEqual(getReceiptFormData(b, u, "AED").invoices, []);
  assert.deepEqual(ids(getReceiptFormData(b, u, "AED", undefined, { customerId: anna }).invoices), [...annas].sort());
  assert.deepEqual(ids(getReceiptFormData(b, u, "AED", undefined, { invoiceId: omars[0], customerId: anna }).invoices), omars, "the invoice says whose");
  assert.deepEqual(ids(getOpenInvoiceOptions(b, u, omar)), omars);
});

test("an edited receipt has what it settles, paid in full or not, and an inactive customer who owes can still be chosen", () => {
  const { id } = createReceipt(b, u, { customerId: anna, date: today, bankAccountId: BANK, currencyCode: "AED", amount: "105", allocations: [{ invoiceId: annas[0], amount: "105" }] } as never);
  assert.deepEqual(ids(getOpenInvoiceOptions(b, u, anna)), [annas[1]], "it is paid");
  const edited = getReceiptFormData(b, u, "AED", getReceipt(b, u, id)!);
  assert.deepEqual(edited.invoices.map((row) => [row.id, row.balanceMinor]).sort(), annas.map((entry) => [entry, 10_500]).sort());
  assert.deepEqual(edited.owing, []);
  const idle = createCustomer(b, u, { name: "Idle One", isActive: true });
  sqlite.prepare("UPDATE customers SET is_active = 0 WHERE id IN (?, ?)").run(omar, idle);
  assert.deepEqual(getReceiptFormData(b, u, "AED").owing, [omar]);
  sqlite.prepare("UPDATE customers SET is_active = 1 WHERE id = ?").run(omar);
});

test("payments and notes the same, and a paid invoice can still be credited", () => {
  assert.deepEqual(getSupplierPaymentFormData(b, u, "AED").invoices, []);
  assert.deepEqual(ids(getSupplierPaymentFormData(b, u, "AED", undefined, { invoiceId: cableBills[0] }).invoices), cableBills);
  assert.deepEqual(ids(getOpenBillOptions(b, u, pipes)), [...pipeBills].sort());
  assert.deepEqual(ids(getCreditableInvoices(b, u, anna)), [...annas].sort());
  assert.deepEqual(getCreditableInvoices(b, u, ""), []);
  assert.deepEqual(ids(getDebitableBills(b, u, pipes)), [...pipeBills].sort());
});

test("delivery notes: the newest of everyone until a customer is chosen, then his", () => {
  const everyone = ids(getStockDocumentFormOptions("delivery-note", b, u).links.invoices);
  for (const id of [...annas, ...omars]) assert.ok(everyone.includes(id));
  assert.deepEqual(ids(getStockDocumentLinks("delivery-note", b, u, omar).invoices), omars);
  assert.deepEqual(ids(getStockDocumentFormOptions("delivery-note", b, u, { invoiceId: omars[0] }, undefined, { customerId: anna, lines: [] }).links.invoices), [...annas, ...omars].sort(), "what is linked stays offered");
});

test("who may not see sales or purchases reads none of it", async () => {
  const { userId } = await createAndAddBusinessUser(b, u, { name: "Keeper", email: "keeper@one.test", password: "password123", role: "standard", capabilities: { inventory: ["view"] } } as never) as { userId: string };
  for (const read of [() => getOpenInvoiceOptions(b, userId, anna), () => getOpenBillOptions(b, userId, pipes), () => getCreditableInvoices(b, userId, anna), () => getDebitableBills(b, userId, pipes)]) assert.throws(read, /PERMISSION_DENIED|right/);
});
