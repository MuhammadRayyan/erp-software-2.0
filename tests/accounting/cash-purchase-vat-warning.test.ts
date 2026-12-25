import assert from "node:assert/strict";
import test from "node:test";

// Input VAT on purchases paid in cash (Ministerial Decision 256 of 2026): a warning, never a change to the return.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { savePurchaseInvoice } = await import("../../src/modules/purchase-invoices/purchase-invoice-service");
const { createSupplierPayment, voidSupplierPayment } = await import("../../src/modules/supplier-payments/supplier-payment-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { listCashPurchaseWarnings } = await import("../../src/modules/tax/cash-purchase-service");

const { admin } = await seedDemoData();
const u = admin.id;
const b = createBusiness({ name: "Cash Buyer LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const one = (sql: string, ...params: unknown[]) => (sqlite.prepare(sql).get(...params) as { id: string }).id;
const expense = one("SELECT id FROM accounts WHERE type = 'expense' LIMIT 1");
const vat = one("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('purchases','both') AND is_recoverable = 1 AND is_active = 1 LIMIT 1");
const noVat = one("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' AND direction IN ('purchases','both') LIMIT 1");
const cash = one("SELECT ledger_account_id AS id FROM bank_accounts WHERE id = ?", saveBankAccount(b, u, { name: "Petty cash", isCashAccount: true, currencyCode: "AED", isActive: true } as never));
const bank = one("SELECT ledger_account_id AS id FROM bank_accounts WHERE id = ?", saveBankAccount(b, u, { name: "Main bank", isCashAccount: false, currencyCode: "AED", isActive: true } as never));
const supplierId = createSupplier(b, u, { name: "Steel Trader" } as never);
let next = 0;
const bill = (net: string, date: string, taxCodeId = vat) =>
  savePurchaseInvoice(b, u, { supplierId, supplierInvoiceNumber: `S-${++next}`, invoiceDate: date, taxDate: date, dueDate: date, lines: [{ description: "Steel", quantity: "1", unitPrice: net, expenseAccountId: expense, taxCodeId, discountType: "none", discountValue: "0" }] } as never, "post");
const pay = (purchaseInvoiceId: string, amount: string, date: string, from = cash) => createSupplierPayment(b, u, { supplierId, purchaseInvoiceId, date, bankAccountId: from, amount } as never);
const warned = () => listCashPurchaseWarnings(b, u).map((entry) => entry.sourceId);

test("one supply: over AED 100,000 in cash is flagged, split payments add up, and exactly the limit is fine", () => {
  const exact = bill("100000.00", "2027-01-05");
  pay(exact, "100000.00", "2027-01-05");
  pay(exact, "5000.00", "2027-01-06", bank);
  assert.deepEqual(warned(), []);
  const split = bill("114285.71", "2027-01-07");
  pay(split, "60000.00", "2027-01-07");
  assert.deepEqual(warned(), []);
  const second = pay(split, "40000.01", "2027-01-08");
  assert.deepEqual(warned(), [split]);
  assert.match(listCashPurchaseWarnings(b, u)[0]!.message, /100,000\.01 was paid in cash/);
  voidSupplierPayment(b, u, typeof second === "string" ? second : (second as { id: string }).id);
  assert.deepEqual(warned(), [], "a reversed payment no longer counts");
});

test("not flagged: dated before 2027, paid from a bank, or no VAT to recover", () => {
  pay(bill("200000.00", "2026-12-31"), "200000.00", "2027-01-10");
  pay(bill("200000.00", "2027-01-10"), "200000.00", "2027-01-10", bank);
  pay(bill("200000.00", "2027-01-10", noVat), "200000.00", "2027-01-10");
  assert.deepEqual(warned(), []);
});

test("all supplies: over AED 1,000,000 in 12 months is flagged from the purchase that passes it, and old months drop out", () => {
  // 160,000 of cash counts so far (100,000 on 5 January, 60,000 on 7 January).
  const ids = Array.from({ length: 9 }, (_, index) => {
    const date = `2027-${String(index + 2).padStart(2, "0")}-01`;
    const id = bill("95000.00", date);
    pay(id, "95000.00", date);
    return id;
  });
  assert.deepEqual(warned(), ids.slice(8), "160,000 + 8 × 95,000 = 920,000; the ninth passes 1,000,000");
  const later = bill("95000.00", "2028-01-08");
  pay(later, "95000.00", "2028-01-08");
  assert.deepEqual(warned(), ids.slice(8), "January 2027 is no longer in the 12 months: 950,000");
});
