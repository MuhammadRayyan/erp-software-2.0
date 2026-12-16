import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import test from "node:test";

// While the platform admin has switched the e-invoicing module off for an
// account, its businesses still build (freeze) the e-invoice at posting exactly
// as before, but validate and submit nothing in the background: those jobs wait
// unclaimed (no attempt counted) and documents keep their status. Switching the
// module back on lets the next pass send everything, from the snapshot taken at
// posting. Polling keeps running. Other accounts are not affected.

process.env.ERP_EINVOICE_VALIDATION = "inline";

const { getSystemDb, getSystemSqlite } = await import("../../src/core/db/system");
const { users, authAccounts } = await import("../../src/core/db/system-schema");
const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { moduleKeys } = await import("../../src/core/permissions/permissions");
const Runner = await import("../../src/core/jobs/runner");
const Queue = await import("../../src/core/jobs/job-queue");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { createAccount } = await import("../../src/modules/accounting/services/account-service");
const { createInvoice, updateInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { eInvoicingAllowedForAccount } = await import("../../src/modules/einvoicing/account-module");
const Outbox = await import("../../src/modules/einvoicing/outbox/document-service");
const { handleSubmitJob, handleValidateJob } = await import("../../src/modules/einvoicing/outbox/processor");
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
  const customer = {
    name: "Gulf Buyer", trn: "100234567800003", countryCode: "AE",
    addressLine1: "22 Corniche Road", city: "Abu Dhabi", countrySubdivision: "abu_dhabi",
    legalRegistrationIdentifier: "CN-1234567", legalRegistrationType: "TL", legalRegistrationAuthority: "Abu Dhabi DED",
  };
  const customerId = createCustomer(businessId, userId, customer as never);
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
    editCustomer: (changes: Record<string, unknown>) => updateCustomer(businessId, userId, customerId, { ...customer, ...changes } as never),
    doc: (sourceId: string) => Outbox.getEInvoiceDocumentBySource(sqlite, "sales_invoice", sourceId),
    jobs: (dedupeKey: string) => sqlite.prepare("SELECT kind, status, attempts, run_at, last_error FROM background_jobs WHERE dedupe_key = ? ORDER BY created_at").all(dedupeKey) as
      { kind: string; status: string; attempts: number; run_at: string; last_error: string | null }[],
    transmissions: () => (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_mock_transmissions").get() as { n: number }).n,
    submissions: () => (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_submissions").get() as { n: number }).n,
    transmittedHashes: (uuid: string) => (sqlite.prepare("SELECT payload_hash FROM einvoice_mock_transmissions WHERE document_uuid = ?").all(uuid) as { payload_hash: string }[]).map((row) => row.payload_hash),
    sendActivity: () => (sqlite.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action IN ('einvoice_submitted', 'einvoice_accepted', 'einvoice_rejected', 'einvoice_failed', 'einvoice_validation_failed', 'einvoice_upgraded')").get() as { n: number }).n,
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

test("module off: the e-invoice is frozen at posting as usual, nothing is validated or sent, jobs keep their attempts; back on: sent from that snapshot", async () => {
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
  const sendActivityBefore = A.sendActivity();

  // Posting builds and freezes the e-invoice exactly as with the module on.
  const posted = A.post("104.00");
  const frozen = A.doc(posted)!;
  assert.equal(frozen.status, "Queued", "built and queued at posting, as normal in automatic mode");
  assert.ok(frozen.payload_hash && frozen.xml_payload && frozen.canonical_json);
  assert.match(frozen.xml_payload!, /22 Corniche Road/);
  assert.deepEqual(A.jobs(frozen.id).map((j) => [j.kind, j.status, j.attempts]).sort(),
    [[Outbox.JOB_SUBMIT, "pending", 0], [Outbox.JOB_VALIDATE, "pending", 0]].sort(), "its validate and submit jobs wait");
  assert.deepEqual(A.jobs(`sales_invoice:${posted}`), [], "no separate build job");
  const builtLog = A.sqlite.prepare("SELECT user_id FROM activity_logs WHERE action = 'einvoice_built' AND entity_id = ?").get(posted) as { user_id: string };
  assert.equal(builtLog.user_id, ownerA, "built by the person who posted, as normal");

  // Customer master data edited while held does not reach the frozen e-invoice.
  A.editCustomer({ name: "Gulf Buyer Renamed", addressLine1: "99 Changed Street" });

  // An amendment through the normal path rebuilds a document that never left the app (as always).
  const readyHash = A.doc(ready)!.payload_hash;
  A.amend(ready, "113.00");
  assert.notEqual(A.doc(ready)!.payload_hash, readyHash, "the amendment rebuilds as normal");
  assert.equal(A.doc(ready)!.status, "Queued", "and, in automatic mode, queues it");
  assert.match(A.doc(ready)!.xml_payload!, /99 Changed Street/, "the amendment takes the customer as it is now");

  // As always, a queued invoice is locked until its submission is cancelled.
  assert.throws(() => voidInvoice(businessA, ownerA, posted), /queued for e-invoice submission/);
  // One posted in manual mode (Ready) may still be voided; it is never sent.
  A.sqlite.prepare("UPDATE business_einvoice_settings SET submission_mode = 'manual'").run();
  const voided = A.post("105.00");
  A.sqlite.prepare("UPDATE business_einvoice_settings SET submission_mode = 'auto_on_post'").run();
  assert.equal(A.doc(voided)?.status, "Ready");
  voidInvoice(businessA, ownerA, voided);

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
  assert.equal(A.doc(queued)!.status, "Queued", "queued stays queued");
  assert.equal(A.doc(failed)!.status, "Failed", "failed stays failed");
  assert.equal(A.doc(failed)!.attempt_count, failedDocBefore.attempt_count);
  assert.equal(A.doc(failed)!.last_error, failedDocBefore.last_error);
  assert.deepEqual(A.jobs(failedDocBefore.id).find((j) => j.kind === Outbox.JOB_SUBMIT), failedJobBefore, "the failed job is untouched: no attempt counted");
  assert.deepEqual(A.jobs(A.doc(queued)!.id).find((j) => j.kind === Outbox.JOB_SUBMIT), queuedJobBefore, "the queued job is untouched");
  assert.ok(A.jobs(frozen.id).every((j) => j.status === "pending" && j.attempts === 0), "the posted document's jobs were not claimed");
  assert.deepEqual(A.doc(posted), frozen, "the posted document is untouched while held");
  assert.deepEqual(A.doc(sent), sentBefore, "the accepted document is untouched");
  assert.ok(Queue.nextDueAt(A.sqlite), "the held jobs are still queued");
  assert.equal(A.sendActivity(), sendActivityBefore, "no validation or sending activity while held");

  // ---- Back on: the next periodic scan finds the held work without any kick.
  setModules(ownerA, null);
  await pass({ scan: true, rounds: 10 });

  const after = A.doc(posted)!;
  assert.equal(after.status, "Accepted", "the document posted while off is sent");
  assert.equal(after.payload_hash, frozen.payload_hash, "sent as frozen at posting");
  assert.equal(after.canonical_json, frozen.canonical_json);
  assert.equal(after.xml_payload, frozen.xml_payload);
  assert.doesNotMatch(after.xml_payload!, /99 Changed Street|Gulf Buyer Renamed/, "the customer edit made during the hold is not in it");
  assert.deepEqual(A.transmittedHashes(after.uuid), [frozen.payload_hash], "the provider received the frozen payload");
  assert.equal(A.doc(queued)!.status, "Accepted");
  assert.equal(A.doc(failed)!.status, "Accepted", "the failed document is retried");
  assert.equal(A.doc(ready)!.status, "Accepted", "the amended document is sent");
  assert.notEqual(A.doc(voided)?.status, "Accepted", "a document voided while off is not sent");
  assert.deepEqual(A.transmittedHashes(A.doc(voided)?.uuid ?? ""), []);
  assert.deepEqual(A.doc(sent), sentBefore, "the accepted document is still untouched");
  assert.equal(Queue.nextDueAt(A.sqlite), null, "nothing left waiting");
});

test("race: module switched off between claim and run defers validate and submit without spending an attempt", async () => {
  setModules(ownerA, null);
  A.settings();
  const id = A.post("106.00");
  const doc = A.doc(id)!;
  assert.equal(doc.status, "Queued");
  const transmissions = A.transmissions();

  // The runner sees the module on when it claims; it goes off before the handler runs.
  type JobContext = Parameters<import("../../src/core/jobs/runner").JobHandler>[0];
  const switchOffThen = (run: (ctx: JobContext) => Promise<void>) => async (ctx: JobContext) => {
    setModules(ownerA, withoutEInvoicing);
    await run(ctx);
  };
  Runner.registerJobHandler(Outbox.JOB_VALIDATE, switchOffThen(({ sqlite, businessId, job }) => handleValidateJob(sqlite, businessId, job.payload as { documentId: string })));
  Runner.registerJobHandler(Outbox.JOB_SUBMIT, switchOffThen(({ sqlite, businessId, job }) => handleSubmitJob(sqlite, businessId, { ...job, payload: job.payload as { documentId: string } })));
  try {
    const startedAt = new Date().toISOString();
    Runner.noteJobEnqueued(businessA);
    await pass({ rounds: 1 });
    const jobs = A.jobs(doc.id);
    assert.deepEqual(jobs.map((j) => j.kind).sort(), [Outbox.JOB_SUBMIT, Outbox.JOB_VALIDATE].sort(), "both jobs were claimed and ran");
    for (const job of jobs) {
      assert.equal(job.status, "pending", `${job.kind} is back to pending, not failed`);
      assert.equal(job.attempts, 0, `${job.kind} did not spend an attempt`);
      assert.ok(job.run_at > startedAt, `${job.kind} is due again shortly`);
      assert.equal(job.last_error, null);
    }
    assert.equal(A.doc(id)!.status, "Queued");
    assert.equal(A.doc(id)!.attempt_count, 0);
    assert.equal(A.doc(id)!.payload_hash, doc.payload_hash);
    assert.equal(A.transmissions(), transmissions, "nothing was sent");
  } finally {
    registerEInvoiceJobHandlers();
  }

  // Called directly the backstops say why; a deferred retry keeps the attempts it already had.
  await assert.rejects(handleValidateJob(A.sqlite, businessA, { documentId: doc.id }), (error) => Queue.isJobDeferred(error) && /switched off/.test((error as Error).message));
  await assert.rejects(handleSubmitJob(A.sqlite, businessA, { attempts: 1, maxAttempts: 8, payload: { documentId: doc.id } }), (error) => Queue.isJobDeferred(error));
  const retryId = Queue.enqueueJob(A.sqlite, { kind: "test.defer", payload: {} });
  A.sqlite.prepare("UPDATE background_jobs SET status = 'failed', attempts = 2, last_error = 'provider down' WHERE id = ?").run(retryId);
  const [claimed] = Queue.claimDueJobs(A.sqlite, "w", { kinds: ["test.defer"] });
  assert.equal(claimed.attempts, 3);
  Queue.deferJob(A.sqlite, claimed, "w", 60_000);
  const deferred = A.sqlite.prepare("SELECT status, attempts, last_error, lease_owner FROM background_jobs WHERE id = ?").get(retryId);
  assert.deepEqual({ ...(deferred as object) }, { status: "pending", attempts: 2, last_error: "provider down", lease_owner: null });
  A.sqlite.prepare("DELETE FROM background_jobs WHERE id = ?").run(retryId);

  // Back on: once due, it validates and sends as normal.
  setModules(ownerA, null);
  A.sqlite.prepare("UPDATE background_jobs SET run_at = ? WHERE dedupe_key = ?").run(new Date(Date.now() - 1000).toISOString(), doc.id);
  Runner.noteJobEnqueued(businessA);
  await pass();
  assert.equal(A.doc(id)!.status, "Accepted");
  assert.deepEqual(A.transmittedHashes(doc.uuid), [doc.payload_hash]);
});

test("module off with e-invoicing disabled in the business: postings build and queue nothing", () => {
  setModules(ownerA, null);
  A.settings({ enabled: false, aspEnvironment: "disabled" });
  setModules(ownerA, withoutEInvoicing);
  const id = A.post("50.00");
  assert.equal(A.doc(id), undefined);
  assert.deepEqual(A.jobs(`sales_invoice:${id}`), []);
  setModules(ownerA, null);
});
