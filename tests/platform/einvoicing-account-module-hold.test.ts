import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// While the platform admin has switched the e-invoicing module off for an
// account, its businesses build and submit nothing in the background: postings
// queue a held build job, queued, failed and submitted documents keep their
// status and their jobs wait unclaimed (no attempt counted). Switching the
// module back on lets the next pass build and send everything. Other accounts
// are not affected.

process.env.ERP_EINVOICE_VALIDATION = "inline";

const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users, authAccounts } = await import("../../src/core/db/system-schema");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { moduleKeys } = await import("../../src/core/permissions/permissions");
const Runner = await import("../../src/core/jobs/runner");
const Queue = await import("../../src/core/jobs/job-queue");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { createAccount } = await import("../../src/modules/accounting/services/account-service");
const { createInvoice, updateInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { eInvoicingAllowedForAccount } = await import("../../src/modules/einvoicing/account-module");
const Outbox = await import("../../src/modules/einvoicing/outbox/document-service");
const { handleSubmitJob } = await import("../../src/modules/einvoicing/outbox/processor");
const { registerEInvoiceJobHandlers } = await import("../../src/modules/einvoicing/outbox/jobs");

registerEInvoiceJobHandlers();

function seedOwner(label: string, options: { superAdmin?: boolean } = {}) {
  const id = `${label}-${randomUUID().slice(0, 8)}`;
  const now = new Date();
  getSystemDb().insert(users).values({
    id, name: label, email: `${id}@hold.test`, emailVerified: true, createdAt: now, updatedAt: now,
    isSuperAdmin: Boolean(options.superAdmin), status: "active", maxBusinesses: 10, maxUsers: 20, isTenantAdmin: true,
  }).run();
  getSystemDb().insert(authAccounts).values({ id: randomUUID(), accountId: id, providerId: "credential", userId: id, password: "hashed", createdAt: now, updatedAt: now }).run();
  return id;
}

const setModules = (ownerId: string, modules: string[] | null) =>
  getSystemSqlite().prepare(`UPDATE "user" SET allowed_modules_json = ? WHERE id = ?`).run(modules ? JSON.stringify(modules) : null, ownerId);
const withoutEInvoicing = moduleKeys.filter((key) => key !== "einvoicing");

/** A business ready to issue e-invoices to the mock provider, in automatic mode. */
function prepare(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const salesAccount = (sqlite.prepare("SELECT default_sales_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  const vat5 = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'standard' AND direction IN ('sales', 'both') AND is_active = 1 ORDER BY rate_basis_points DESC LIMIT 1").get() as { id: string }).id;
  const existingBank = sqlite.prepare("SELECT id FROM bank_accounts WHERE is_active = 1 LIMIT 1").get() as { id: string } | undefined;
  const bank = existingBank?.id ?? saveBankAccount(businessId, userId, {
    name: "Main bank", accountCode: "BANK1", bankName: "Test Bank", accountNumberMasked: "", currencyCode: "AED",
    ledgerAccountId: createAccount(businessId, userId, { name: "Main bank ledger", type: "asset", subtype: "bank" }), isCashAccount: false, isActive: true,
  } as never);
  sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456' WHERE id = ?").run(bank);
  sqlite.prepare(`UPDATE business_profile SET legal_name = 'Hold Test Services LLC', company_registration_number = '112345678900003',
    address_line_1 = '1 Sheikh Zayed Road', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'`).run();
  sqlite.prepare("UPDATE business_tax_settings SET trn = COALESCE(trn, '100234567800003'), vat_registered = 1 WHERE id = 'default'").run();
  const customerId = createCustomer(businessId, userId, {
    name: "Gulf Buyer", trn: "100234567800003", countryCode: "AE",
    addressLine1: "22 Corniche Road", city: "Abu Dhabi", countrySubdivision: "abu_dhabi",
    legalRegistrationIdentifier: "CN-1234567", legalRegistrationType: "TL", legalRegistrationAuthority: "Abu Dhabi DED",
  } as never);
  const input = (price: string) => ({
    customerId, invoiceDate: "2026-11-20", dueDate: "2026-12-20", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    paymentMeansCode: "30", paymentBankAccountId: bank, supplyEmirate: "dubai",
    lines: [{ description: "Service", quantity: "1", unitPrice: price, salesAccountId: salesAccount, taxCodeId: vat5, itemId: "", discountType: "none", discountValue: "0" }],
  }) as never;
  const settings = (overrides: Record<string, unknown> = {}) => saveEInvoiceSettings(businessId, userId, {
    enabled: true, aspEnvironment: "mock", submissionMode: "auto_on_post", mockScenario: "accepted",
    legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "30", defaultPaymentBankAccountId: bank, ...overrides,
  } as never);
  settings();
  return {
    sqlite,
    settings,
    post: (price: string) => createInvoice(businessId, userId, input(price), "post"),
    amend: (id: string, price: string) => updateInvoice(businessId, userId, id, input(price), "post"),
    doc: (sourceId: string) => Outbox.getEInvoiceDocumentBySource(sqlite, "sales_invoice", sourceId),
    jobs: (dedupeKey: string) => sqlite.prepare("SELECT kind, status, attempts, run_at, last_error FROM background_jobs WHERE dedupe_key = ? ORDER BY created_at").all(dedupeKey) as
      { kind: string; status: string; attempts: number; run_at: string; last_error: string | null }[],
    transmissions: () => (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_mock_transmissions").get() as { n: number }).n,
    submissions: () => (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_submissions").get() as { n: number }).n,
  };
}

const seeded = await seedDemoData();
const ownerA = seeded.admin.id;
const businessA = seeded.business.id;
const ownerB = seedOwner("other-owner");
const businessB = createBusiness({ name: "Other Account LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, ownerB).id;
const A = prepare(businessA, ownerA);
const B = prepare(businessB, ownerB);

/** Runner passes as the background timer makes them; `scan` forces the periodic rescan (no kick needed). */
async function pass(options: { rounds?: number; scan?: boolean } = {}) {
  for (let round = 0; round < (options.rounds ?? 6); round++) {
    await Runner.runBackgroundTick(Date.now() + (options.scan ? 11 * 60_000 : 1000));
    options.scan = false;
  }
}
const kick = () => { Runner.noteJobEnqueued(businessA); Runner.noteJobEnqueued(businessB); };

test("helper: module off only for an account whose owner lacks it; platform admins and ownerless businesses count as on", () => {
  assert.equal(seeded.admin.isSuperAdmin, false, "the demo owner is an ordinary account owner");
  assert.equal(eInvoicingAllowedForAccount(businessA), true);
  setModules(ownerA, withoutEInvoicing);
  assert.equal(eInvoicingAllowedForAccount(businessA), false);
  assert.equal(eInvoicingAllowedForAccount(businessB), true, "another account is unaffected");
  setModules(ownerA, null);
  assert.equal(eInvoicingAllowedForAccount(businessA), true);

  const admin = seedOwner("platform-admin", { superAdmin: true });
  const adminBusiness = createBusiness({ name: "Admin Own LLC", country: "AE", currency: "AED", financialYearStartMonth: 1 }, admin).id;
  setModules(admin, withoutEInvoicing);
  assert.equal(eInvoicingAllowedForAccount(adminBusiness), true, "a platform admin's own business");
  getSystemSqlite().prepare("UPDATE businesses SET owner_user_id = NULL WHERE id = ?").run(adminBusiness);
  assert.equal(eInvoicingAllowedForAccount(adminBusiness), true, "a business without an owner");
  assert.equal(eInvoicingAllowedForAccount("no-such-business"), true);
});

test("module off: nothing is built or submitted, jobs are held (not failed); back on: everything is built and sent", async () => {
  // Before: an accepted document, a queued one, a failed one and a manual-mode Ready one.
  const sent = A.post("100.00");
  kick();
  await pass();
  assert.equal(A.doc(sent)?.status, "Accepted");
  const sentBefore = A.doc(sent)!;

  A.settings({ mockScenario: "transport_error" });
  const failed = A.post("102.00");
  kick();
  await pass({ rounds: 1 });
  assert.equal(A.doc(failed)?.status, "Failed");
  A.settings({ mockScenario: "accepted" });

  // Not run before the switch-off: these wait in the queue.
  const queued = A.post("101.00");
  assert.equal(A.doc(queued)?.status, "Queued");
  A.settings({ submissionMode: "manual" });
  const ready = A.post("103.00");
  assert.equal(A.doc(ready)?.status, "Ready");
  A.settings();

  // ---- The platform admin switches e-invoicing off for account A.
  setModules(ownerA, withoutEInvoicing);
  const transmissions = A.transmissions();
  const submissions = A.submissions();
  const activityBefore = (A.sqlite.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action LIKE 'einvoice_%'").get() as { n: number }).n;

  const posted = A.post("104.00");
  assert.equal(A.doc(posted), undefined, "posting builds nothing");
  assert.deepEqual(A.jobs(`sales_invoice:${posted}`).map((j) => [j.kind, j.status, j.attempts]), [[Outbox.JOB_BUILD, "pending", 0]], "a build job waits for the module");

  const readyHash = A.doc(ready)!.payload_hash;
  A.amend(ready, "113.00");
  assert.equal(A.doc(ready)!.payload_hash, readyHash, "an amendment does not rebuild while off");
  assert.equal(A.doc(ready)!.status, "Ready");

  const voided = A.post("105.00");
  voidInvoice(businessA, ownerA, voided);
  assert.equal(A.doc(voided), undefined);

  // The failed document's retry falls due while off; the queued one is due already.
  A.sqlite.prepare("UPDATE background_jobs SET run_at = ? WHERE dedupe_key = ?").run(new Date(Date.now() - 1000).toISOString(), A.doc(failed)!.id);
  const failedDocBefore = A.doc(failed)!;
  const failedJobBefore = A.jobs(failedDocBefore.id).find((j) => j.kind === Outbox.JOB_SUBMIT)!;
  assert.equal(failedJobBefore.status, "failed");
  const queuedJobBefore = A.jobs(A.doc(queued)!.id).find((j) => j.kind === Outbox.JOB_SUBMIT)!;
  assert.equal(queuedJobBefore.status, "pending");

  // Account B keeps working meanwhile.
  const other = B.post("200.00");
  kick();
  await pass({ scan: true });
  assert.equal(B.doc(other)?.status, "Accepted", "another account is unaffected");

  assert.equal(A.transmissions(), transmissions, "nothing reached the provider");
  assert.equal(A.submissions(), submissions, "no submission attempt was recorded");
  assert.equal(A.doc(posted), undefined);
  assert.equal(A.doc(queued)!.status, "Queued", "queued stays queued");
  assert.equal(A.doc(failed)!.status, "Failed", "failed stays failed");
  assert.equal(A.doc(failed)!.attempt_count, failedDocBefore.attempt_count);
  assert.equal(A.doc(failed)!.last_error, failedDocBefore.last_error);
  assert.deepEqual(A.jobs(failedDocBefore.id).find((j) => j.kind === Outbox.JOB_SUBMIT), failedJobBefore, "the failed job is untouched: no attempt counted");
  assert.deepEqual(A.jobs(A.doc(queued)!.id).find((j) => j.kind === Outbox.JOB_SUBMIT), queuedJobBefore, "the queued job is untouched");
  assert.equal(A.jobs(`sales_invoice:${posted}`)[0].attempts, 0);
  assert.deepEqual(A.doc(sent), sentBefore, "the accepted document is untouched");
  assert.ok(Queue.nextDueAt(A.sqlite), "the held jobs are still queued");
  assert.equal((A.sqlite.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action LIKE 'einvoice_%'").get() as { n: number }).n, activityBefore, "no e-invoice activity while held");

  // A submit job that was claimed just before the switch-off does not send.
  await assert.rejects(handleSubmitJob(A.sqlite, businessA, { attempts: 1, maxAttempts: 8, payload: { documentId: A.doc(queued)!.id } }), /switched off/);
  assert.equal(A.doc(queued)!.status, "Queued");
  assert.equal(A.transmissions(), transmissions);

  // ---- Back on: the next periodic scan finds the held work without any kick.
  setModules(ownerA, null);
  await pass({ scan: true, rounds: 10 });

  const built = A.doc(posted);
  assert.equal(built?.status, "Accepted", "the document posted while off is built and sent");
  assert.equal(A.doc(queued)!.status, "Accepted");
  assert.equal(A.doc(failed)!.status, "Accepted", "the failed document is retried");
  assert.equal(A.doc(ready)!.status, "Accepted", "the amended document is rebuilt and, in automatic mode, sent");
  assert.notEqual(A.doc(ready)!.payload_hash, readyHash, "rebuilt from the amended invoice");
  assert.equal(A.doc(voided), undefined, "a document voided while off gets no e-invoice");
  assert.deepEqual(A.doc(sent), sentBefore, "the accepted document is still untouched");
  assert.equal(A.jobs(`sales_invoice:${posted}`)[0].status, "done");
  const builtLog = A.sqlite.prepare("SELECT user_id FROM activity_logs WHERE action = 'einvoice_built' AND entity_id = ?").get(posted) as { user_id: string };
  assert.equal(builtLog.user_id, Outbox.SYSTEM_ACTOR.userId, "built in the background by the e-invoicing actor");
  assert.equal(Queue.nextDueAt(A.sqlite), null, "nothing left waiting");
});

test("module off with e-invoicing disabled in the business: postings queue nothing", () => {
  setModules(ownerA, null);
  A.settings({ enabled: false, aspEnvironment: "disabled" });
  setModules(ownerA, withoutEInvoicing);
  const id = A.post("50.00");
  assert.equal(A.doc(id), undefined);
  assert.deepEqual(A.jobs(`sales_invoice:${id}`), [], "no build job for a business that does not e-invoice");
  setModules(ownerA, null);
});
