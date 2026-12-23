import assert from "node:assert/strict";
import test from "node:test";
import { getBusinessTodayIso } from "../../src/core/format";

// The start date (documents before it need no e-invoice; earlier posted ones
// from it on are listed, never sent), the check that runs after a customer or
// setting is saved, and the sidebar count.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveEInvoiceSettings, readEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { getEInvoiceDocumentBySource, JOB_SUBMIT } = await import("../../src/modules/einvoicing/outbox/document-service");
const { JOB_REFRESH } = await import("../../src/modules/einvoicing/outbox/job-kinds");
const { checkEInvoicesAgain, handleRefreshJob } = await import("../../src/modules/einvoicing/outbox/refresh");
const { countEInvoicesToDo } = await import("../../src/modules/einvoicing/einvoice-service");
const { notApplicable } = await import("../../src/modules/einvoicing/mapping/applicability");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const one = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).get(...params) as T;
const income = one<{ id: string }>("SELECT default_sales_account_id AS id FROM business_accounting_settings").id;
const vat = one<{ id: string }>("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales','both') AND is_active = 1 LIMIT 1").id;
sqlite.prepare("UPDATE business_profile SET legal_name = 'Northstar', company_registration_number = '1234567', address_line_1 = '1 SZR', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'").run();
const complete = { name: "Ready Buyer", trn: "100234567800003", countryCode: "AE", addressLine1: "22 Corniche", city: "Abu Dhabi", countrySubdivision: "abu_dhabi" };
const ready = createCustomer(b, u, complete as never);
const bare = createCustomer(b, u, { name: "Bare Buyer", countryCode: "AE" } as never);
const post = (customerId: string, date: string) => createInvoice(b, u, { customerId, invoiceDate: date, dueDate: date, currencyCode: "AED", lines: [{ description: "Service call", quantity: "1", unitPrice: "100", salesAccountId: income, taxCodeId: vat, discountType: "none", discountValue: "0" }] } as never, "post");
const settings = (extra: Record<string, unknown> = {}) => saveEInvoiceSettings(b, u, { enabled: true, aspEnvironment: "mock", submissionMode: "manual", legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "10", ...extra } as never);
const statusOf = (id: string) => getEInvoiceDocumentBySource(sqlite, "sales_invoice", id)?.status;
const pending = (kind: string) => one<{ n: number }>("SELECT COUNT(*) AS n FROM background_jobs WHERE kind = ? AND status = 'pending'", kind).n;
const today = getBusinessTodayIso();

const early = post(ready, "2026-10-01");
const middle = post(ready, "2026-11-10");
const middleBare = post(bare, "2026-11-12");

test("switching on without a start date lists nothing that was posted before", () => {
  settings();
  handleRefreshJob(sqlite, b);
  assert.deepEqual([early, middle, middleBare].map(statusOf), [undefined, undefined, undefined]);
});

test("a start date lists earlier posted invoices from it on, and never sends them, even in automatic mode", () => {
  settings({ startDate: "2026-11-01", submissionMode: "auto_on_post" });
  assert.equal(readEInvoiceSettings(sqlite).startDate, "2026-11-01");
  assert.equal(pending(JOB_REFRESH), 1, "saving queues the check");
  handleRefreshJob(sqlite, b);
  assert.deepEqual([early, middle, middleBare].map(statusOf), [undefined, "Ready", "NeedsData"]);
  assert.equal(pending(JOB_SUBMIT), 0);
  // A new invoice dated before the start needs none; one dated today is sent on posting.
  assert.equal(statusOf(post(ready, "2026-10-20")), "NotApplicable");
  assert.equal(statusOf(post(ready, today)), "Queued");
});

test("moving the start date takes documents in and out, and running again changes nothing", () => {
  settings({ startDate: "2026-11-11" });
  handleRefreshJob(sqlite, b);
  assert.deepEqual([early, middle, middleBare].map(statusOf), [undefined, "NotApplicable", "NeedsData"]);
  assert.match(getEInvoiceDocumentBySource(sqlite, "sales_invoice", middle)!.not_applicable_reason!, /^Dated before e-invoicing started/);
  settings({ startDate: "2026-09-01" });
  handleRefreshJob(sqlite, b);
  handleRefreshJob(sqlite, b);
  assert.deepEqual([early, middle].map(statusOf), ["Ready", "Ready"]);
  assert.throws(() => settings({ startDate: "2026-02-31" }), /valid date/);
});

test("clearing the start date brings documents back; one that may be at the provider is left alone", () => {
  settings({ startDate: "2026-12-01" });
  handleRefreshJob(sqlite, b);
  assert.equal(statusOf(middle), "NotApplicable");
  settings({ startDate: "" });
  handleRefreshJob(sqlite, b);
  assert.equal(statusOf(middle), "Ready");
  sqlite.prepare("UPDATE einvoice_documents SET attempt_count = 1 WHERE source_id = ?").run(middle);
  const payload = getEInvoiceDocumentBySource(sqlite, "sales_invoice", middle)!.payload_hash;
  settings({ startDate: "2026-12-01" });
  handleRefreshJob(sqlite, b);
  assert.equal(statusOf(middle), "Ready");
  assert.equal(getEInvoiceDocumentBySource(sqlite, "sales_invoice", middle)!.payload_hash, payload);
  sqlite.prepare("UPDATE einvoice_documents SET attempt_count = 0 WHERE source_id = ?").run(middle);
  settings({ startDate: "2026-09-01" });
  handleRefreshJob(sqlite, b);
});

test("a long list is checked over several passes, each document once, and a new save starts it over", () => {
  settings({ startDate: "2026-09-01" });
  const job = () => one<{ id: string; payload_json: string }>("SELECT id, payload_json FROM background_jobs WHERE kind = ? AND status = 'pending'", JOB_REFRESH);
  for (let index = 0; index < 3; index += 1) post(bare, "2026-11-15");
  const realNow = Date.now;
  let clock = realNow();
  Date.now = () => (clock += 600);
  let passes = 0;
  try {
    for (;;) {
      passes += 1;
      try {
        handleRefreshJob(sqlite, b, { id: job().id, payload: JSON.parse(job().payload_json) });
        break;
      } catch (error) {
        assert.equal((error as Error).name, "JobDeferred");
        assert.ok(passes < 20, "it ends");
      }
    }
  } finally {
    Date.now = realNow;
  }
  assert.ok(passes > 2, `${passes} passes`);
  assert.match(job().payload_json, /after/);
  updateCustomer(b, u, bare, { name: "Bare Buyer", countryCode: "AE", phone: "+97140000000" } as never);
  assert.equal(job().payload_json, "{}");
});

test("saving the customer checks its waiting e-invoices again, without sending them", () => {
  sqlite.prepare("UPDATE background_jobs SET status = 'done' WHERE kind = ?").run(JOB_REFRESH);
  const before = countEInvoicesToDo(b, u);
  updateCustomer(b, u, bare, { ...complete, name: "Bare Buyer", trn: "100345678900003" } as never);
  assert.equal(pending(JOB_REFRESH), 1);
  handleRefreshJob(sqlite, b);
  assert.equal(statusOf(middleBare), "Ready");
  assert.equal(countEInvoicesToDo(b, u), before, "ready to send still counts as something to do");
  sqlite.prepare("UPDATE background_jobs SET status = 'done' WHERE kind = ?").run(JOB_REFRESH);
  sqlite.prepare("UPDATE einvoice_documents SET status = 'NotApplicable' WHERE status = 'NeedsData'").run();
  checkEInvoicesAgain(b, u);
  assert.equal(pending(JOB_REFRESH), 0, "nothing is waiting for details");
});

test("an individual who is not VAT registered needs no e-invoice; an unregistered company gets one", () => {
  const why = (type: string | null, vatRegistered: boolean) => notApplicable(
    { buyer: { partyKind: "business", address: { countryCode: "AE" }, endpoint: null }, currency: "AED", fx: null, seller: { legalRegistration: type ? { id: "1", type, authority: null } : null } } as never,
    { sellerVatRegistered: vatRegistered, transactionFlagsJson: null, lineVatCategories: [], buyerSameTaxGroup: false } as never,
  );
  assert.equal(why("EID", false)?.code, "individual");
  assert.match(why("PAS", false)!.reason, /individual who is not VAT registered/);
  assert.equal(why("TL", false), null, "a licensed business is e-invoiced from 1 Jul 2027, registered for VAT or not");
  assert.equal(why(null, false), null);
  assert.equal(why("EID", true), null, "a registered individual is a Taxable Person");
});

test("switched off: no count, and nothing is listed", () => {
  settings({ enabled: false, aspEnvironment: "disabled" });
  assert.equal(countEInvoicesToDo(b, u), 0);
  assert.doesNotThrow(() => handleRefreshJob(sqlite, b));
});
