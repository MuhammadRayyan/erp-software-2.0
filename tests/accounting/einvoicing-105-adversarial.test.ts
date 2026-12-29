import { createHash } from "node:crypto";
import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { LINE_DESCRIPTION_MAX } from "@/modules/documents/line-limits";

// PINT AE 1.0.5 upgrade, field mapping and adversarial cases through the real
// posting path (calculator → snapshot → XML → official Schematron → outbox →
// mock provider). Schematron assertions run when the 1.0.5 artefacts are
// fetched (node scripts/einvoicing/fetch-pint-artefacts.mjs).
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-einv-105-")),
  BETTER_AUTH_SECRET: "einvoicing-105-adversarial-test-secret",
  NODE_ENV: "test",
  ERP_EINVOICE_VALIDATION: "inline",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migratePintAe105 } = await import("../../src/core/db/business-migrations");
const { claimDueJobs, completeJob, failJob } = await import("../../src/core/jobs/job-queue");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const invoices = await import("../../src/modules/sales-invoices/invoice-service");
const reissue = await import("../support/reissue");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { createCustomFieldDefinition } = await import("../../src/modules/custom-fields/custom-field-service");
const { printedBankDetails } = await import("../../src/modules/document-templates/bank-details");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { sanitizeRestoredEInvoicing } = await import("../../src/modules/einvoicing/restore-sanitizer");
const docs = await import("../../src/modules/einvoicing/outbox/document-service");
const { handleSubmitJob, handlePollJob, handleValidateJob } = await import("../../src/modules/einvoicing/outbox/processor");
const service = await import("../../src/modules/einvoicing/einvoice-service");
const { generateXml } = await import("../../src/modules/einvoicing/pint-ae/registry");
const { validatePintAe, pintArtefactsAvailable } = await import("../../src/modules/einvoicing/pint-ae/validator");
const { SourceLockedError } = await import("../../src/modules/documents/source-mutability");

const HAS_105 = pintArtefactsAvailable("1.0.5");
const sha256 = (text: string) => createHash("sha256").update(text, "utf8").digest("hex");

/** Optional UBL 2.1 XSD check, as in the Phase 1 test: ERP_UBL_XSD_DIR holds maindoc/UBL-Invoice-2.1.xsd and xmllint is installed. */
const XSD_DIR = process.env.ERP_UBL_XSD_DIR;
const HAS_XSD = Boolean(XSD_DIR && existsSync(path.join(XSD_DIR, "maindoc", "UBL-Invoice-2.1.xsd")));

function assertValid(xml: string, label: string) {
  if (HAS_105) {
    const fatal = validatePintAe("1.0.5", xml).issues.filter((issue) => issue.flag === "fatal");
    assert.deepEqual(fatal.map((issue) => `${issue.ruleId}: ${issue.message}`), [], `${label}: official PINT AE 1.0.5 Schematron`);
  }
  if (HAS_XSD) {
    const schema = path.join(XSD_DIR!, "maindoc", xml.includes("<CreditNote") ? "UBL-CreditNote-2.1.xsd" : "UBL-Invoice-2.1.xsd");
    const result = spawnSync("xmllint", ["--noout", "--schema", schema, "-"], { input: xml, encoding: "utf8" });
    assert.equal(result.status, 0, `${label}: UBL 2.1 XSD\n${result.stderr}`);
  }
}

test("PINT AE 1.0.5: upgrade of existing e-invoices, field mapping, adversarial input, lifecycle and concurrency", async (t) => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const adminId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, adminId);
  const salesAccount = (sqlite.prepare("SELECT default_sales_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  const taxCode = (category: string) => (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = ? AND direction IN ('sales', 'both') AND is_active = 1 ORDER BY rate_basis_points DESC LIMIT 1").get(category) as { id: string }).id;
  const vat5 = taxCode("standard");
  const zero = taxCode("zero_rated");
  const exempt = taxCode("exempt");
  const outOfScope = taxCode("out_of_scope");
  sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = 'DL8.46.2' WHERE id = ?").run(exempt);
  const bank = (sqlite.prepare("SELECT id FROM bank_accounts WHERE is_active = 1 AND is_cash_account = 0 LIMIT 1").get() as { id: string }).id;
  sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456', swift_bic = 'ABORAEADXXX' WHERE id = ?").run(bank);
  sqlite.prepare(`UPDATE business_profile SET legal_name = 'Adversarial Seller LLC', company_registration_number = 'TL-90210',
    address_line_1 = '9 Al Wasl Road', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'`).run();
  sqlite.prepare("UPDATE business_tax_settings SET trn = '100111222300003', vat_registered = 1").run();
  const unit = (sqlite.prepare("SELECT id FROM units_of_measure WHERE unece_code = 'H87' LIMIT 1").get() as { id: string } | undefined)?.id
    ?? (sqlite.prepare("SELECT id FROM units_of_measure WHERE is_default = 1").get() as { id: string }).id;
  const itemAccounts = sqlite.prepare("SELECT default_inventory_asset_account_id AS asset, default_cost_of_sales_account_id AS cogs FROM business_accounting_settings").get() as { asset: string; cogs: string };
  const item = (name: string, itemType: "G" | "S" | "B", codes: { hsCode?: string; serviceAccountingCode?: string } = {}) => saveInventoryItem(businessId, adminId, {
    name, sku: name.toUpperCase().replace(/\W+/g, "-").slice(0, 40), unitId: unit, itemType, hsCode: codes.hsCode ?? "", serviceAccountingCode: codes.serviceAccountingCode ?? "",
    salesAccountId: salesAccount, inventoryAssetAccountId: itemAccounts.asset, costOfSalesAccountId: itemAccounts.cogs, isActive: true,
  });
  const consulting = item("Consulting 105", "S");
  const customerInput = {
    name: "Gulf Buyer 105 LLC", trn: "100234567800003", countryCode: "AE", addressLine1: "22 Corniche Road", city: "Abu Dhabi", countrySubdivision: "abu_dhabi",
    legalRegistrationIdentifier: "CN-1234567", legalRegistrationType: "TL", legalRegistrationAuthority: "Abu Dhabi DED",
  };
  const customerId = createCustomer(businessId, adminId, customerInput as never);

  type Line = { description?: string; quantity?: string; unitPrice: string; taxCodeId?: string; itemId?: string; discountType?: "none" | "percentage" | "fixed"; discountValue?: string; customFields?: Record<string, string> };
  const invoiceInput = (lines: Line[], extra: Record<string, unknown> = {}) => ({
    customerId, invoiceDate: "2026-12-04", dueDate: "2027-01-03", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    paymentMeansCode: "30", paymentBankAccountId: bank, ...extra,
    lines: lines.map((line) => ({
      description: line.description ?? "Service", quantity: line.quantity ?? "1", unitPrice: line.unitPrice, salesAccountId: salesAccount,
      taxCodeId: line.taxCodeId ?? vat5, itemId: line.itemId ?? "", discountType: line.discountType ?? "none", discountValue: line.discountValue ?? "0",
      ...(line.customFields ? { customFields: line.customFields } : {}),
    })),
  }) as never;
  const post = (lines: Line[], extra: Record<string, unknown> = {}, headerCustomFields?: Record<string, string>) =>
    invoices.createInvoice(businessId, adminId, invoiceInput(lines, extra), "post", headerCustomFields as never);
  const doc = (sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") => docs.getEInvoiceDocumentBySource(sqlite, sourceType, sourceId)!;
  const errors = (row: { validation_json: string | null }) => docs.parseValidation(row.validation_json).readiness.filter((issue) => issue.severity === "error").map((issue) => issue.ruleId);
  const enable = (overrides: Record<string, unknown> = {}) => saveEInvoiceSettings(businessId, adminId, {
    enabled: true, aspEnvironment: "mock", submissionMode: "manual", mockScenario: "accepted",
    legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "30", defaultPaymentBankAccountId: bank, ...overrides,
  } as never);
  const disable = () => saveEInvoiceSettings(businessId, adminId, { enabled: false, aspEnvironment: "disabled", submissionMode: "manual" } as never);
  const transmissions = (uuid: string) => (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_mock_transmissions WHERE document_uuid = ?").get(uuid) as { n: number }).n;
  const attempts = (documentId: string) => (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_submissions WHERE document_id = ?").get(documentId) as { n: number }).n;

  async function drain(now = new Date(), rounds = 6) {
    for (let round = 0; round < rounds; round++) {
      const jobs = claimDueJobs(sqlite, "test-runner", { now, kinds: [docs.JOB_VALIDATE, docs.JOB_SUBMIT, docs.JOB_POLL] });
      if (!jobs.length) return;
      for (const job of jobs) {
        try {
          const payload = job.payload as { documentId: string };
          if (job.kind === docs.JOB_VALIDATE) await handleValidateJob(sqlite, businessId, payload, now);
          if (job.kind === docs.JOB_SUBMIT) await handleSubmitJob(sqlite, businessId, { ...job, payload }, now);
          if (job.kind === docs.JOB_POLL) await handlePollJob(sqlite, businessId, { ...job, payload }, now);
          completeJob(sqlite, job.id, "test-runner", now);
        } catch (error) {
          failJob(sqlite, job, "test-runner", error, now);
        }
      }
    }
  }
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

  /** Rewrites an unsent e-invoice as if it had been built by the 1.0.4 release (same snapshot, 1.0.4 XML, validation passed). */
  function asBuiltBy104(sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") {
    const row = doc(sourceId, sourceType);
    const canonical = { ...JSON.parse(row.canonical_json!), specificationVersion: "1.0.4" };
    const xml = generateXml(canonical, { allowRetired: true });
    const hash = sha256(xml);
    sqlite.prepare("UPDATE einvoice_documents SET specification_version = '1.0.4', canonical_json = ?, xml_payload = ?, payload_hash = ?, validation_json = ? WHERE id = ?")
      .run(JSON.stringify(canonical), xml, hash, JSON.stringify({ readiness: [], schematron: { status: "passed", specificationVersion: "1.0.4", payloadHash: hash, issues: [], checkedAt: new Date().toISOString() } }), row.id);
    return doc(sourceId, sourceType);
  }

  enable();

  // -------------------------------------------------------------------------
  await t.test("existing documents: unsent 1.0.4 e-invoices are regenerated as 1.0.5 from their snapshot; sent ones keep their XML", async () => {
    const ready = post([{ unitPrice: "100.00" }]);
    const queued = post([{ unitPrice: "101.00" }]);
    const needsData = post([{ unitPrice: "102.00", itemId: consulting, description: "Consulting without SAC" }]);
    const rejected = post([{ unitPrice: "103.00" }]);
    const failed = post([{ unitPrice: "104.00" }]);
    const submitted = post([{ unitPrice: "105.00" }]);
    const accepted = post([{ unitPrice: "106.00" }]);
    const held = post([{ unitPrice: "107.00" }]);
    await drain();
    for (const id of [ready, queued, needsData, rejected, failed, submitted, accepted, held]) asBuiltBy104(id);
    // States as a 1.0.4 build would have left them.
    docs.parseValidation(doc(needsData).validation_json);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'NeedsData', xml_payload = NULL, payload_hash = NULL, validation_json = ? WHERE id = ?")
      .run(JSON.stringify({ readiness: [{ ruleId: "LINE_SERVICE_CODE", field: "lines[0].item.serviceAccountingCode", severity: "error", message: "services need a SAC", specRules: ["ibr-185-ae"], fix: { target: "item" } }], schematron: null }), doc(needsData).id);
    service.submitEInvoice(businessId, adminId, doc(queued).id);
    // submitEInvoice upgrades synchronously, so put the queued one back to 1.0.4 to test the background path.
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready' WHERE id = ?").run(doc(queued).id);
    asBuiltBy104(queued);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Queued' WHERE id = ?").run(doc(queued).id);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Rejected', rejection_stage = 'provider' WHERE id = ?").run(doc(rejected).id);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Failed', attempt_count = 1, next_attempt_at = NULL, environment = 'mock' WHERE id = ?").run(doc(failed).id);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Submitted', provider_document_id = 'MOCK-OLD-S', environment = 'mock' WHERE id = ?").run(doc(submitted).id);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Accepted', provider_document_id = 'MOCK-OLD-A', environment = 'mock' WHERE id = ?").run(doc(accepted).id);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Held' WHERE id = ?").run(doc(held).id);
    const before = Object.fromEntries([ready, queued, needsData, rejected, failed, submitted, accepted, held].map((id) => [id, doc(id)]));
    assert.equal(service.getEInvoicePanel(businessId, adminId, "sales_invoice", ready).document?.staleSpecification, true);
    assert.equal(service.getEInvoicePanel(businessId, adminId, "sales_invoice", accepted).document?.staleSpecification, false, "a sent document is not stale: it stays 1.0.4");

    // Customer renamed after the 1.0.4 build: the upgrade must not pick it up (snapshot, not live data).
    updateCustomer(businessId, adminId, customerId, { ...customerInput, name: "Renamed After Posting LLC" } as never);
    sqlite.prepare("DELETE FROM background_jobs WHERE kind LIKE 'einvoice.%'").run();
    migratePintAe105(sqlite);
    const jobs = (sqlite.prepare("SELECT dedupe_key FROM background_jobs WHERE kind = 'einvoice.validate' AND status = 'pending'").all() as { dedupe_key: string }[]).map((row) => row.dedupe_key).sort();
    assert.deepEqual(jobs, [before[ready].id, before[queued].id, before[needsData].id, before[rejected].id].sort(), "v70 queues exactly the unsent documents");
    await drain();

    for (const id of [ready, needsData, rejected]) {
      const row = doc(id);
      assert.equal(row.specification_version, "1.0.5", id);
      assert.equal(row.status, "Ready", `${id}: ${errors(row).join(", ")}`);
      assert.equal(row.uuid, before[id].uuid, "the UUID is kept");
      assert.notEqual(row.payload_hash, before[id].payload_hash);
      assert.equal(docs.parseValidation(row.validation_json).schematron?.status, HAS_105 ? "passed" : "unavailable");
      assert.doesNotMatch(row.xml_payload!, /Renamed After Posting/, "regenerated from the frozen snapshot");
      assertValid(row.xml_payload!, `upgraded ${id}`);
    }
    // Queued: upgraded, validated and sent as 1.0.5.
    assert.equal(doc(queued).status, "Accepted");
    assert.equal(doc(queued).specification_version, "1.0.5");
    const sentHash = (sqlite.prepare("SELECT payload_hash FROM einvoice_mock_transmissions WHERE document_uuid = ?").get(doc(queued).uuid) as { payload_hash: string }).payload_hash;
    assert.equal(sentHash, doc(queued).payload_hash, "the provider received the 1.0.5 payload");
    // Sent, in flight or held: untouched.
    for (const id of [failed, submitted, accepted, held]) {
      assert.equal(doc(id).specification_version, "1.0.4", id);
      assert.equal(doc(id).payload_hash, before[id].payload_hash, id);
      assert.equal(doc(id).status, before[id].status, id);
    }
    // The database refuses to rewrite a sent payload, whatever the code does.
    for (const id of [submitted, accepted]) {
      assert.throws(() => sqlite.prepare("UPDATE einvoice_documents SET specification_version = '1.0.5' WHERE id = ?").run(doc(id).id), /cannot be changed/);
      assert.throws(() => sqlite.prepare("UPDATE einvoice_documents SET xml_payload = '<x/>' WHERE id = ?").run(doc(id).id), /cannot be changed/);
    }
    assert.equal(docs.upgradeStaleSpecification(sqlite, businessId, doc(accepted).id)?.specification_version, "1.0.4", "the upgrade refuses sent documents");
    // A failed attempt may have reached the provider: the retry resends the same 1.0.4 payload (same idempotency key).
    service.retryEInvoice(businessId, adminId, doc(failed).id);
    await drain(later(1));
    assert.equal(doc(failed).status, "Accepted");
    assert.equal(doc(failed).payload_hash, before[failed].payload_hash);
    assert.equal((sqlite.prepare("SELECT idempotency_key FROM einvoice_submissions WHERE document_id = ? ORDER BY attempt_number DESC").get(doc(failed).id) as { idempotency_key: string }).idempotency_key, `${before[failed].uuid}:${before[failed].payload_hash}`);
    // A held document is upgraded once released.
    service.releaseHeldEInvoice(businessId, adminId, doc(held).id);
    await drain();
    assert.equal(doc(held).specification_version, "1.0.5");
    assert.equal(doc(held).status, "Ready");
    // Every upgrade is in the activity log.
    const logged = (sqlite.prepare("SELECT COUNT(*) AS n FROM activity_logs WHERE action = 'einvoice_upgraded'").get() as { n: number }).n;
    assert.ok(logged >= 5, `upgrade activity entries: ${logged}`);
    updateCustomer(businessId, adminId, customerId, customerInput as never);
  });

  await t.test("a 1.0.4 document that may already be at the provider is never rebuilt; its cached validation is not re-run", async () => {
    const original = process.env.ERP_PINT_ARTEFACTS_DIR;
    const attempt = (documentId: string, environment: string, number = 1) => sqlite.prepare(`
      INSERT INTO einvoice_submissions (id, document_id, provider_key, provider_environment, attempt_number, status, submitted_at, created_at, idempotency_key, payload_hash)
      SELECT ?, id, 'mock', ?, ?, 'Failed', ?, ?, uuid || ':' || payload_hash, payload_hash FROM einvoice_documents WHERE id = ?
    `).run(`attempt-${documentId}-${number}`, environment, number, new Date().toISOString(), new Date().toISOString(), documentId);
    const fromFailed = post([{ unitPrice: "120.00" }]);
    const fromSubmitting = post([{ unitPrice: "121.00" }]);
    const resetAfterSwitch = post([{ unitPrice: "122.00" }]);
    const otherEnvironment = post([{ unitPrice: "123.00" }]);
    await drain();
    for (const id of [fromFailed, fromSubmitting, resetAfterSwitch, otherEnvironment]) asBuiltBy104(id);
    // Failed / Submitting with an attempt in this environment; restoring a backup holds both.
    attempt(doc(fromFailed).id, "mock");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Failed', attempt_count = 1, environment = 'mock' WHERE id = ?").run(doc(fromFailed).id);
    attempt(doc(fromSubmitting).id, "mock");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Submitting', attempt_count = 1, environment = 'mock' WHERE id = ?").run(doc(fromSubmitting).id);
    // Counter reset to 0 but an attempt row in this environment: still may be at the provider.
    attempt(doc(resetAfterSwitch).id, "mock");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready', attempt_count = 0, environment = 'mock' WHERE id = ?").run(doc(resetAfterSwitch).id);
    // The only attempt was made in another environment (sandbox): it never reached this provider.
    attempt(doc(otherEnvironment).id, "sandbox");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready', attempt_count = 0, environment = 'mock' WHERE id = ?").run(doc(otherEnvironment).id);
    const before = Object.fromEntries([fromFailed, fromSubmitting, resetAfterSwitch, otherEnvironment].map((id) => [id, doc(id)]));
    const checkedAt = (id: string) => docs.parseValidation(doc(id).validation_json).schematron?.checkedAt;
    const cachedCheck = checkedAt(fromFailed);

    assert.equal(service.getEInvoicePanel(businessId, adminId, "sales_invoice", resetAfterSwitch).document?.staleSpecification, false);
    assert.equal(service.getEInvoicePanel(businessId, adminId, "sales_invoice", otherEnvironment).document?.staleSpecification, true);
    assert.equal(docs.upgradeStaleSpecification(sqlite, businessId, doc(resetAfterSwitch).id)?.specification_version, "1.0.4");

    sanitizeRestoredEInvoicing(sqlite, businessId, new Set());
    assert.equal(doc(fromFailed).status, "Held");
    assert.equal(doc(fromSubmitting).status, "Held");
    enable();
    // The 1.0.4 artefacts are gone from this server: a cached "passed" must be trusted, not re-run.
    process.env.ERP_PINT_ARTEFACTS_DIR = mkdtempSync(path.join(tmpdir(), "no-pint-artefacts-"));
    try {
      for (const id of [fromFailed, fromSubmitting]) service.releaseHeldEInvoice(businessId, adminId, doc(id).id);
      await drain();
      for (const id of [fromFailed, fromSubmitting]) {
        assert.equal(doc(id).status, "Ready", id);
        assert.equal(doc(id).specification_version, "1.0.4", `${id}: released, not rebuilt`);
        assert.equal(doc(id).payload_hash, before[id].payload_hash, id);
      }
      // Sending reuses the stored payload, so the idempotency key matches the earlier attempt.
      for (const id of [fromFailed, resetAfterSwitch]) service.submitEInvoice(businessId, adminId, doc(id).id);
      await drain();
      for (const id of [fromFailed, resetAfterSwitch]) {
        assert.equal(doc(id).status, "Accepted", `${id}: ${doc(id).last_error}`);
        assert.equal(doc(id).specification_version, "1.0.4", id);
        const keys = (sqlite.prepare("SELECT DISTINCT idempotency_key AS k FROM einvoice_submissions WHERE document_id = ?").all(doc(id).id) as { k: string }[]).map((row) => row.k);
        assert.deepEqual(keys, [`${before[id].uuid}:${before[id].payload_hash}`], `${id}: one payload, one idempotency key`);
      }
      assert.equal(checkedAt(fromFailed), cachedCheck, "the cached 1.0.4 validation was not re-run");
      assert.equal(docs.parseValidation(doc(fromFailed).validation_json).schematron?.status, "passed");
    } finally {
      if (original === undefined) delete process.env.ERP_PINT_ARTEFACTS_DIR;
      else process.env.ERP_PINT_ARTEFACTS_DIR = original;
    }
    // An attempt in another environment does not count: that one is rebuilt as 1.0.5.
    await drain();
    service.submitEInvoice(businessId, adminId, doc(otherEnvironment).id);
    await drain();
    assert.equal(doc(otherEnvironment).specification_version, "1.0.5");
    assert.notEqual(doc(otherEnvironment).payload_hash, before[otherEnvironment].payload_hash);
  });

  await t.test("Send on a stale document upgrades it first; a snapshot that fails the new rules is never sent", async () => {
    const id = post([{ unitPrice: "110.00" }]);
    asBuiltBy104(id);
    service.submitEInvoice(businessId, adminId, doc(id).id);
    assert.equal(doc(id).status, "Queued");
    assert.equal(doc(id).specification_version, "1.0.5");
    await drain();
    assert.equal(doc(id).status, "Accepted");

    // A 1.0.4 snapshot of an out-of-scope invoice without a seller TRN passed 1.0.4 but fails ibr-177-ae.
    const outOfScopeDoc = post([{ unitPrice: "50.00", taxCodeId: exempt }]);
    const row = asBuiltBy104(outOfScopeDoc);
    const canonical = JSON.parse(row.canonical_json!);
    canonical.seller.trn = null;
    sqlite.prepare("UPDATE einvoice_documents SET canonical_json = ?, status = 'Queued' WHERE id = ?").run(JSON.stringify(canonical), row.id);
    sqlite.prepare("INSERT INTO background_jobs (id, kind, payload_json, dedupe_key, status, run_at, max_attempts, created_at, updated_at) VALUES ('stale-submit', ?, ?, ?, 'pending', ?, 8, ?, ?)")
      .run(docs.JOB_SUBMIT, JSON.stringify({ documentId: row.id }), row.id, new Date().toISOString(), new Date().toISOString(), new Date().toISOString());
    await drain();
    assert.equal(doc(outOfScopeDoc).status, "NeedsData");
    assert.ok(errors(doc(outOfScopeDoc)).includes("SELLER_TRN"));
    assert.equal(transmissions(row.uuid), 0, "never transmitted");
    assert.equal(attempts(row.id), 0);
  });

  // -------------------------------------------------------------------------
  await t.test("v70 data migration: CL becomes TL with a log entry; lock triggers cover terms, subject and the discount on the total", async () => {
    const clCustomer = createCustomer(businessId, adminId, { ...customerInput, name: "CL Buyer", legalRegistrationType: "TL" } as never);
    sqlite.prepare("UPDATE customers SET legal_registration_type = ' cl ' WHERE id = ?").run(clCustomer);
    const supplier = sqlite.prepare("SELECT id FROM suppliers LIMIT 1").get() as { id: string } | undefined;
    if (supplier) sqlite.prepare("UPDATE suppliers SET legal_registration_type = 'CL' WHERE id = ?").run(supplier.id);
    // Stored CL before the migration: the snapshot carries it and readiness refuses it.
    const beforeMigration = post([{ unitPrice: "10.00" }], { customerId: clCustomer });
    assert.ok(errors(doc(beforeMigration)).includes("BUYER_REGISTRATION_TYPE"));
    migratePintAe105(sqlite);
    assert.equal((sqlite.prepare("SELECT legal_registration_type AS t FROM customers WHERE id = ?").get(clCustomer) as { t: string }).t, "TL");
    const logged = sqlite.prepare("SELECT entity_type, kept_value, dropped_value FROM data_migration_log WHERE migration_version = 70 ORDER BY entity_type").all() as { entity_type: string; kept_value: string; dropped_value: string }[];
    assert.deepEqual(logged.find((entry) => entry.entity_type === "customer"), { entity_type: "customer", kept_value: "TL", dropped_value: " cl " });
    if (supplier) assert.ok(logged.some((entry) => entry.entity_type === "supplier"));
    assert.equal((sqlite.prepare("SELECT specification_version AS v FROM business_einvoice_settings").get() as { v: string }).v, "1.0.5");
    service.recheckEInvoice(businessId, adminId, "sales_invoice", beforeMigration);
    assert.equal(doc(beforeMigration).status, "Ready");
    // The migration is safe to run twice.
    migratePintAe105(sqlite);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM data_migration_log WHERE migration_version = 70 AND entity_type = 'customer'").get() as { n: number }).n, 1);

    const id = post([{ unitPrice: "200.00", discountType: "percentage", discountValue: "5" }], { subject: "Locked subject", terms: "Net 30", documentDiscountType: "fixed", documentDiscountValue: "10" });
    const ready = doc(id);
    // While Ready (unsent) direct edits are allowed; once sent they are refused by the database.
    sqlite.prepare("UPDATE sales_invoices SET notes = 'internal' WHERE id = ?").run(id);
    service.submitEInvoice(businessId, adminId, ready.id);
    await drain();
    assert.equal(doc(id).status, "Accepted");
    for (const [sql, label] of [
      ["UPDATE sales_invoices SET terms = 'Net 90' WHERE id = ?", "terms (IBT-020)"],
      ["UPDATE sales_invoices SET subject = 'Changed' WHERE id = ?", "subject (IBT-022)"],
      ["UPDATE sales_invoices SET document_discount_minor = 0 WHERE id = ?", "discount on the total (IBG-20)"],
      ["UPDATE sales_invoices SET document_discount_value = '0' WHERE id = ?", "discount value"],
      ["UPDATE sales_invoice_lines SET document_discount_net_minor = 0 WHERE invoice_id = ?", "line share of the discount"],
      ["UPDATE sales_invoices SET payment_bank_account_id = NULL WHERE id = ?", "payee account"],
    ] as const) {
      assert.throws(() => sqlite.prepare(sql).run(id), /submitted as an e-invoice/, label);
    }
    sqlite.prepare("UPDATE sales_invoices SET notes = 'internal note after sending' WHERE id = ?").run(id);
    sqlite.prepare("UPDATE sales_invoice_lines SET project_id = NULL WHERE invoice_id = ?").run(id);
  });

  // -------------------------------------------------------------------------
  await t.test("recent fields: subject → IBT-022, terms → IBT-020; content sections, notes and custom fields are not sent", async () => {
    const headerField = createCustomFieldDefinition(businessId, adminId, { entityType: "sales_invoice", name: "Portal PO 105", fieldType: "text" });
    const lineField = createCustomFieldDefinition(businessId, adminId, { entityType: "sales_invoice_line", name: "Serial 105", fieldType: "text" });
    const id = post([{ unitPrice: "300.00", description: "Website build", customFields: { [lineField]: "SERIAL-SECRET-9" } }], {
      subject: "Website & <portal> phase 2", terms: "Payment within 30 days of the invoice date.", notes: "INTERNAL-NOTE-SECRET",
      contentSections: [{ id: "s1", kind: "table", placement: "above", title: "Bill of quantities", columns: [{ id: "c1", label: "Item", width: null, align: "left" }], rows: [{ id: "r1", cells: ["BOQ-SECRET-CELL"] }], numberRows: false, totalRow: false, showOnPdf: true }],
    }, { [headerField]: "PORTAL-PO-SECRET" });
    const xml = doc(id).xml_payload!;
    assert.match(xml, /<cbc:Note>Website &amp; &lt;portal&gt; phase 2<\/cbc:Note>/);
    assert.match(xml, /<cac:PaymentTerms>\s*<cbc:Note>Payment within 30 days/);
    for (const secret of ["SERIAL-SECRET-9", "PORTAL-PO-SECRET", "BOQ-SECRET-CELL", "INTERNAL-NOTE-SECRET"]) assert.ok(!xml.includes(secret), `${secret} is not sent`);
    assertValid(xml, "subject and sections");

    // Duplicate: a new draft; its own e-invoice (new UUID) only once it is posted.
    const copy = invoices.duplicateInvoice(businessId, adminId, id);
    assert.equal(docs.getEInvoiceDocumentBySource(sqlite, "sales_invoice", copy), undefined);
    invoices.postInvoice(businessId, adminId, copy, "post");
    assert.notEqual(doc(copy).uuid, doc(id).uuid);
    const copyNumber = (sqlite.prepare("SELECT invoice_number AS n, draft_number AS d FROM sales_invoices WHERE id = ?").get(copy) as { n: string; d: string | null });
    assert.match(doc(copy).xml_payload!, new RegExp(`<cbc:ID>${copyNumber.n}</cbc:ID>`), "the fiscal number, not the draft reference");
    if (copyNumber.d) assert.ok(!doc(copy).xml_payload!.includes(copyNumber.d));
  });

  await t.test("payment means: the e-invoice names the same bank account as the PDF, with its SWIFT/BIC and the legal name", () => {
    const id = post([{ unitPrice: "75.00" }]);
    const xml = doc(id).xml_payload!;
    const printed = printedBankDetails(sqlite, "sales-invoice", id, "Adversarial Seller LLC")!;
    assert.match(xml, new RegExp(`<cbc:ID>${printed.iban!.replace(/\s+/g, "")}</cbc:ID>\\s*<cbc:Name>Adversarial Seller LLC</cbc:Name>\\s*<cac:FinancialInstitutionBranch>\\s*<cbc:ID>ABORAEADXXX</cbc:ID>`));
    assertValid(xml, "bank details");
    // No bank on the invoice and no default: the PDF falls back to the main bank account, and so does the e-invoice.
    const mainBank = sqlite.prepare("SELECT ba.id FROM bank_accounts ba JOIN business_accounting_settings s ON s.default_bank_account_id = ba.ledger_account_id WHERE ba.is_cash_account = 0 AND ba.is_active = 1").get() as { id: string } | undefined;
    enable({ defaultPaymentBankAccountId: "" });
    const fallback = post([{ unitPrice: "76.00" }], { paymentBankAccountId: "" });
    const fallbackPrinted = printedBankDetails(sqlite, "sales-invoice", fallback, "Adversarial Seller LLC");
    if (mainBank && fallbackPrinted?.iban) {
      assert.ok(doc(fallback).xml_payload!.includes(fallbackPrinted.iban.replace(/\s+/g, "")));
    } else {
      assert.ok(errors(doc(fallback)).includes("PAYMENT_ACCOUNT"), "no IBAN anywhere: the credit transfer has no account");
    }
    // A card payment carries no account.
    const card = post([{ unitPrice: "77.00" }], { paymentMeansCode: "54", paymentBankAccountId: "" });
    assert.doesNotMatch(doc(card).xml_payload!, /PayeeFinancialAccount/);
    enable();
  });

  // -------------------------------------------------------------------------
  await t.test("hostile text in names, addresses, descriptions, subject and terms", async () => {
    const hostile = createCustomer(businessId, adminId, {
      ...customerInput, trn: "100345678900003", name: "Al Noor & Sons <Trading> \"LLC\" ]]> \u0007 شركة 🚚",
      addressLine1: "Office\u0000 12, ​Tower\u001F", city: "  Dubai  ",
    } as never);
    const id = post([
      { description: "Line with NUL\u0000, BEL\u0007, ]]> & <b>bold</b> 'quotes' \"double\"", unitPrice: "10.00" },
      { description: "وصف عربي مع أرقام ١٢٣", unitPrice: "20.00" },
      { description: "Emoji 👩‍💻🚚 and zero​width‍join﻿", unitPrice: "30.00" },
      { description: "   leading and trailing spaces   ", unitPrice: "40.00" },
      { description: `${"x".repeat(299)}😀`.slice(0, 300), unitPrice: "50.00" },
    ], { customerId: hostile, subject: "Subject \u0001 with <tags> & ‮bidi‬", terms: `Terms\u0000 ${"😀".repeat(1500)}` });
    const row = doc(id);
    assert.equal(row.status, "Ready", errors(row).join(", "));
    assert.doesNotMatch(row.xml_payload!, /[\u0000-\u0008\u000B\u000C\u000E-\u001F]/);
    assert.match(row.xml_payload!, /Al Noor &amp; Sons &lt;Trading&gt; &quot;LLC&quot; \]\]&gt;/);
    assert.match(row.xml_payload!, /<cbc:CityName>Dubai<\/cbc:CityName>/, "trimmed");
    assert.match(row.xml_payload!, /<cbc:Description>leading and trailing spaces<\/cbc:Description>/);
    assertValid(row.xml_payload!, "hostile text");

    // A description longer than the form allows (imported or written directly) still produces a valid file.
    const line = sqlite.prepare("SELECT id FROM sales_invoice_lines WHERE invoice_id = ? ORDER BY position LIMIT 1").get(id) as { id: string };
    sqlite.prepare("UPDATE sales_invoice_lines SET description = ? WHERE id = ?").run(`Imported ${"long description ".repeat(150)}`, line.id);
    service.recheckEInvoice(businessId, adminId, "sales_invoice", id);
    assert.ok(doc(id).xml_payload!.length > 2000);
    assert.match(doc(id).xml_payload!, /<cbc:Name>Imported long description/);
    assertValid(doc(id).xml_payload!, "1,000+ character description");

    // A multi-line description at the form's limit: the first line names the item,
    // the whole text is the line description, and the file stays valid.
    const firstLine = "Tyre fitting package";
    const longMultiLine = `${firstLine}\n${"Balancing, alignment and disposal. ".repeat(60)}`.slice(0, LINE_DESCRIPTION_MAX);
    assert.equal(longMultiLine.length, LINE_DESCRIPTION_MAX);
    const multi = post([{ description: longMultiLine, unitPrice: "75.00" }]);
    assert.equal(doc(multi).status, "Ready", errors(doc(multi)).join(", "));
    assert.match(doc(multi).xml_payload!, new RegExp(`<cbc:Name>${firstLine}</cbc:Name>`));
    assert.match(doc(multi).xml_payload!, /<cbc:Description>Tyre fitting package\r?\nBalancing/);
    assertValid(doc(multi).xml_payload!, "2,000 character multi-line description");
    assert.throws(() => post([{ description: `${longMultiLine}x`, unitPrice: "75.00" }]), "one character over the limit is refused");

    // A name made only of invisible characters is missing data, not a name.
    const invisible = createCustomer(businessId, adminId, { ...customerInput, trn: "100456789000003", name: "​‌‍" } as never);
    const blank = post([{ unitPrice: "10.00" }], { customerId: invisible });
    assert.equal(doc(blank).status, "NeedsData");
    assert.ok(errors(doc(blank)).includes("BUYER_NAME"));
  });

  await t.test("numbers: large amounts, 4-decimal quantities, 100 lines, 100% line discount, line + total discounts, tax-inclusive, mixed categories; a zero total is refused", () => {
    const scenarios: [string, Line[], Record<string, unknown>?][] = [
      ["large quantity and price", [{ quantity: "10000", unitPrice: "99999999.99" }, { quantity: "0.0001", unitPrice: "0.01" }]],
      ["4-decimal quantities", [{ quantity: "1.2345", unitPrice: "19.99" }, { quantity: "0.0001", unitPrice: "1234567.89" }, { quantity: "347.5", unitPrice: "0.35" }]],
      ["100 lines rounding near 0.005", Array.from({ length: 100 }, (_, i) => ({ description: `Line ${i + 1}`, quantity: "1.0005", unitPrice: (0.05 + i * 0.1).toFixed(2), taxCodeId: [vat5, zero, exempt, outOfScope][i % 4] }))],
      ["100% line discount", [{ unitPrice: "100.00", discountType: "percentage", discountValue: "100" }, { unitPrice: "10.00" }]],
      ["line discounts plus a discount on the total over S, Z, E and O", [
        { quantity: "3", unitPrice: "105.00", discountType: "percentage", discountValue: "12.5" },
        { unitPrice: "250.00", taxCodeId: zero, discountType: "fixed", discountValue: "0.01" },
        { unitPrice: "300.00", taxCodeId: exempt },
        { unitPrice: "50.00", taxCodeId: outOfScope },
      ], { documentDiscountType: "percentage", documentDiscountValue: "33.33" }],
      ["tax-inclusive with both discounts", [
        { quantity: "1.75", unitPrice: "49.99", discountType: "fixed", discountValue: "2.00" },
        { quantity: "7", unitPrice: "3.33", taxCodeId: exempt },
      ], { amountsIncludeTax: true, documentDiscountType: "fixed", documentDiscountValue: "5.55" }],
      ["only exempt and out-of-scope (480) with a discount on the total", [{ unitPrice: "500.00", taxCodeId: exempt }, { unitPrice: "20.00", taxCodeId: outOfScope }], { documentDiscountType: "fixed", documentDiscountValue: "20" }],
    ];
    for (const [label, lines, extra] of scenarios) {
      const id = post(lines, extra);
      const row = doc(id);
      assert.equal(row.status, "Ready", `${label}: ${errors(row).join(", ")}`);
      assertValid(row.xml_payload!, label);
      if (label.startsWith("only exempt")) {
        assert.match(row.xml_payload!, /<cbc:InvoiceTypeCode>480</);
        assert.doesNotMatch(row.xml_payload!, /<cbc:ID>Z<\/cbc:ID>/, "no zero-rated category on a 480 (ibr-122-ae)");
      }
    }
    // A zero-total invoice cannot be posted (no journal), so it never gets an e-invoice; the generator
    // itself handles a zero total (unit test "numbers at the edges").
    const before = (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_documents").get() as { n: number }).n;
    assert.throws(() => post([{ unitPrice: "100.00", discountType: "percentage", discountValue: "100" }]), /nothing to post: the document's total is zero/);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_documents").get() as { n: number }).n, before);
    // Beyond what the integer minor units can hold: refused before anything is posted.
    assert.throws(() => post([{ quantity: "99999999.9999", unitPrice: "9999999999.99" }]));
  });

  // -------------------------------------------------------------------------
  await t.test("identity: seller TRN, buyer TRN, missing TRN, CL in stored data, government, consumer, inactive customer", () => {
    const original = sqlite.prepare("SELECT trn FROM business_tax_settings").get() as { trn: string };
    for (const trn of [null, "200111222300003", "100111222300004", "10011122230003"]) {
      sqlite.prepare("UPDATE business_tax_settings SET trn = ?").run(trn);
      const id = post([{ unitPrice: "10.00" }]);
      assert.equal(doc(id).status, "NeedsData", String(trn));
      assert.ok(errors(doc(id)).includes("SELLER_TRN"), String(trn));
      const outOfScopeDoc = post([{ unitPrice: "10.00", taxCodeId: exempt }]);
      assert.ok(errors(doc(outOfScopeDoc)).includes("SELLER_TRN"), `${trn}: 480 needs the seller TRN too (ibr-177-ae)`);
    }
    sqlite.prepare("UPDATE business_tax_settings SET trn = ?").run(original.trn);

    const badBuyerTrn = createCustomer(businessId, adminId, { ...customerInput, name: "Bad TRN Buyer", trn: "100234567800004" } as never);
    assert.ok(errors(doc(post([{ unitPrice: "10.00" }], { customerId: badBuyerTrn }))).includes("BUYER_TRN"));
    const noTrn = createCustomer(businessId, adminId, { ...customerInput, name: "No TRN Buyer", trn: "" } as never);
    assert.ok(errors(doc(post([{ unitPrice: "10.00" }], { customerId: noTrn }))).includes("BUYER_ENDPOINT"));

    const clBuyer = createCustomer(businessId, adminId, { ...customerInput, name: "Stored CL Buyer" } as never);
    sqlite.prepare("UPDATE customers SET legal_registration_type = 'CL' WHERE id = ?").run(clBuyer);
    const clDoc = post([{ unitPrice: "10.00" }], { customerId: clBuyer });
    assert.equal(doc(clDoc).status, "NeedsData");
    assert.ok(docs.parseValidation(doc(clDoc).validation_json).readiness.some((issue) => issue.ruleId === "BUYER_REGISTRATION_TYPE" && /no longer accepted/.test(issue.message)));
    assert.equal(doc(clDoc).xml_payload, null, "a CL value never reaches an XML file");
    assert.throws(() => updateCustomer(businessId, adminId, clBuyer, { ...customerInput, name: "Stored CL Buyer", legalRegistrationType: "CL" } as never), "the form no longer accepts CL");

    const government = createCustomer(businessId, adminId, { ...customerInput, name: "Dubai Municipality", trn: "100567890100003", einvoicePartyKind: "government" } as never);
    const gov = post([{ unitPrice: "10.00" }], { customerId: government });
    assert.equal(doc(gov).status, "Ready");
    assertValid(doc(gov).xml_payload!, "government buyer");
    const consumer = createCustomer(businessId, adminId, { name: "Walk-in 105", countryCode: "AE", einvoicePartyKind: "consumer" } as never);
    assert.equal(doc(post([{ unitPrice: "10.00" }], { customerId: consumer })).status, "NotApplicable");

    const inactive = createCustomer(businessId, adminId, { ...customerInput, name: "Inactive Buyer", trn: "100678901200003" } as never);
    sqlite.prepare("UPDATE customers SET is_active = 0 WHERE id = ?").run(inactive);
    let inactiveDoc: string | null = null;
    try {
      inactiveDoc = post([{ unitPrice: "10.00" }], { customerId: inactive });
    } catch (error) {
      assert.match(String(error), /inactive|active/i, "refused with a clear message");
    }
    if (inactiveDoc) {
      assert.equal(doc(inactiveDoc).status, "Ready", "an invoice that was posted is e-invoiced whatever the customer's flag");
      assertValid(doc(inactiveDoc).xml_payload!, "inactive customer");
    }
  });

  // -------------------------------------------------------------------------
  await t.test("credit notes: one reason only, VD without a preceding invoice, against an invoice that was never e-invoiced", async () => {
    const invoiceId = post([{ unitPrice: "400.00" }]);
    const creditInput = (reason: string, extra: Record<string, unknown> = {}) => ({
      customerId, sourceInvoiceId: invoiceId, date: "2026-12-05", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      einvoiceReasonCode: reason, reason: "Customer returned part \u0001 of the order", ...extra,
      lines: [{ description: "Partial return", quantity: "1", unitPrice: "40.00", salesAccountId: salesAccount, taxCodeId: vat5 }],
    }) as never;
    assert.throws(() => saveCreditNote(businessId, adminId, creditInput("DL8.61.1.A,VD"), "post"), "the form refuses a combined reason");
    const note = saveCreditNote(businessId, adminId, creditInput("DL8.61.1.D"), "post");
    const noteRow = doc(note, "sales_credit_note");
    assert.equal(noteRow.status, "Ready");
    assert.equal((noteRow.xml_payload!.match(/<cac:DiscrepancyResponse>/g) ?? []).length, 1);
    assert.match(noteRow.xml_payload!, /<cbc:Note>Customer returned part of the order<\/cbc:Note>/);
    assertValid(noteRow.xml_payload!, "credit note");
    // Two reasons written straight into the database: refused before an XML exists.
    sqlite.prepare("UPDATE sales_credit_notes SET einvoice_reason_code = 'DL8.61.1.A DL8.61.1.D' WHERE id = ?").run(note);
    service.recheckEInvoice(businessId, adminId, "sales_credit_note", note);
    assert.equal(doc(note, "sales_credit_note").status, "NeedsData");
    assert.ok(errors(doc(note, "sales_credit_note")).includes("CREDIT_REASON"));
    // Volume discount: no preceding invoice reference (ibr-055-ae).
    const vd = saveCreditNote(businessId, adminId, creditInput("VD"), "post");
    assert.equal(doc(vd, "sales_credit_note").status, "Ready", errors(doc(vd, "sales_credit_note")).join(", "));
    assert.doesNotMatch(doc(vd, "sales_credit_note").xml_payload!, /BillingReference/);
    assertValid(doc(vd, "sales_credit_note").xml_payload!, "volume discount credit note");

    // An invoice posted while e-invoicing was off has no e-invoice: the credit note still goes, with a warning.
    disable();
    const offline = post([{ unitPrice: "90.00" }]);
    enable();
    const credit = saveCreditNote(businessId, adminId, { ...(creditInput("DL8.61.1.A") as object), einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: offline } as never, "post");
    const creditRow = doc(credit, "sales_credit_note");
    assert.equal(creditRow.status, "Ready");
    assert.ok(docs.parseValidation(creditRow.validation_json).readiness.some((issue) => issue.ruleId === "CREDIT_PRECEDING_NOT_EINVOICED" && issue.severity === "warning"));
    assertValid(creditRow.xml_payload!, "credit note for a non-e-invoiced invoice");
  });

  await t.test("amend, void and re-issue an invoice whose e-invoice is Ready, Queued, Submitting or Accepted", async () => {
    // Ready: amendments rebuild; re-issue voids it and the replacement gets its own e-invoice.
    const ready = post([{ unitPrice: "120.00" }]);
    const readyUuid = doc(ready).uuid;
    invoices.updateInvoice(businessId, adminId, ready, invoiceInput([{ unitPrice: "121.00" }]), "post");
    assert.equal(doc(ready).uuid, readyUuid);
    assert.deepEqual(reissue.getReissuePlan(businessId, adminId, ready), { method: "void" });
    const reissued = reissue.reissueInvoice(businessId, adminId, ready, "Customer portal refused the number");
    assert.equal(doc(ready).status, "NotApplicable");
    invoices.postInvoice(businessId, adminId, reissued.newInvoiceId, "post");
    assert.equal(doc(reissued.newInvoiceId).status, "Ready");
    assert.notEqual(doc(reissued.newInvoiceId).uuid, readyUuid);
    assertValid(doc(reissued.newInvoiceId).xml_payload!, "re-issued invoice");

    // Queued: nothing may change and re-issue asks to cancel the submission first.
    const queued = post([{ unitPrice: "130.00" }]);
    service.submitEInvoice(businessId, adminId, doc(queued).id);
    assert.throws(() => invoices.updateInvoice(businessId, adminId, queued, invoiceInput([{ unitPrice: "131.00" }]), "post"), SourceLockedError);
    assert.throws(() => invoices.voidInvoice(businessId, adminId, queued), SourceLockedError);
    const queuedPlan = reissue.getReissuePlan(businessId, adminId, queued);
    assert.equal(queuedPlan.method, "blocked");
    assert.throws(() => reissue.reissueInvoice(businessId, adminId, queued, "x"), /Cancel the submission/);
    service.cancelQueuedEInvoice(businessId, adminId, doc(queued).id);
    assert.equal(reissue.getReissuePlan(businessId, adminId, queued).method, "void");

    // Submitting (in flight): locked in the service and the database; re-issue takes the credit-note route.
    const inFlight = post([{ unitPrice: "140.00" }]);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Submitting', lease_until = ? WHERE id = ?").run(later(5).toISOString(), doc(inFlight).id);
    assert.throws(() => invoices.voidInvoice(businessId, adminId, inFlight), SourceLockedError);
    assert.throws(() => sqlite.prepare("UPDATE sales_invoices SET total_minor = 1 WHERE id = ?").run(inFlight), /submitted as an e-invoice/);
    assert.throws(() => sqlite.prepare("DELETE FROM einvoice_documents WHERE id = ?").run(doc(inFlight).id), /cannot be deleted/);
    assert.equal(reissue.getReissuePlan(businessId, adminId, inFlight).method, "credit_note");

    // Accepted: re-issue cancels it with a full credit note (DL8.61.1.A) that is itself a valid e-invoice.
    const accepted = post([{ unitPrice: "150.00" }]);
    service.submitEInvoice(businessId, adminId, doc(accepted).id);
    await drain();
    assert.equal(doc(accepted).status, "Accepted");
    const result = reissue.reissueInvoice(businessId, adminId, accepted, "Wrong PO on the portal");
    assert.equal(result.method, "credit_note");
    const credit = doc(result.creditNoteId!, "sales_credit_note");
    assert.equal(credit.status, "Ready");
    assert.match(credit.xml_payload!, /<cbc:ResponseCode>DL8.61.1.A</);
    assert.match(credit.xml_payload!, new RegExp(`<cac:InvoiceDocumentReference>\\s*<cbc:ID>${(sqlite.prepare("SELECT invoice_number AS n FROM sales_invoices WHERE id = ?").get(accepted) as { n: string }).n}<`));
    assertValid(credit.xml_payload!, "re-issue cancellation credit note");
    assert.equal(doc(accepted).status, "Accepted", "the accepted original is untouched");
  });

  // -------------------------------------------------------------------------
  await t.test("outbox: a Schematron failure never reaches Submitted", async () => {
    const id = post([{ unitPrice: "160.00" }]);
    const row = doc(id);
    // A corrupted payload (wrong total) with its validation not yet run.
    const broken = row.xml_payload!.replace(/<cbc:TaxInclusiveAmount currencyID="AED">[^<]+</, '<cbc:TaxInclusiveAmount currencyID="AED">1.00<');
    const hash = sha256(broken);
    sqlite.prepare("UPDATE einvoice_documents SET xml_payload = ?, payload_hash = ?, validation_json = ? WHERE id = ?")
      .run(broken, hash, JSON.stringify({ readiness: [], schematron: { status: "pending", specificationVersion: "1.0.5", payloadHash: hash, issues: [], checkedAt: null } }), row.id);
    service.submitEInvoice(businessId, adminId, row.id);
    await drain();
    if (HAS_105) {
      assert.equal(doc(id).status, "NeedsData");
      assert.match(doc(id).last_error!, /Official validation failed: .*ibr-co-15/);
      assert.equal(attempts(row.id), 0);
      assert.equal(transmissions(row.uuid), 0);
      const panel = service.getEInvoicePanel(businessId, adminId, "sales_invoice", id).document!;
      assert.ok(panel.fatalRules.some((rule) => rule.ruleId === "ibr-co-15"));
      const registerRow = service.listEInvoiceRegister(businessId, adminId, { status: "NeedsData", pageSize: 200 }).rows.find((entry) => entry.sourceId === id)!;
      assert.match(registerRow.issue!, /Invoice total amount with Tax/);
      // Fixing the source rebuilds a valid payload.
      service.recheckEInvoice(businessId, adminId, "sales_invoice", id);
      assert.equal(doc(id).status, "Ready");
    }
  });

  await t.test("outbox: validator missing — the mock continues only on a development build; production never sends unvalidated", async () => {
    const savedDir = process.env.ERP_PINT_ARTEFACTS_DIR;
    const empty = mkdtempSync(path.join(tmpdir(), "no-pint-artefacts-"));
    process.env.ERP_PINT_ARTEFACTS_DIR = empty;
    try {
      const dev = post([{ unitPrice: "170.00" }]);
      service.submitEInvoice(businessId, adminId, doc(dev).id);
      await drain();
      assert.equal(doc(dev).status, "Accepted", "development: the mock records the gap and continues");
      assert.equal(docs.parseValidation(doc(dev).validation_json).schematron?.status, "unavailable");
      assert.equal(service.getEInvoiceSettingsOverview(businessId, adminId).validatorInstalled, false);

      Object.assign(process.env, { NODE_ENV: "production" });
      const prod = post([{ unitPrice: "171.00" }]);
      service.submitEInvoice(businessId, adminId, doc(prod).id);
      await drain();
      await drain(later(2));
      assert.equal(doc(prod).status, "Queued", "production: retried later, never sent");
      assert.equal(transmissions(doc(prod).uuid), 0);
      Object.assign(process.env, { NODE_ENV: "test" });
      process.env.ERP_PINT_ARTEFACTS_DIR = savedDir ?? "";
      if (!savedDir) delete process.env.ERP_PINT_ARTEFACTS_DIR;
      await drain(later(10));
      assert.equal(doc(prod).status, "Accepted", "sent once the validator is back");
      assert.equal(docs.parseValidation(doc(prod).validation_json).schematron?.status, HAS_105 ? "passed" : "unavailable");
    } finally {
      Object.assign(process.env, { NODE_ENV: "test" });
      if (savedDir) process.env.ERP_PINT_ARTEFACTS_DIR = savedDir;
      else delete process.env.ERP_PINT_ARTEFACTS_DIR;
    }
  });

  await t.test("outbox: idempotent retries, transport failure → backoff → Failed → manual retry, rejection stages", async () => {
    enable({ mockScenario: "transport_error" });
    const id = post([{ unitPrice: "180.00" }]);
    const row = doc(id);
    service.submitEInvoice(businessId, adminId, row.id);
    assert.throws(() => service.submitEInvoice(businessId, adminId, row.id), /can't be sent/, "a double click queues once");
    for (let minutes = 0; minutes <= 600; minutes += 61) await drain(later(minutes));
    assert.equal(doc(id).status, "Failed");
    assert.equal(doc(id).next_attempt_at, null);
    assert.equal(transmissions(row.uuid), 0);
    enable({ mockScenario: "accepted" });
    service.retryEInvoice(businessId, adminId, row.id);
    service.retryEInvoice(businessId, adminId, row.id);
    await drain(later(601));
    assert.equal(doc(id).status, "Accepted");
    assert.equal(transmissions(row.uuid), 1);
    const keys = new Set((sqlite.prepare("SELECT idempotency_key FROM einvoice_submissions WHERE document_id = ?").all(row.id) as { idempotency_key: string }[]).map((entry) => entry.idempotency_key));
    assert.deepEqual([...keys], [`${row.uuid}:${row.payload_hash}`], "every attempt used the same idempotency key");

    for (const [scenario, stage, editable] of [["provider_rejected", "provider", true], ["exchange_rejected", "exchange", false], ["reporting_rejected", "reporting", false]] as const) {
      enable({ mockScenario: scenario });
      const rejected = post([{ unitPrice: "181.00" }]);
      service.submitEInvoice(businessId, adminId, doc(rejected).id);
      await drain();
      assert.equal(doc(rejected).status, "Rejected");
      assert.equal(doc(rejected).rejection_stage, stage);
      assert.equal(service.getEInvoicePanel(businessId, adminId, "sales_invoice", rejected).document?.rebuildable, editable, stage);
    }
    enable();
  });

  await t.test("e-invoicing off and on again", async () => {
    const ready = post([{ unitPrice: "190.00" }]);
    disable();
    const whileOff = post([{ unitPrice: "191.00" }]);
    assert.equal(docs.getEInvoiceDocumentBySource(sqlite, "sales_invoice", whileOff), undefined);
    assert.throws(() => service.submitEInvoice(businessId, adminId, doc(ready).id), /turned off/);
    await drain();
    enable();
    assert.equal(doc(ready).status, "Ready");
    assert.equal(doc(ready).environment, "mock");
    service.recheckEInvoice(businessId, adminId, "sales_invoice", whileOff);
    assert.equal(doc(whileOff).status, "Ready");
    assert.equal(doc(whileOff).specification_version, "1.0.5");
    service.submitEInvoice(businessId, adminId, doc(ready).id);
    await drain();
    assert.equal(doc(ready).status, "Accepted");
  });

  await t.test("a restored backup arrives with e-invoicing disabled, credentials removed and unsent documents held", async () => {
    const queued = post([{ unitPrice: "200.00" }]);
    service.submitEInvoice(businessId, adminId, doc(queued).id);
    const stale = post([{ unitPrice: "201.00" }]);
    asBuiltBy104(stale);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Queued' WHERE id = ?").run(doc(stale).id);
    sqlite.prepare("UPDATE business_einvoice_settings SET asp_credentials = 'secret-token'").run();
    migratePintAe105(sqlite); // the restore migrates first (queues upgrade jobs) …
    const result = sanitizeRestoredEInvoicing(sqlite, businessId, new Set()); // … then sanitises
    assert.ok(result.heldDocuments >= 2);
    assert.ok(result.cancelledJobs >= 1);
    const settings = sqlite.prepare("SELECT enabled, asp_environment, asp_credentials FROM business_einvoice_settings").get() as { enabled: number; asp_environment: string; asp_credentials: string | null };
    assert.deepEqual(settings, { enabled: 0, asp_environment: "disabled", asp_credentials: null });
    await drain(later(1));
    assert.equal(doc(queued).status, "Held");
    assert.equal(doc(stale).status, "Held");
    assert.equal(doc(stale).specification_version, "1.0.4", "nothing is rebuilt or sent from a restored copy");
    assert.equal(transmissions(doc(queued).uuid), 0);
    const fresh = post([{ unitPrice: "202.00" }]);
    assert.equal(docs.getEInvoiceDocumentBySource(sqlite, "sales_invoice", fresh), undefined, "disabled: no new e-invoices");
    enable();
    service.releaseHeldEInvoice(businessId, adminId, doc(stale).id);
    await drain();
    assert.equal(doc(stale).specification_version, "1.0.5", "released documents are upgraded before sending");
  });

  // -------------------------------------------------------------------------
  await t.test("concurrency: two runners and two handlers for the same document send it once", async () => {
    const id = post([{ unitPrice: "210.00" }]);
    const row = doc(id);
    service.submitEInvoice(businessId, adminId, row.id);
    const first = claimDueJobs(sqlite, "runner-a", { kinds: [docs.JOB_SUBMIT] });
    const second = claimDueJobs(sqlite, "runner-b", { kinds: [docs.JOB_SUBMIT] });
    assert.equal(first.length, 1);
    assert.equal(second.length, 0, "the job lease prevents a second claim");
    // Even if two handlers run for the same document at once (a lease that expired mid-call), the document lease stops the second.
    const job = first[0];
    const outcomes = await Promise.allSettled([
      handleSubmitJob(sqlite, businessId, { ...job, payload: { documentId: row.id } }),
      handleSubmitJob(sqlite, businessId, { ...job, payload: { documentId: row.id } }),
    ]);
    assert.equal(doc(id).status, "Accepted");
    assert.equal(transmissions(row.uuid), 1, "received once");
    assert.equal(attempts(row.id), 1, "one attempt recorded");
    assert.ok(outcomes.some((outcome) => outcome.status === "fulfilled"));
    for (const outcome of outcomes) if (outcome.status === "rejected") assert.match(String(outcome.reason), /another worker/);
    completeJob(sqlite, job.id, "runner-a");
  });

  await t.test("register and panel read correctly after the upgrade", () => {
    const register = service.listEInvoiceRegister(businessId, adminId, { status: "all", pageSize: 200 });
    assert.ok(register.rows.length > 20);
    assert.equal(register.counts.all, Object.entries(register.counts).filter(([key]) => /^[A-Z]/.test(key)).reduce((sum, [, n]) => sum + n, 0));
    const needsData = service.listEInvoiceRegister(businessId, adminId, { status: "NeedsData", pageSize: 200 }).rows;
    assert.ok(needsData.length > 0 && needsData.every((entry) => entry.issue && entry.issue.length > 5), "every NeedsData row explains itself");
    assert.ok(!needsData.some((entry) => /service accounting code/i.test(entry.issue ?? "")), "a missing SAC is never the blocking issue");
    // Ready documents are 1.0.5, except the few left as 1.0.4 above (they may already be at the provider, or wait to be rebuilt before sending).
    const panels = register.rows.filter((entry) => entry.status === "Ready").map((entry) => service.getEInvoicePanel(businessId, adminId, entry.sourceType, entry.sourceId).document!);
    const current = panels.filter((panel) => panel.specificationVersion === "1.0.5");
    assert.ok(current.length > panels.length / 2, `${current.length} of ${panels.length}`);
    assert.ok(current.every((panel) => !panel.staleSpecification));
    assert.ok(panels.every((panel) => panel.currentSpecificationVersion === "1.0.5"));
    // The register pages: every row once, in a stable order.
    const paged = [1, 2, 3].flatMap((page) => service.listEInvoiceRegister(businessId, adminId, { status: "all", pageSize: 10, page }).rows.map((entry) => entry.id));
    assert.deepEqual(paged, register.rows.slice(0, 30).map((entry) => entry.id));
    assert.equal(register.total, register.counts.all);
  });
});
