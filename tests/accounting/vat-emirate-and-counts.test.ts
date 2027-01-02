import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// The VAT return counts documents, not their lines; sales without an emirate
// have a row of their own, and get the emirate of the VAT details once it is
// known. What has an emirate, or is in a finalized return, stays as it is.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-vat-emirate-")), BETTER_AUTH_SECRET: "vat-emirate-test-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { addDaysIso } = await import("../../src/core/dates");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const { getTaxSettings, updateTaxSettings } = await import("../../src/modules/tax/tax-settings-service");
const { getBusinessProfile, updateBusinessProfile } = await import("../../src/modules/business-profile/business-profile-service");
const V = await import("../../src/modules/tax/vat-period-service");
const { getVatTransactionDetail, getVatWorkingPaper, NO_EMIRATE } = await import("../../src/modules/tax/vat-report-service");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

let made = 0;
/** A business that sold before it said where: not registered at first, so nothing asked for the emirate. */
function books() {
  const b = createBusiness({ name: `Emirate ${++made} LLC`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 0, default_supply_emirate = NULL").run();
  const customerId = createCustomer(b, u, { name: "Palm Trading", countryCode: "AE" } as never) as unknown as string;
  const sell = (date: string, prices: string[], id?: string) => {
    const input = { customerId, invoiceDate: date, taxDate: date, dueDate: addDaysIso(date, 30), lines: prices.map((price, index) => ({ description: `Sold ${index + 1}`, quantity: "1", unitPrice: price, taxCodeId: "tax-uae-vat-5", projectId: "", salesAccountId: "acct-sales-4000" })) } as never;
    return id ? (invoices.updateInvoice(b, u, id, input, "post"), id) : invoices.createInvoice(b, u, input, "post") as unknown as string;
  };
  const settings = (emirate: string) => updateTaxSettings(b, u, { vatRegistered: true, trn: "100000000000003", vatRegistrationEffectiveDate: "", vatDeregistrationDate: "", defaultSupplyEmirate: emirate } as never);
  const period = (name: string, startDate: string, endDate: string) => V.createVatPeriod(b, u, { periodReference: name, startDate, endDate, filingDueDate: addDaysIso(endDate, 28) }) as unknown as string;
  const emirateOf = (id: string) => sqlite.prepare("SELECT DISTINCT supply_emirate FROM tax_entries WHERE source_id = ? OR source_id LIKE ? || ':%'").pluck().all(id, id);
  return { b, sqlite, sell, settings, period, emirateOf };
}

test("the return counts documents: three lines are one invoice, and so is one edited twice", () => {
  const { b, sell, settings, period } = books();
  settings("dubai");
  const p = period("Q3", "2026-07-01", "2026-09-30");
  const first = sell("2026-07-10", ["100.00", "200.00", "300.00"]);
  sell("2026-07-11", ["50.00"]);
  sell("2026-07-10", ["100.00", "200.00", "350.00"], first);
  sell("2026-07-10", ["100.00", "200.00", "400.00"], first);
  const paper = getVatWorkingPaper(b, u, p);
  assert.equal(paper.buckets.standard_sales.count, 2);
  assert.equal(paper.buckets.standard_sales.netMinor, 75_000);
  assert.equal(paper.emirateBreakdown.find((row) => row.emirate === "dubai")!.count, 2);
  assert.equal(paper.noEmirate, null, "nothing is without an emirate");
  assert.equal(paper.reconciliation.outputDifferenceMinor, 0);
});

test("sales without an emirate have their own row, and it closes the gap to the total", () => {
  const { b, sell, sqlite, period } = books();
  const p = period("Q3", "2026-07-01", "2026-09-30");
  sell("2026-07-10", ["100.00", "200.00"]);
  sqlite.prepare("UPDATE business_tax_settings SET default_supply_emirate = 'dubai'").run();
  sell("2026-07-12", ["1000.00"]);
  const paper = getVatWorkingPaper(b, u, p);
  assert.deepEqual(paper.noEmirate, { netMinor: 30_000, vatMinor: 1_500, count: 1 });
  const sum = paper.emirateBreakdown.reduce((total, row) => total + row.netMinor, 0) + paper.noEmirate!.netMinor;
  assert.equal(sum, paper.buckets.standard_sales.netMinor);
  assert.equal(getVatTransactionDetail(b, u, { periodId: p, emirate: NO_EMIRATE }).length, 2);
  assert.equal(getVatTransactionDetail(b, u, { periodId: p, emirate: "dubai" }).length, 1);
});

test("the emirate of the VAT details fills in the sales that have none, and settles their review", () => {
  const { b, sqlite, sell, settings, period, emirateOf } = books();
  const p = period("Q3", "2026-07-01", "2026-09-30");
  const plain = sell("2026-07-10", ["100.00", "200.00"]);
  const edited = sell("2026-07-11", ["100.00"]);
  sell("2026-07-11", ["150.00"], edited);
  assert.equal(getVatWorkingPaper(b, u, p).reviewCount > 0, true);
  settings("sharjah");
  assert.deepEqual(emirateOf(plain), ["sharjah"]);
  assert.deepEqual(emirateOf(edited), ["sharjah"], "with the version before the edit, so that it still cancels in one place");
  const paper = getVatWorkingPaper(b, u, p);
  assert.equal(paper.noEmirate, null);
  assert.equal(paper.reviewCount, 0);
  assert.equal(paper.emirateBreakdown.find((row) => row.emirate === "sharjah")!.netMinor, 45_000);
  assert.equal(sqlite.prepare("SELECT supply_emirate FROM sales_invoices WHERE id = ?").pluck().get(plain), "sharjah");
  assert.match(sqlite.prepare("SELECT summary FROM activity_logs WHERE entity_type = 'tax_settings' ORDER BY created_at DESC, rowid DESC LIMIT 1").pluck().get() as string, /Sharjah filled in on .+, .+/);
  V.finalizeVatPeriod(b, u, p);
});

test("a move to another emirate changes new sales only", () => {
  const { sell, settings, emirateOf } = books();
  settings("dubai");
  const before = sell("2026-07-10", ["100.00"]);
  settings("ajman");
  assert.deepEqual(emirateOf(before), ["dubai"]);
  assert.deepEqual(emirateOf(sell("2026-07-20", ["100.00"])), ["ajman"]);
});

test("a finalized return is not touched; reopened, its sales are filled in at the next save", () => {
  const { b, sqlite, sell, settings, period, emirateOf } = books();
  const old = sell("2026-04-10", ["100.00"]), open = sell("2026-07-10", ["100.00"]);
  const p = period("Q2", "2026-04-01", "2026-06-30");
  // Finalized by an earlier version of the app, which didn't ask.
  sqlite.prepare("DELETE FROM vat_data_review").run();
  V.finalizeVatPeriod(b, u, p);
  settings("dubai");
  assert.deepEqual(emirateOf(old), [null]);
  assert.deepEqual(emirateOf(open), ["dubai"]);
  V.reopenVatPeriod(b, u, p, { reason: "Emirate missing" });
  settings("dubai");
  assert.deepEqual(emirateOf(old), ["dubai"]);
});

test("an invoice sent as an e-invoice stays locked: only its VAT rows learn the emirate", () => {
  const { sqlite, sell, settings, emirateOf } = books();
  const sent = sell("2026-07-10", ["100.00"]);
  const columns = (sqlite.pragma("table_info(einvoice_documents)") as { name: string; notnull: number; dflt_value: unknown; type: string }[]);
  sqlite.prepare("DELETE FROM einvoice_documents WHERE source_id = ?").run(sent);
  const values: Record<string, unknown> = Object.fromEntries(columns.filter((column) => column.notnull && column.dflt_value === null).map((column) => [column.name, /INT/i.test(column.type) ? 0 : `x-${column.name}`]));
  Object.assign(values, { id: "sent-1", source_type: "sales_invoice", source_id: sent, status: "Accepted" });
  sqlite.pragma("ignore_check_constraints = ON");
  sqlite.prepare(`INSERT INTO einvoice_documents (${Object.keys(values).join(", ")}) VALUES (${Object.keys(values).map((name) => `@${name}`).join(", ")})`).run(values);
  sqlite.pragma("ignore_check_constraints = OFF");
  settings("dubai");
  assert.deepEqual(emirateOf(sent), ["dubai"]);
  assert.equal(sqlite.prepare("SELECT supply_emirate FROM sales_invoices WHERE id = ?").pluck().get(sent), null);
});

test("an address in an emirate fills an empty VAT emirate, and the sales with it", () => {
  const { b, sell, emirateOf } = books();
  const id = sell("2026-07-10", ["100.00"]);
  const profile = getBusinessProfile(b, u) as unknown as Record<string, unknown>;
  updateBusinessProfile(b, u, { ...Object.fromEntries(Object.entries(profile).map(([key, value]) => [key, value ?? ""])), stateOrEmirate: "Fujairah", version: undefined } as never);
  assert.equal(getTaxSettings(b, u).defaultSupplyEmirate, "fujairah");
  assert.deepEqual(emirateOf(id), ["fujairah"]);
});
