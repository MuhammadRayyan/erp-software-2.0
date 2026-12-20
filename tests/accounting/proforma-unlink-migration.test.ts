import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Business schema v83 (proformas_unlinked_from_payments): a pro forma is just a
// document (owner rule 2026-12-19). Receipts and supplier payments that named
// one before let go of it; nothing else about them, and no ledger or ageing
// figure, changes. No invoice or credit note row is touched.
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-proforma-unlink-")),
  BETTER_AUTH_SECRET: "proforma-unlink-migration-test-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateBusinessDatabase, migrateProformasUnlinkedFromPayments } = await import("../../src/core/db/business-migrations");
const { BUSINESS_BASELINE_VERSION } = await import("../../src/core/db/business-baseline.generated");
const { getTrialBalance } = await import("../../src/modules/reports/report-service");
const { getReceivablesAging, getPayablesAging } = await import("../../src/modules/reports/aging-service");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createSupplier } = await import("../../src/modules/suppliers/supplier-service");
const si = await import("../../src/modules/sales-invoices/invoice-service");
const rc = await import("../../src/modules/receipts/receipt-service");
const sp = await import("../../src/modules/supplier-payments/supplier-payment-service");
const spf = await import("../../src/modules/sales-proformas/proforma-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const ppf = await import("../../src/modules/purchase-proformas/proforma-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const settings = sqlite.prepare("SELECT default_sales_account_id AS sales, default_bank_account_id AS bank FROM business_accounting_settings WHERE id = 'default'").get() as { sales: string; bank: string };
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE rate_basis_points = 500 AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").get() as { id: string }).id;
const PVAT5 = "tax-uae-vat-5-purchases";
const id = (value: unknown) => (typeof value === "string" ? value : (value as { id: string }).id);
const customerId = createCustomer(b, u, { name: "Unlink Client LLC" });
const supplierId = id(createSupplier(b, u, { name: "Unlink Supplier LLC" } as never));
const line = (unitPrice: string, taxCodeId = vat5) => ({ description: "Works", quantity: "1", unitPrice, discountType: "none", discountValue: "0", taxCodeId });
const usd = { currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: "2035-03-01", exchangeRateSource: "Manual" };
const asOf = "2035-12-31";
saveExchangeRate(b, u, { currencyCode: "USD", rateDate: "2035-03-01", rateToBase: "3.672500", source: "Manual", sourceReference: "v83 test" });

const snapshot = () => ({
  trial: getTrialBalance(b, u),
  ar: getReceivablesAging(b, u, asOf),
  ap: getPayablesAging(b, u, asOf),
  invoices: sqlite.prepare("SELECT * FROM sales_invoices ORDER BY id").all(),
  creditNotes: sqlite.prepare("SELECT * FROM sales_credit_notes ORDER BY id").all(),
  allocations: sqlite.prepare("SELECT * FROM receipt_allocations ORDER BY id").all(),
  journals: sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all(),
  proformas: sqlite.prepare("SELECT * FROM sales_proformas ORDER BY id").all(),
  supplierProformas: sqlite.prepare("SELECT * FROM purchase_proformas ORDER BY id").all(),
});
/** Every receipt and supplier payment column but the pro forma link. */
const without = (rows: unknown[], column: string) => (rows as Record<string, unknown>[]).map((row) => Object.fromEntries(Object.entries(row).filter(([key]) => key !== column)));
const payments = () => ({
  receipts: without(sqlite.prepare("SELECT * FROM receipts ORDER BY id").all(), "sales_proforma_id"),
  supplierPayments: without(sqlite.prepare("SELECT * FROM supplier_payments ORDER BY id").all(), "purchase_proforma_id"),
});
const tagged = () => sqlite.prepare(`SELECT 'receipt' AS kind, id, sales_proforma_id AS proforma FROM receipts WHERE sales_proforma_id IS NOT NULL
  UNION ALL SELECT 'payment', id, purchase_proforma_id FROM supplier_payments WHERE purchase_proforma_id IS NOT NULL ORDER BY 1, 2`).all();

test("v83: receipts and supplier payments let go of their pro formas; ledger, ageing and invoices are unchanged; a second run does nothing", () => {
  // Pro formas: an issued one, a cancelled one, a USD one; a supplier pro forma.
  const issued = id(spf.saveSalesProforma(b, u, { customerId, date: "2035-03-01", requestMode: "percentage", requestValue: "40", lines: [line("1000")] } as never, "issue"));
  const cancelled = id(spf.saveSalesProforma(b, u, { customerId, date: "2035-03-01", lines: [line("300")] } as never, "issue"));
  const dollars = id(spf.saveSalesProforma(b, u, { customerId, date: "2035-03-01", ...usd, lines: [line("500")] } as never, "issue"));
  const supplierProforma = id(ppf.savePurchaseProforma(b, u, { supplierId, date: "2035-03-01", lines: [line("800", PVAT5)] } as never, "issue"));

  // Receipts as v77–v82 recorded them (tagged below, as the old code did): one partly applied to a tax invoice.
  const partly = id(rc.createReceipt(b, u, { customerId, date: "2035-03-02", bankAccountId: settings.bank, amount: "420.00" }));
  const invoiceId = si.createInvoice(b, u, { customerId, invoiceDate: "2035-03-05", dueDate: "2035-04-05", lines: [{ description: "Works", quantity: "1", unitPrice: "200", salesAccountId: settings.sales, taxCodeId: vat5 }] }, "post");
  rc.applyReceiptCredit(b, u, { receiptId: partly, invoiceId, amount: "100.00" });
  const forCancelled = id(rc.createReceipt(b, u, { customerId, date: "2035-03-02", bankAccountId: settings.bank, amount: "315.00" }));
  const foreign = id(rc.createReceipt(b, u, { customerId, date: "2035-03-01", bankAccountId: settings.bank, amount: "200.00", ...usd } as never));
  const voided = id(rc.createReceipt(b, u, { customerId, date: "2035-03-02", bankAccountId: settings.bank, amount: "10.00" }));
  rc.voidReceipt(b, u, voided);
  const untouched = id(rc.createReceipt(b, u, { customerId, date: "2035-03-03", bankAccountId: settings.bank, amount: "5.00" }));
  const payment = id(sp.createSupplierPayment(b, u, { supplierId, date: "2035-03-02", bankAccountId: settings.bank, amount: "840.00", currencyCode: "AED" }));
  const tagReceipt = sqlite.prepare("UPDATE receipts SET sales_proforma_id = ? WHERE id = ?");
  tagReceipt.run(issued, partly);
  tagReceipt.run(cancelled, forCancelled);
  tagReceipt.run(dollars, foreign);
  tagReceipt.run(issued, voided);
  sqlite.prepare("UPDATE supplier_payments SET purchase_proforma_id = ? WHERE id = ?").run(supplierProforma, payment);
  spf.cancelSalesProforma(b, u, cancelled);
  assert.equal(tagged().length, 5);

  // Back to v82, then migrate.
  sqlite.prepare("DELETE FROM schema_migrations WHERE version >= 83").run();
  const before = snapshot();
  const paymentsBefore = payments();
  migrateBusinessDatabase(sqlite, "v82 business");
  assert.equal((sqlite.prepare("SELECT MAX(version) AS v FROM schema_migrations").get() as { v: number }).v, BUSINESS_BASELINE_VERSION);
  assert.equal(BUSINESS_BASELINE_VERSION, 83);

  assert.deepEqual(tagged(), [], "no receipt or payment names a pro forma");
  // Every dropped link is kept in data_migration_log.
  const logged = sqlite.prepare("SELECT entity_type AS type, field, dropped_value AS proforma FROM data_migration_log WHERE migration_version = 83").all() as { type: string; field: string; proforma: string }[];
  assert.ok(logged.length > 0 && logged.every((row) => row.proforma), "each cleared link is logged with its pro forma");
  assert.ok(logged.some((row) => row.type === "receipt" && row.field === "sales_proforma_id"));
  assert.ok(logged.some((row) => row.type === "supplier_payment" && row.field === "purchase_proforma_id"));
  const loggedCount = logged.length;
  assert.deepEqual(payments(), paymentsBefore, "nothing else about them changed");
  assert.deepEqual(snapshot(), before, "trial balance, AR/AP ageing, invoices, credit notes, allocations, journals and pro formas unchanged");
  assert.ok((sqlite.prepare("SELECT id FROM receipts WHERE id = ?").get(untouched)), "an untagged receipt is still there");
  // The partly applied receipt keeps its allocation and its unallocated rest as the customer's credit.
  const credit = rc.getCustomerUnallocatedCredit(b, u, customerId).find((row) => row.receiptId === partly);
  assert.equal(credit?.unallocatedAmountMinor, 32_000);

  // Now the pro formas can be deleted without touching any receipt.
  spf.deleteSalesProforma(b, u, cancelled);
  assert.deepEqual(payments(), paymentsBefore);

  // Running it again changes nothing.
  const again = { ...snapshot(), ...payments() };
  migrateProformasUnlinkedFromPayments(sqlite);
  assert.deepEqual({ ...snapshot(), ...payments() }, again);
  assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM data_migration_log WHERE migration_version = 83").get() as { n: number }).n, loggedCount, "and logs nothing more");
});
