import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-default-line-accounts-")),
  BETTER_AUTH_SECRET: "e2e-secret-default-line-accounts",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer, getCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const { saveSalesQuote } = await import("../../src/modules/sales-quotes/quote-service");
const { saveSalesOrder, getSalesOrder } = await import("../../src/modules/sales-orders/sales-order-service");
const { savePurchaseOrder } = await import("../../src/modules/purchase-orders/purchase-order-service");
const { getExpenseAccountOptions, getSalesAccountOptions } = await import("../../src/modules/accounting/services/account-service");
const { defaultInvoiceLineAccountId, pricedLinesToInput, withLineAccount } = await import("../../src/modules/documents/engine/document-action-helpers");
const { createInvoice, getInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");

// Quotes and orders never post, so their lines carry no ledger account; an
// invoice made from them starts on the business default (Sales / purchases).
test("quote/order lines have no account; invoices from them use the default account", async () => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const userId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, userId);
  const settings = sqlite.prepare(
    "SELECT default_sales_account_id AS sales, default_purchase_expense_account_id AS purchase FROM business_accounting_settings WHERE id = 'default'",
  ).get() as { sales: string; purchase: string };
  const salesTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
  const purchaseTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('purchases','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;

  // An income/expense account that sorts before the defaults alphabetically.
  const now = new Date().toISOString();
  sqlite.prepare("INSERT INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at) VALUES (?, ?, 'income', 'other_income', 0, 1, ?, ?)").run("acct-aaa-income", "AAA Other Income", now, now);
  sqlite.prepare("INSERT INTO accounts (id, name, type, subtype, is_system, is_active, created_at, updated_at) VALUES (?, ?, 'expense', 'operating_expense', 0, 1, ?, ?)").run("acct-aaa-expense", "AAA Expense", now, now);

  // Invoice forms take the first option as a new line's account: the default comes first.
  assert.equal(getSalesAccountOptions(businessId, userId)[0]?.id, settings.sales);
  assert.equal(getExpenseAccountOptions(businessId, userId)[0]?.id, settings.purchase);
  assert.equal(defaultInvoiceLineAccountId(sqlite, "sales"), settings.sales);
  assert.equal(defaultInvoiceLineAccountId(sqlite, "purchases"), settings.purchase);

  const customerId = createCustomer(businessId, userId, { name: "Default Account Customer", isActive: true });
  const supplierId = createSupplier(businessId, userId, { name: "Default Account Supplier", isActive: true });
  const line = { description: "Service", quantity: "1", unitPrice: "100", discountType: "none" as const, discountValue: "0" };

  saveSalesQuote(businessId, userId, { customerId, date: "2026-12-01", lines: [{ ...line, taxCodeId: salesTax }] }, "draft");
  const orderId = saveSalesOrder(businessId, userId, { customerId, date: "2026-12-01", lines: [{ ...line, taxCodeId: salesTax }] } as never, "draft");
  savePurchaseOrder(businessId, userId, { supplierId, date: "2026-12-01", lines: [{ ...line, taxCodeId: purchaseTax }] } as never, "draft");

  const columns = (table: string) => (sqlite.prepare(`PRAGMA table_info(${table})`).all() as { name: string }[]).map((c) => c.name);
  for (const table of ["sales_quote_lines", "sales_order_lines", "purchase_quote_lines", "purchase_order_lines"]) {
    assert.equal(columns(table).some((name) => name.endsWith("account_id")), false, `${table} has no account column`);
  }

  // Order → invoice: lines start on the default Sales account.
  const order = getSalesOrder(businessId, userId, orderId)!;
  const invoiceId = createInvoice(businessId, userId, {
    customerId, invoiceDate: "2026-12-01", taxDate: "2026-12-01", dueDate: "2026-12-31", supplyEmirate: "dubai",
    lines: withLineAccount(pricedLinesToInput(order.lines, order.order.currencyCode), "salesAccountId", defaultInvoiceLineAccountId(sqlite, "sales")),
  } as never, "draft");
  assert.equal(getInvoice(businessId, userId, invoiceId)?.lines[0]?.salesAccountId, settings.sales);
});

// A party's currency is no longer typed in: it follows its latest document.
test("a document leaves the customer's currency alone, and credit limits are saved in minor units", async () => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const userId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, userId);
  const salesTax = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
  const usd = sqlite.prepare("SELECT code FROM currencies WHERE code = 'USD' AND is_active = 1").get();

  const customerId = createCustomer(businessId, userId, { name: "Currency Follow Customer", creditLimit: "50000", isActive: true });
  assert.equal(getCustomer(businessId, userId, customerId)?.defaultCurrencyCode, seeded.business.currency);
  assert.equal(getCustomer(businessId, userId, customerId)?.creditLimitMinor, 5_000_000);

  if (usd) {
    saveExchangeRate(businessId, userId, { currencyCode: "USD", rateDate: "2026-12-01", rateToBase: "3.672500", source: "Manual", sourceReference: "currency follow test" });
    const quoteId = saveSalesQuote(businessId, userId, {
      customerId, date: "2026-12-01", currencyCode: "USD",
      lines: [{ description: "Export work", quantity: "1", unitPrice: "100", discountType: "none", discountValue: "0", taxCodeId: salesTax }],
    } as never, "draft");
    assert.ok(quoteId);
    assert.equal(getCustomer(businessId, userId, customerId)?.defaultCurrencyCode, seeded.business.currency);
  }

  // Editing the customer without naming one keeps it.
  updateCustomer(businessId, userId, customerId, { name: "Currency Follow Customer LLC", creditLimit: "", isActive: true });
  assert.equal(getCustomer(businessId, userId, customerId)?.defaultCurrencyCode, seeded.business.currency);
  assert.equal(getCustomer(businessId, userId, customerId)?.creditLimitMinor, null);
});
