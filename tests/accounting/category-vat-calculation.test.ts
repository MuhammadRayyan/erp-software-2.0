import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import Database from "better-sqlite3";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-category-vat-")),
  BETTER_AUTH_SECRET: "category-vat-test-secret",
  NODE_ENV: "test",
});

const { businessMigrations } = await import("../../src/core/db/business-migrations");
const { runMigrations } = await import("../../src/core/db/migrations/runner");
const { calculateLines, totalsForLines, calculationVersionFor } = await import("../../src/modules/accounting/services/document-line-calculator");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice, updateInvoice, getInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");

const sqlite = new Database(":memory:");
runMigrations(sqlite, { label: "calc", migrations: businessMigrations });
const account = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' LIMIT 1").get() as { id: string }).id;
const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
const zero = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
const config = (amountsIncludeTax: boolean, calculationVersion: number) => ({ accountTypeFilter: "income" as const, taxDirection: "sales" as const, supportItems: false, accountFieldOnLine: "salesAccountId" as const, amountsIncludeTax, calculationVersion });
// 30 lines of 0.10 at 5%: each line's VAT 0.005 rounds to 0.01, so per-line rounding gives 0.30
// while the category VAT is 3.00 x 5% = 0.15 — outside the PINT AE ±0.02 tolerance.
const thirtyLines = Array.from({ length: 30 }, (_, i) => ({ description: `L${i}`, quantity: "1", unitPrice: "0.10", salesAccountId: account, taxCodeId: vat5 }));

test("version 1 rounds VAT per line; version 2 computes it once per category", () => {
  const v1 = totalsForLines(calculateLines(sqlite, thirtyLines, 2, config(false, 1)));
  assert.equal(v1.taxMinor, 30);
  const lines = calculateLines(sqlite, thirtyLines, 2, config(false, 2));
  const v2 = totalsForLines(lines);
  assert.equal(v2.subtotalMinor, 300);
  assert.equal(v2.taxMinor, 15, "round(3.00 x 5%) = 0.15");
  assert.equal(v2.totalMinor, 315);
  assert.equal(lines.filter((l) => l.taxAmountMinor === 1).length, 15, "the 15 fils are spread over 15 lines");
  for (const line of lines) assert.equal(line.grossAmountMinor, line.netAmountMinor + line.taxAmountMinor);
});

test("version 2 groups by category and rate; zero-rated lines carry no VAT", () => {
  const mixed = [...thirtyLines, { description: "Z", quantity: "3", unitPrice: "10.00", salesAccountId: account, taxCodeId: zero }];
  const totals = totalsForLines(calculateLines(sqlite, mixed, 2, config(false, 2)));
  assert.equal(totals.subtotalMinor, 3300);
  assert.equal(totals.taxMinor, 15);
});

test("version 2 keeps the agreed gross of tax-inclusive lines", () => {
  const inclusive = Array.from({ length: 30 }, (_, i) => ({ description: `G${i}`, quantity: "1", unitPrice: "0.11", salesAccountId: account, taxCodeId: vat5 }));
  const lines = calculateLines(sqlite, inclusive, 2, config(true, 2));
  const totals = totalsForLines(lines);
  assert.equal(totals.totalMinor, 330, "30 x 0.11 gross is unchanged");
  assert.equal(totals.taxMinor, 16, "330 - round(330 / 1.05) = 330 - 314");
  assert.equal(totals.subtotalMinor, 314);
  for (const line of lines) assert.equal(line.grossAmountMinor, 11);
});

test("documents keep their calculation version once issued", () => {
  assert.equal(calculationVersionFor(undefined), 2);
  assert.equal(calculationVersionFor({ documentStatus: "draft", calculationVersion: 1 }), 2, "a draft moves to the current method");
  assert.equal(calculationVersionFor({ documentStatus: "posted", calculationVersion: 1 }), 1);
  assert.equal(calculationVersionFor({ documentStatus: "posted", calculationVersion: 2 }), 2);
});

test("invoices: new ones use category VAT; an amended legacy invoice keeps per-line VAT; recode reallocates", async () => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const adminId = seeded.admin.id;
  const db = getBusinessDb(businessId, adminId).sqlite;
  const salesAccount = (db.prepare("SELECT default_sales_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  const tax = (db.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND rate_basis_points = 500 AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
  const zeroRated = (db.prepare("SELECT id FROM tax_codes WHERE vat_category = 'zero_rated' AND direction IN ('sales', 'both') LIMIT 1").get() as { id: string }).id;
  const customerId = createCustomer(businessId, adminId, { name: "Category VAT Customer", trn: "100123456700003", countryCode: "AE" });
  const input = (extra = "") => ({
    customerId, invoiceDate: "2026-11-20", dueDate: "2026-12-20", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false, notes: extra,
    lines: Array.from({ length: 30 }, (_, i) => ({ description: `L${i}`, quantity: "1", unitPrice: "0.10", salesAccountId: salesAccount, taxCodeId: tax })),
  }) as never;
  const header = (id: string) => db.prepare("SELECT tax_minor, calculation_version FROM sales_invoices WHERE id = ?").get(id) as { tax_minor: number; calculation_version: number };

  const fresh = createInvoice(businessId, adminId, input(), "post");
  assert.deepEqual(header(fresh), { tax_minor: 15, calculation_version: 2 });

  // A posted invoice from before v49 keeps per-line rounding when amended.
  const legacy = createInvoice(businessId, adminId, input(), "post");
  db.prepare("UPDATE sales_invoices SET calculation_version = 1 WHERE id = ?").run(legacy);
  updateInvoice(businessId, adminId, legacy, input("amended"), "post");
  assert.deepEqual(header(legacy), { tax_minor: 30, calculation_version: 1 });

  // A legacy draft moves to the current method when saved.
  const draft = createInvoice(businessId, adminId, input(), "draft");
  db.prepare("UPDATE sales_invoices SET calculation_version = 1 WHERE id = ?").run(draft);
  updateInvoice(businessId, adminId, draft, input("edited"), "draft");
  assert.deepEqual(header(draft), { tax_minor: 15, calculation_version: 2 });

  // Find & Recode on a version 2 invoice re-allocates the category VAT.
  const lines = getInvoice(businessId, adminId, fresh)!.lines;
  recodeSelectedLines(businessId, adminId, { lines: lines.slice(0, 10).map((l) => ({ lineId: l.id, sourceType: "sales_invoice", sourceId: fresh })), action: { type: "taxCode", targetTaxCodeId: zeroRated } });
  assert.equal(header(fresh).tax_minor, 10, "20 lines x 0.10 = 2.00 at 5% = 0.10");
  const vat = db.prepare("SELECT COALESCE(SUM(vat_amount_minor), 0) AS v FROM tax_entries WHERE source_type = 'sales_invoice' AND source_id = ?").get(fresh) as { v: number };
  assert.equal(vat.v, 10, "VAT rows follow the reallocated lines");
});

test("form previews match the server calculator line for line", async () => {
  const { computeDocumentTotals } = await import("../../src/components/documents/document-calculations");
  const taxOptions = (sqlite.prepare("SELECT id, name, rate_basis_points AS rateBasisPoints, vat_category AS vatCategory FROM tax_codes WHERE direction IN ('sales', 'both') AND vat_category IN ('standard', 'zero_rated', 'exempt', 'out_of_scope', 'reverse_charge')").all() as { id: string; name: string; rateBasisPoints: number; vatCategory: string }[]);
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  for (let run = 0; run < 60; run++) {
    const inclusive = random() < 0.4;
    const lines = Array.from({ length: 1 + Math.floor(random() * 40) }, (_, i) => ({
      description: `R${i}`,
      quantity: (random() * 20 + 0.5).toFixed(random() < 0.5 ? 0 : 3),
      unitPrice: (random() * 900).toFixed(2),
      discountType: random() < 0.3 ? "percentage" : "none",
      discountValue: (random() * 20).toFixed(2),
      salesAccountId: account,
      taxCodeId: taxOptions[Math.floor(random() * taxOptions.length)].id,
    }));
    const server = calculateLines(sqlite, lines, 2, config(inclusive, 2));
    const client = computeDocumentTotals(lines, taxOptions, 2, inclusive);
    assert.deepEqual(client.previews.map((p) => [p.netMinor, p.taxMinor, p.grossMinor]), server.map((l) => [l.netAmountMinor, l.taxAmountMinor, l.grossAmountMinor]), `run ${run}`);
  }
});
