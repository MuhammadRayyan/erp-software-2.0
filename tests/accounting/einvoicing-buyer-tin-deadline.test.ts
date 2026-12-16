import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * Buyer TIN and e-invoice delivery (MoF E-Invoicing Guidelines V2.1 §18.2.1)
 * and the report-by date (MD 243/2025 Art. 6(4) and 6(5)), business schema
 * v79: posting, the official PINT AE 1.0.5 Schematron, the data migration and
 * documents that were already sent.
 */
Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-einv-buyer-tin-")),
  BETTER_AUTH_SECRET: "einvoicing-buyer-tin-test-secret",
  NODE_ENV: "test",
  ERP_EINVOICE_VALIDATION: "inline",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { migrateBusinessDatabase, migrateCustomerTinAndEInvoiceDelivery } = await import("../../src/core/db/business-migrations");
const { claimDueJobs, completeJob, failJob } = await import("../../src/core/jobs/job-queue");
const { createCustomer, updateCustomer, getCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { getEInvoiceDocumentBySource, parseValidation, hasLegacyBuyerIdentifier, JOB_SUBMIT, JOB_POLL, JOB_VALIDATE } = await import("../../src/modules/einvoicing/outbox/document-service");
const { handleSubmitJob, handlePollJob, handleValidateJob } = await import("../../src/modules/einvoicing/outbox/processor");
const { submitEInvoice, submitAllReadyEInvoices, recheckEInvoice, retryEInvoice, cancelQueuedEInvoice } = await import("../../src/modules/einvoicing/einvoice-service");
const { getSystemSqlite } = await import("../../src/core/db/system");
const { getRecentLogs } = await import("../../src/core/logger");
const { readBuyerParty } = await import("../../src/modules/einvoicing/mapping/parties");
const { validatePintAe, pintArtefactsAvailable } = await import("../../src/modules/einvoicing/pint-ae/validator");
const Database = (await import("better-sqlite3")).default;

function assertOfficiallyValid(xml: string, label: string) {
  if (!pintArtefactsAvailable("1.0.5")) return;
  const fatal = validatePintAe("1.0.5", xml).issues.filter((issue) => issue.flag === "fatal");
  assert.deepEqual(fatal.map((issue) => `${issue.ruleId}: ${issue.message}`), [], `${label}: official PINT AE 1.0.5 Schematron`);
}

/** The AccountingCustomerParty block of a payload. */
const buyerXml = (xml: string) => /<cac:AccountingCustomerParty>[\s\S]*?<\/cac:AccountingCustomerParty>/.exec(xml)![0];

test("E-invoicing: buyer TIN, delivery choice and report-by dates (v79)", async (t) => {
  const seeded = await seedDemoData();
  const businessId = seeded.business.id;
  const adminId = seeded.admin.id;
  const { sqlite } = getBusinessDb(businessId, adminId);
  const salesAccount = (sqlite.prepare("SELECT default_sales_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  const taxCode = (category: string) => (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = ? AND direction IN ('sales', 'both') AND is_active = 1 ORDER BY rate_basis_points DESC LIMIT 1").get(category) as { id: string }).id;
  const vat5 = taxCode("standard");
  const exempt = taxCode("exempt");
  sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = 'DL8.46.1' WHERE id = ?").run(exempt);
  const bank = (sqlite.prepare("SELECT id FROM bank_accounts WHERE is_active = 1 LIMIT 1").get() as { id: string }).id;
  sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456' WHERE id = ?").run(bank);
  sqlite.prepare(`UPDATE business_profile SET legal_name = 'Northstar Technical Services LLC', company_registration_number = '112345678900003',
    address_line_1 = '1 Sheikh Zayed Road', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'`).run();
  saveEInvoiceSettings(businessId, adminId, {
    enabled: true, aspEnvironment: "mock", submissionMode: "manual", mockScenario: "accepted",
    legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "30", defaultPaymentBankAccountId: bank,
  } as never);

  const address = { countryCode: "AE", addressLine1: "22 Corniche Road", city: "Abu Dhabi", countrySubdivision: "abu_dhabi" };
  const licence = { legalRegistrationIdentifier: "CN-7654321", legalRegistrationType: "TL", legalRegistrationAuthority: "Abu Dhabi DED" };
  const customer = (name: string, values: Record<string, unknown>) => createCustomer(businessId, adminId, { name, ...address, ...values } as never);

  type Line = { unitPrice: string; taxCodeId?: string };
  const lines = (items: Line[]) => items.map((line) => ({ description: "Service", quantity: "1", unitPrice: line.unitPrice, salesAccountId: salesAccount, taxCodeId: line.taxCodeId ?? vat5, itemId: "", discountType: "none", discountValue: "0" }));
  const invoice = (customerId: string, items: Line[], date = "2026-11-20") => createInvoice(businessId, adminId, {
    customerId, invoiceDate: date, dueDate: date, currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    paymentMeansCode: "30", paymentBankAccountId: bank, lines: lines(items),
  } as never, "post");
  const creditNote = (customerId: string, sourceInvoiceId: string, items: Line[], date: string) => saveCreditNote(businessId, adminId, {
    customerId, sourceInvoiceId, date, currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    reason: "Returned", einvoiceReasonCode: "DL8.61.1.B", lines: lines(items),
  } as never, "post");
  const doc = (sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") => getEInvoiceDocumentBySource(sqlite, sourceType, sourceId)!;
  const errors = (row: { validation_json: string | null }) => parseValidation(row.validation_json).readiness.filter((issue) => issue.severity === "error");

  async function drain(now = new Date()) {
    for (let round = 0; round < 5; round++) {
      const jobs = claimDueJobs(sqlite, "test-runner", { now, kinds: [JOB_VALIDATE, JOB_SUBMIT, JOB_POLL] });
      if (!jobs.length) return;
      for (const job of jobs) {
        try {
          const payload = job.payload as { documentId: string };
          if (job.kind === JOB_VALIDATE) await handleValidateJob(sqlite, businessId, payload, now);
          if (job.kind === JOB_SUBMIT) await handleSubmitJob(sqlite, businessId, { ...job, payload }, now);
          if (job.kind === JOB_POLL) await handlePollJob(sqlite, businessId, { ...job, payload }, now);
          completeJob(sqlite, job.id, "test-runner", now);
        } catch (error) {
          failJob(sqlite, job, "test-runner", error, now);
        }
      }
    }
  }

  await t.test("buyer with a TRN: the TRN identifies it, no IBT-046", () => {
    const id = invoice(customer("TRN Buyer LLC", { trn: "100234567800003", ...licence }), [{ unitPrice: "100.00" }]);
    const xml = doc(id).xml_payload!;
    assert.equal(doc(id).status, "Ready", JSON.stringify(errors(doc(id))));
    assert.match(buyerXml(xml), /<cbc:EndpointID schemeID="0235">1002345678</);
    assert.doesNotMatch(buyerXml(xml), /PartyIdentification/);
    assertOfficiallyValid(xml, "buyer with TRN");
  });

  await t.test("buyer not on UAE e-invoicing with a TIN only: IBT-046 = TIN, scheme 0235", () => {
    const id = invoice(customer("TIN Only Trading", { einvoiceDelivery: "not_on_einvoicing", tin: "1987654321", ...licence }), [{ unitPrice: "100.00" }]);
    const xml = buyerXml(doc(id).xml_payload!);
    assert.equal(doc(id).status, "Ready", JSON.stringify(errors(doc(id))));
    assert.match(xml, /<cbc:EndpointID schemeID="0235">9900000098</);
    assert.match(xml, /<cac:PartyIdentification>\s*<cbc:ID schemeID="0235">1987654321<\/cbc:ID>\s*<\/cac:PartyIdentification>/);
    assert.match(xml, /<cbc:CompanyID schemeAgencyID="TL"[^>]*>CN-7654321</, "the licence stays IBT-047");
    assertOfficiallyValid(doc(id).xml_payload!, "98 with TIN");
  });

  await t.test("UAE business buyer with neither TRN nor TIN: held as needs data, then ready once the TIN is added", () => {
    const offNetwork = customer("No Identity Shop", { einvoiceDelivery: "not_on_einvoicing", ...licence });
    const id = invoice(offNetwork, [{ unitPrice: "100.00" }]);
    assert.equal(doc(id).status, "NeedsData");
    assert.deepEqual(errors(doc(id)).map((issue) => issue.ruleId), ["BUYER_IDENTIFIER"]);
    assert.match(errors(doc(id))[0].message, /no TRN or TIN/);
    assert.equal(doc(id).xml_payload, null, "nothing built with the licence number instead");

    const onNetwork = customer("No Identity Network LLC", { ...licence });
    const other = invoice(onNetwork, [{ unitPrice: "100.00" }]);
    assert.deepEqual(errors(doc(other)).map((issue) => issue.ruleId), ["BUYER_ENDPOINT"]);

    updateCustomer(businessId, adminId, offNetwork, { name: "No Identity Shop", ...address, ...licence, einvoiceDelivery: "not_on_einvoicing", tin: "1222333444" } as never);
    recheckEInvoice(businessId, adminId, "sales_invoice", id);
    assert.equal(doc(id).status, "Ready", JSON.stringify(errors(doc(id))));
    assert.match(buyerXml(doc(id).xml_payload!), /<cbc:ID schemeID="0235">1222333444</);
  });

  await t.test("tax-group member: its own TIN is the endpoint, the group TRN is IBT-048", () => {
    const member = customer("Group Member LLC", { trn: "100234567800003", tin: "1112223334", ...licence });
    assert.equal(getCustomer(businessId, adminId, member)!.tin, "1112223334");
    const id = invoice(member, [{ unitPrice: "100.00" }]);
    const xml = buyerXml(doc(id).xml_payload!);
    assert.match(xml, /<cbc:EndpointID schemeID="0235">1112223334</);
    assert.match(xml, /<cbc:CompanyID>100234567800003<\/cbc:CompanyID>/);
    assert.doesNotMatch(xml, /PartyIdentification/);
    assertOfficiallyValid(doc(id).xml_payload!, "tax-group member");
  });

  await t.test("government buyer on the network with a TIN only", () => {
    const id = invoice(customer("Municipality Dept", { einvoicePartyKind: "government", tin: "1555666777" }), [{ unitPrice: "100.00" }]);
    const xml = buyerXml(doc(id).xml_payload!);
    assert.equal(doc(id).status, "Ready", JSON.stringify(errors(doc(id))));
    assert.match(xml, /<cbc:EndpointID schemeID="0235">1555666777</);
    assert.match(xml, /<cbc:ID schemeID="0235">1555666777</);
    assertOfficiallyValid(doc(id).xml_payload!, "government buyer");
  });

  await t.test("exports and deemed supplies stay not supported yet", () => {
    const foreign = customer("Overseas Buyer Ltd", { countryCode: "GB", addressLine1: "1 High St", city: "London", countrySubdivision: "Greater London", einvoiceDelivery: "export_not_on_peppol", tin: "1987654321" });
    assert.equal(getCustomer(businessId, adminId, foreign)!.tin, null, "no UAE TIN kept for a customer abroad");
    const exported = invoice(foreign, [{ unitPrice: "100.00" }]);
    assert.equal(doc(exported).status, "NotApplicable");
    assert.match(doc(exported).not_applicable_reason!, /Not supported yet: exports/);
    const uae99 = invoice(customer("UAE On 99", { trn: "100234567800003", einvoiceDelivery: "export_not_on_peppol" }), [{ unitPrice: "100.00" }]);
    assert.match(doc(uae99).not_applicable_reason!, /9900000097 and 9900000099/);
    const deemed = invoice(customer("Deemed Supply Gifts", { trn: "100234567800003", einvoiceDelivery: "deemed_supply" }), [{ unitPrice: "100.00" }]);
    assert.match(doc(deemed).not_applicable_reason!, /9900000097 and 9900000099/);
  });

  await t.test("an explicit Peppol ID overrides the TIN, with its own scheme", () => {
    const glnBuyer = customer("GLN Buyer LLC", { trn: "100234567800003", ...licence, electronicAddress: "5901234123457", electronicAddressScheme: "0088" });
    const id = invoice(glnBuyer, [{ unitPrice: "100.00" }]);
    const xml = buyerXml(doc(id).xml_payload!);
    assert.match(xml, /<cbc:EndpointID schemeID="0088">5901234123457</);
    assertOfficiallyValid(doc(id).xml_payload!, "explicit Peppol ID");
    // Off the network the Peppol ID is not used, and saving drops it.
    updateCustomer(businessId, adminId, glnBuyer, { name: "GLN Buyer LLC", ...address, trn: "100234567800003", ...licence, einvoiceDelivery: "not_on_einvoicing", electronicAddress: "5901234123457", electronicAddressScheme: "0088" } as never);
    const saved = getCustomer(businessId, adminId, glnBuyer)!;
    assert.equal(saved.electronicAddress, null);
    assert.equal(saved.einvoiceDelivery, "not_on_einvoicing");
  });

  await t.test("report-by date: 14 calendar days for 380/381 (across a weekend and the year end), 14 business days for 480/81", () => {
    const buyer = customer("Deadline Buyer LLC", { trn: "100234567800003", ...licence });
    const friday = invoice(buyer, [{ unitPrice: "100.00" }], "2026-11-20");
    assert.equal(doc(friday).report_due_date, "2026-12-04");
    const saturday = invoice(buyer, [{ unitPrice: "100.00" }], "2026-11-21");
    assert.equal(doc(saturday).report_due_date, "2026-12-05", "calendar days are not moved off a weekend");
    const christmasEve = invoice(buyer, [{ unitPrice: "100.00" }], "2026-12-24");
    assert.equal(doc(christmasEve).report_due_date, "2027-01-07");
    const outOfScope = invoice(buyer, [{ unitPrice: "100.00", taxCodeId: exempt }], "2026-12-24");
    assert.match(doc(outOfScope).xml_payload!, /<cbc:InvoiceTypeCode>480</);
    assert.equal(doc(outOfScope).report_due_date, "2027-01-13", "14 business days, weekends skipped across the year end");
    const credit381 = creditNote(buyer, christmasEve, [{ unitPrice: "10.00" }], "2026-12-24");
    assert.match(doc(credit381, "sales_credit_note").xml_payload!, /<cbc:CreditNoteTypeCode>381</);
    assert.equal(doc(credit381, "sales_credit_note").report_due_date, "2027-01-07");
    const credit81 = creditNote(buyer, outOfScope, [{ unitPrice: "10.00", taxCodeId: exempt }], "2026-12-26");
    assert.match(doc(credit81, "sales_credit_note").xml_payload!, /<cbc:CreditNoteTypeCode>81</);
    assert.equal(doc(credit81, "sales_credit_note").report_due_date, "2027-01-14", "a Saturday transaction counts from Monday");
  });

  await t.test("a sent e-invoice keeps its payload and report-by date; only the customer changes", async () => {
    const buyer = customer("Sent Buyer LLC", { trn: "100234567800003", ...licence });
    const id = invoice(buyer, [{ unitPrice: "300.00" }]);
    submitEInvoice(businessId, adminId, doc(id).id);
    await drain();
    const sent = doc(id);
    assert.equal(sent.status, "Accepted");
    // As before v79: 14 business days stored on the document.
    sqlite.prepare("UPDATE einvoice_documents SET report_due_date = '2026-12-10' WHERE id = ?").run(sent.id);

    updateCustomer(businessId, adminId, buyer, { name: "Sent Buyer LLC", ...address, ...licence, trn: "", einvoiceDelivery: "not_on_einvoicing", tin: "1987654321" } as never);
    assert.throws(() => recheckEInvoice(businessId, adminId, "sales_invoice", id), /cannot be rebuilt/);
    migrateCustomerTinAndEInvoiceDelivery(sqlite);
    const after = doc(id);
    assert.equal(after.status, "Accepted");
    assert.equal(after.payload_hash, sent.payload_hash);
    assert.equal(after.xml_payload, sent.xml_payload);
    assert.equal(after.canonical_json, sent.canonical_json);
    assert.equal(after.report_due_date, "2026-12-10", "a sent document's date is never recomputed");
  });

  await t.test("pre-v79 snapshots (licence number as IBT-046): only the buyer is upgraded before sending; never once sent", async (tt) => {
    sqlite.prepare("DELETE FROM einvoice_documents WHERE status IN ('Ready', 'Queued', 'NeedsData', 'Failed', 'Rejected')").run();
    const settings = (submissionMode: "manual" | "auto_on_post") => saveEInvoiceSettings(businessId, adminId, {
      enabled: true, aspEnvironment: "mock", submissionMode, mockScenario: "accepted",
      legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "30", defaultPaymentBankAccountId: bank,
    } as never);
    /** Makes a document look as v78 built it: IBT-046 = the registration number, no scheme, in the snapshot and the XML. */
    const asBuiltBeforeV79 = (sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") => {
      const row = doc(sourceId, sourceType);
      const canonical = JSON.parse(row.canonical_json!);
      canonical.buyer.identifier = canonical.buyer.legalRegistration?.id ?? "CN-7654321";
      delete canonical.buyer.identifierScheme;
      const xml = row.xml_payload!.replace(/(<cac:PartyIdentification>\s*)<cbc:ID schemeID="0235">\d+<\/cbc:ID>/, `$1<cbc:ID>${canonical.buyer.identifier}</cbc:ID>`);
      assert.notEqual(xml, row.xml_payload);
      sqlite.prepare("UPDATE einvoice_documents SET canonical_json = ?, xml_payload = ?, payload_hash = ? WHERE id = ?")
        .run(JSON.stringify(canonical), xml, createHash("sha256").update(xml, "utf8").digest("hex"), row.id);
      assert.equal(hasLegacyBuyerIdentifier(doc(sourceId, sourceType)), true);
      return doc(sourceId, sourceType);
    };
    const sentHashes = (documentId: string) => (sqlite.prepare("SELECT payload_hash FROM einvoice_submissions WHERE document_id = ? ORDER BY attempt_number").all(documentId) as { payload_hash: string }[]).map((entry) => entry.payload_hash);
    const activity = (sourceId: string) => (sqlite.prepare("SELECT action FROM activity_logs WHERE entity_id = ? ORDER BY rowid").all(sourceId) as { action: string }[]).map((entry) => entry.action);
    const tinCustomer = customer("Legacy TIN Shop", { einvoiceDelivery: "not_on_einvoicing", tin: "1333444555", ...licence });
    const hasTin = (xml: string) => /<cac:PartyIdentification>\s*<cbc:ID schemeID="0235">1333444555<\/cbc:ID>/.test(buyerXml(xml));

    await tt.test("Send: the buyer is replaced, seller, lines and version stay frozen; one activity entry", async () => {
      const id = invoice(tinCustomer, [{ unitPrice: "20.00" }]);
      const legacy = asBuiltBeforeV79(id);
      const before = JSON.parse(legacy.canonical_json!);
      // Master data changed after posting: the customer is renamed (the buyer), the business moves (the seller).
      sqlite.prepare("UPDATE customers SET name = 'Legacy TIN Shop Renamed' WHERE id = ?").run(tinCustomer);
      sqlite.prepare("UPDATE business_profile SET address_line_1 = '99 Moved Street'").run();
      submitEInvoice(businessId, adminId, legacy.id);
      const upgraded = doc(id);
      assert.equal(upgraded.status, "Queued");
      const after = JSON.parse(upgraded.canonical_json!);
      assert.deepEqual({ ...after, buyer: null }, { ...before, buyer: null }, "everything but the buyer is the frozen snapshot");
      assert.equal(after.seller.address.line1, "1 Sheikh Zayed Road");
      assert.equal(after.buyer.legalName, "Legacy TIN Shop Renamed");
      assert.deepEqual([after.buyer.identifier, after.buyer.identifierScheme], ["1333444555", "0235"]);
      assert.equal(upgraded.uuid, legacy.uuid);
      assert.equal(upgraded.specification_version, legacy.specification_version);
      const log = activity(id);
      assert.equal(log.filter((action) => action === "einvoice_buyer_identifier_upgraded").length, 1);
      assert.equal(log.at(-1), "einvoice_queued");
      assert.ok(!log.slice(log.indexOf("einvoice_buyer_identifier_upgraded")).includes("einvoice_rechecked"), "no second 'built' entry");
      await drain();
      assert.equal(doc(id).status, "Accepted");
      assert.ok(hasTin(doc(id).xml_payload!));
      assert.doesNotMatch(doc(id).xml_payload!, /99 Moved Street/);
      assert.deepEqual(sentHashes(upgraded.id), [doc(id).payload_hash]);
      assertOfficiallyValid(doc(id).xml_payload!, "upgraded legacy snapshot");
      sqlite.prepare("UPDATE business_profile SET address_line_1 = '1 Sheikh Zayed Road'").run();
      sqlite.prepare("UPDATE customers SET name = 'Legacy TIN Shop' WHERE id = ?").run(tinCustomer);
    });

    await tt.test("queued before v79 with no attempt: the submit job upgrades it and sends the TIN", async () => {
      const id = invoice(tinCustomer, [{ unitPrice: "21.00" }]);
      submitEInvoice(businessId, adminId, doc(id).id);
      const legacy = asBuiltBeforeV79(id);
      assert.equal(legacy.status, "Queued");
      await drain();
      assert.equal(doc(id).status, "Accepted");
      assert.ok(hasTin(doc(id).xml_payload!));
      assert.deepEqual(sentHashes(legacy.id), [doc(id).payload_hash], "only the upgraded payload was sent");
      assert.ok(activity(id).includes("einvoice_buyer_identifier_upgraded"));
    });

    await tt.test("queued with an earlier attempt: the job does not send it, moves it back to Ready and asks for Check again", async () => {
      const id = invoice(tinCustomer, [{ unitPrice: "22.00" }]);
      submitEInvoice(businessId, adminId, doc(id).id);
      const legacy = asBuiltBeforeV79(id);
      sqlite.prepare("UPDATE einvoice_documents SET attempt_count = 1 WHERE id = ?").run(legacy.id);
      await drain();
      const row = doc(id);
      assert.equal(row.status, "Ready");
      assert.match(row.last_error!, /Check again/);
      assert.deepEqual(sentHashes(legacy.id), []);
      assert.equal(row.payload_hash, legacy.payload_hash);
      assert.ok(activity(id).includes("einvoice_not_sent"));
      assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM background_jobs WHERE dedupe_key = ? AND kind = ? AND status IN ('pending', 'running', 'failed')").get(legacy.id, JOB_SUBMIT) as { n: number }).n, 0, "the job finished");
      assert.throws(() => submitEInvoice(businessId, adminId, legacy.id), /Check again/);
      // Check again rebuilds it from the customer; then it goes.
      recheckEInvoice(businessId, adminId, "sales_invoice", id);
      assert.equal(hasLegacyBuyerIdentifier(doc(id)), false);
      submitEInvoice(businessId, adminId, legacy.id);
      await drain();
      assert.equal(doc(id).status, "Accepted");
      assert.ok(hasTin(doc(id).xml_payload!));
    });

    await tt.test("Failed with an attempt: Retry resends the stored payload unchanged (it may be at the provider, D9)", async () => {
      const id = invoice(tinCustomer, [{ unitPrice: "23.00" }]);
      const legacy = asBuiltBeforeV79(id);
      sqlite.prepare("UPDATE einvoice_documents SET status = 'Failed', attempt_count = 1 WHERE id = ?").run(legacy.id);
      retryEInvoice(businessId, adminId, legacy.id);
      await drain();
      assert.equal(doc(id).status, "Accepted");
      assert.equal(doc(id).payload_hash, legacy.payload_hash);
      assert.deepEqual(sentHashes(legacy.id), [legacy.payload_hash]);
      assert.ok(!activity(id).includes("einvoice_buyer_identifier_upgraded"));
    });

    await tt.test("rejected by the provider (attempted): Send refuses, Check again rebuilds, then it goes", async () => {
      const id = invoice(tinCustomer, [{ unitPrice: "24.00" }]);
      const legacy = asBuiltBeforeV79(id);
      sqlite.prepare("UPDATE einvoice_documents SET status = 'Rejected', rejection_stage = 'provider', attempt_count = 1 WHERE id = ?").run(legacy.id);
      assert.throws(() => submitEInvoice(businessId, adminId, legacy.id), /Check again/);
      assert.equal(doc(id).canonical_json, legacy.canonical_json);
      recheckEInvoice(businessId, adminId, "sales_invoice", id);
      assert.equal(doc(id).status, "Ready");
      submitEInvoice(businessId, adminId, legacy.id);
      await drain();
      assert.ok(hasTin(doc(id).xml_payload!));
    });

    await tt.test("a legacy credit note is upgraded the same way and keeps its reference and reason", async () => {
      const invoiceId = invoice(tinCustomer, [{ unitPrice: "25.00" }]);
      const noteId = creditNote(tinCustomer, invoiceId, [{ unitPrice: "5.00" }], "2026-11-21");
      const legacy = asBuiltBeforeV79(noteId, "sales_credit_note");
      const before = JSON.parse(legacy.canonical_json!);
      submitEInvoice(businessId, adminId, legacy.id);
      const after = JSON.parse(doc(noteId, "sales_credit_note").canonical_json!);
      assert.deepEqual(after.creditNote, before.creditNote);
      assert.equal(after.buyer.identifier, "1333444555");
      await drain();
      assert.equal(doc(noteId, "sales_credit_note").status, "Accepted");
      assertOfficiallyValid(doc(noteId, "sales_credit_note").xml_payload!, "upgraded legacy credit note");
    });

    await tt.test("customer without a TIN: the upgrade needs data, nothing is sent; Send all queues the rest and counts it", async () => {
      const noTin = customer("Legacy No TIN Shop", { einvoiceDelivery: "not_on_einvoicing", tin: "1666777888", ...licence });
      const needsTin = invoice(noTin, [{ unitPrice: "26.00" }]);
      asBuiltBeforeV79(needsTin);
      sqlite.prepare("UPDATE customers SET tin = NULL WHERE id = ?").run(noTin);
      const fine = invoice(tinCustomer, [{ unitPrice: "27.00" }]);
      const legacyFine = invoice(tinCustomer, [{ unitPrice: "28.00" }]);
      asBuiltBeforeV79(legacyFine);
      const ready = (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_documents WHERE status = 'Ready' AND xml_payload IS NOT NULL").get() as { n: number }).n;
      assert.deepEqual(submitAllReadyEInvoices(businessId, adminId), { queued: ready - 1, skipped: 1 });
      assert.equal(doc(needsTin).status, "NeedsData");
      assert.deepEqual(errors(doc(needsTin)).map((issue) => issue.ruleId), ["BUYER_IDENTIFIER"]);
      assert.equal(doc(fine).status, "Queued");
      assert.equal(doc(legacyFine).status, "Queued");
      assert.throws(() => submitEInvoice(businessId, adminId, doc(needsTin).id), /Fix the listed issues/);
      await drain();
      assert.deepEqual(sentHashes(doc(needsTin).id), []);
    });

    await tt.test("automatic submission: Send and Send all on a legacy Ready document succeed", async () => {
      settings("auto_on_post");
      try {
        const a = invoice(tinCustomer, [{ unitPrice: "29.00" }]);
        const b = invoice(tinCustomer, [{ unitPrice: "30.00" }]);
        for (const id of [a, b]) {
          // Queued at posting; taken back to Ready as Cancel does, then made pre-v79.
          cancelQueuedEInvoice(businessId, adminId, doc(id).id);
          asBuiltBeforeV79(id);
        }
        submitEInvoice(businessId, adminId, doc(a).id);
        assert.equal(doc(a).status, "Queued");
        // A second click on a queued document still refuses (it is queued once).
        assert.throws(() => submitEInvoice(businessId, adminId, doc(a).id), /cannot be submitted/);
        assert.deepEqual(submitAllReadyEInvoices(businessId, adminId), { queued: 1, skipped: 0 });
        await drain();
        for (const id of [a, b]) {
          assert.equal(doc(id).status, "Accepted");
          assert.ok(hasTin(doc(id).xml_payload!));
        }
      } finally {
        settings("manual");
      }
    });

    await tt.test("a failure during the upgrade is a build error (Needs data, error log), never a failing job", async () => {
      const corrupt = (id: string) => {
        const row = doc(id);
        const canonical = JSON.parse(row.canonical_json!);
        canonical.currency = "USD"; // the generator refuses it
        sqlite.prepare("UPDATE einvoice_documents SET canonical_json = ? WHERE id = ?").run(JSON.stringify(canonical), row.id);
        return row.id;
      };
      const viaSend = invoice(tinCustomer, [{ unitPrice: "31.00" }]);
      asBuiltBeforeV79(viaSend);
      const sendId = corrupt(viaSend);
      assert.throws(() => submitEInvoice(businessId, adminId, sendId), /Fix the listed issues/);
      assert.equal(doc(viaSend).status, "NeedsData");
      assert.deepEqual(errors(doc(viaSend)).map((issue) => issue.ruleId), ["BUILD_ERROR"]);
      assert.equal(doc(viaSend).xml_payload, null);
      assert.ok(getRecentLogs({ businessId, level: "error", limit: 20 }).some((entry) => entry.message === "E-invoice buyer identifier upgrade failed"), "in the error log");

      const viaJob = invoice(tinCustomer, [{ unitPrice: "32.00" }]);
      submitEInvoice(businessId, adminId, doc(viaJob).id);
      asBuiltBeforeV79(viaJob);
      const jobId = corrupt(viaJob);
      await drain();
      assert.equal(doc(viaJob).status, "NeedsData");
      assert.deepEqual(errors(doc(viaJob)).map((issue) => issue.ruleId), ["BUILD_ERROR"]);
      assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM background_jobs WHERE dedupe_key = ? AND kind = ? AND status IN ('pending', 'running', 'failed')").get(jobId, JOB_SUBMIT) as { n: number }).n, 0);
      assert.deepEqual(sentHashes(jobId), []);
    });

    await tt.test("refusals on the Send path come first: nothing is upgraded", () => {
      const id = invoice(tinCustomer, [{ unitPrice: "33.00" }]);
      const legacy = asBuiltBeforeV79(id);
      assert.throws(() => submitEInvoice(businessId, seeded.standard.id, legacy.id), /PERMISSION_DENIED/);
      assert.equal(doc(id).canonical_json, legacy.canonical_json);
      const system = getSystemSqlite();
      const status = (system.prepare(`SELECT account_status AS s FROM "user" WHERE id = ?`).get(adminId) as { s: string }).s;
      system.prepare(`UPDATE "user" SET account_status = 'read_only' WHERE id = ?`).run(adminId);
      try {
        assert.throws(() => submitEInvoice(businessId, adminId, legacy.id), /read-only/);
        assert.throws(() => submitAllReadyEInvoices(businessId, adminId), /read-only/);
      } finally {
        system.prepare(`UPDATE "user" SET account_status = ? WHERE id = ?`).run(status, adminId);
      }
      assert.equal(doc(id).canonical_json, legacy.canonical_json);
      assert.equal(doc(id).status, "Ready");
    });

    await tt.test("e-invoicing module switched off for the account: nothing is sent; the queued job waits", async () => {
      const id = invoice(tinCustomer, [{ unitPrice: "34.00" }]);
      const legacy = asBuiltBeforeV79(id);
      const system = getSystemSqlite();
      const modules = (system.prepare(`SELECT allowed_modules_json AS m FROM "user" WHERE id = ?`).get(adminId) as { m: string | null }).m;
      const withoutEInvoicing = JSON.stringify(["sales", "purchases", "accounting", "banking", "inventory", "reports", "settings"]);
      system.prepare(`UPDATE "user" SET allowed_modules_json = ? WHERE id = ?`).run(withoutEInvoicing, adminId);
      try {
        assert.throws(() => submitEInvoice(businessId, adminId, legacy.id), /PERMISSION_DENIED|e-invoicing/i);
        await drain();
        assert.deepEqual(sentHashes(legacy.id), [], "nothing transmitted while the module is off");
        assert.equal(doc(id).canonical_json, legacy.canonical_json, "a refused Send upgrades nothing");
        assert.equal(doc(id).status, "Ready");
      } finally {
        system.prepare(`UPDATE "user" SET allowed_modules_json = ? WHERE id = ?`).run(modules, adminId);
      }
      // Back on: Send upgrades and sends it.
      submitEInvoice(businessId, adminId, legacy.id);
      await drain();
      assert.equal(doc(id).status, "Accepted");
      assert.ok(hasTin(doc(id).xml_payload!));
    });
  });

  await t.test("v79 data migration: predefined endpoints and TINs leave the electronic address; open report-by dates are recomputed", () => {
    sqlite.prepare("DELETE FROM data_migration_log WHERE migration_version = 79").run();
    const raw = (name: string, values: { trn?: string | null; country?: string | null; address: string; scheme?: string | null }) => {
      const id = customer(name, { trn: values.trn ?? "", ...licence });
      sqlite.prepare("UPDATE customers SET country_code = ?, electronic_address = ?, electronic_address_scheme = ?, tin = NULL, einvoice_delivery = 'network' WHERE id = ?")
        .run(values.country === undefined ? "AE" : values.country, values.address, values.scheme === undefined ? "0235" : values.scheme, id);
      return id;
    };
    const on98 = raw("Old 98", { address: "9900000098" });
    const on97 = raw("Old 97", { address: " 9900000097 ", scheme: null, trn: "100234567800003" });
    const on99 = raw("Old 99", { address: "9900000099", country: "GB" });
    const sameAsTrn = raw("Old TIN equal", { address: "1002345678", trn: "100234567800003" });
    const groupMember = raw("Old group member", { address: "1112223334", trn: "100234567800003" });
    const noTrn = raw("Old TIN only", { address: "1987654321", country: null });
    const gln = raw("Old GLN", { address: "5901234123457", scheme: "0088", trn: "100234567800003" });
    const abroad = raw("Old abroad", { address: "1444555666", country: "GB" });
    const notTin = raw("Old other number", { address: "0123456789", trn: "100234567800003" });

    // Report-by dates as stored before v79 (14 business days), on documents in every state.
    const buyer = customer("Migrated Deadline LLC", { trn: "100234567800003", ...licence });
    const ready380 = invoice(buyer, [{ unitPrice: "10.00" }], "2026-12-24");
    const ready480 = invoice(buyer, [{ unitPrice: "10.00", taxCodeId: exempt }], "2026-12-24");
    const needsData381 = creditNote(buyer, ready380, [{ unitPrice: "1.00" }], "2026-12-24");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'NeedsData' WHERE id = ?").run(doc(needsData381, "sales_credit_note").id);
    const submitted380 = invoice(buyer, [{ unitPrice: "11.00" }], "2026-12-24");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Submitted', attempt_count = 1 WHERE id = ?").run(doc(submitted380).id);
    const rejectedAfterSend = invoice(buyer, [{ unitPrice: "12.00" }], "2026-12-24");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Rejected', rejection_stage = 'reporting' WHERE id = ?").run(doc(rejectedAfterSend).id);
    const failed380 = invoice(buyer, [{ unitPrice: "13.00" }], "2026-12-24");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Failed', attempt_count = 1 WHERE id = ?").run(doc(failed380).id);
    const accepted380 = invoice(buyer, [{ unitPrice: "14.00" }], "2026-12-24");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Accepted', attempt_count = 1 WHERE id = ?").run(doc(accepted380).id);
    const notApplicable380 = invoice(buyer, [{ unitPrice: "15.00" }], "2026-12-24");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'NotApplicable' WHERE id = ?").run(doc(notApplicable380).id);
    for (const row of [doc(ready380), doc(ready480), doc(needsData381, "sales_credit_note"), doc(submitted380), doc(rejectedAfterSend), doc(failed380), doc(accepted380), doc(notApplicable380)]) {
      sqlite.prepare("UPDATE einvoice_documents SET report_due_date = '2027-01-13' WHERE id = ?").run(row.id);
    }
    const payloadsBefore = new Map([ready380, failed380, submitted380].map((id) => [id, doc(id).payload_hash]));

    migrateCustomerTinAndEInvoiceDelivery(sqlite);

    const state = (id: string) => {
      const row = getCustomer(businessId, adminId, id)!;
      return { tin: row.tin, delivery: row.einvoiceDelivery, address: row.electronicAddress, scheme: row.electronicAddressScheme };
    };
    assert.deepEqual(state(on98), { tin: null, delivery: "not_on_einvoicing", address: null, scheme: null });
    assert.deepEqual(state(on97), { tin: null, delivery: "deemed_supply", address: null, scheme: null });
    assert.deepEqual(state(on99), { tin: null, delivery: "export_not_on_peppol", address: null, scheme: null });
    assert.deepEqual(state(sameAsTrn), { tin: null, delivery: "network", address: null, scheme: null });
    assert.deepEqual(state(groupMember), { tin: "1112223334", delivery: "network", address: null, scheme: null });
    assert.deepEqual(state(noTrn), { tin: "1987654321", delivery: "network", address: null, scheme: null });
    assert.deepEqual(state(gln), { tin: null, delivery: "network", address: "5901234123457", scheme: "0088" });
    assert.deepEqual(state(abroad), { tin: null, delivery: "network", address: "1444555666", scheme: "0235" });
    assert.deepEqual(state(notTin), { tin: null, delivery: "network", address: "0123456789", scheme: "0235" });
    // The electronic address each e-invoice carries is what it was before.
    const endpoint = (id: string) => readBuyerParty(sqlite, id)!.endpoint;
    assert.deepEqual(endpoint(on98), { scheme: "0235", id: "9900000098" });
    assert.deepEqual(endpoint(on97), { scheme: "0235", id: "9900000097" });
    assert.deepEqual(endpoint(sameAsTrn), { scheme: "0235", id: "1002345678" });
    assert.deepEqual(endpoint(groupMember), { scheme: "0235", id: "1112223334" });
    assert.deepEqual(endpoint(noTrn), { scheme: "0235", id: "1987654321" });
    assert.deepEqual(endpoint(gln), { scheme: "0088", id: "5901234123457" });
    // ... and the buyer without a TRN is now identified by its TIN, not its licence.
    assert.equal(readBuyerParty(sqlite, noTrn)!.identifier, "1987654321");
    assert.equal(readBuyerParty(sqlite, on98)!.identifier, null, "a 98 customer with no TRN and no TIN needs its TIN (needs data)");

    const logged = sqlite.prepare("SELECT entity_type, entity_id, field, kept_value, dropped_value FROM data_migration_log WHERE migration_version = 79").all() as { entity_type: string; entity_id: string; field: string; kept_value: string | null; dropped_value: string }[];
    const customerLog = (id: string) => logged.filter((entry) => entry.entity_id === id).map(({ kept_value, dropped_value }) => [kept_value, dropped_value]);
    assert.deepEqual(customerLog(on98), [["einvoice_delivery=not_on_einvoicing", "0235:9900000098"]]);
    assert.deepEqual(customerLog(on97), [["einvoice_delivery=deemed_supply", "0235:9900000097"]]);
    assert.deepEqual(customerLog(sameAsTrn), [[null, "0235:1002345678"]]);
    assert.deepEqual(customerLog(groupMember), [["tin=1112223334", "0235:1112223334"]]);
    for (const untouched of [gln, abroad, notTin]) assert.deepEqual(customerLog(untouched), []);

    // Open tax invoices and tax credit notes (every status the register treats as open, sent ones included): 14 calendar days.
    // 480 / 81, accepted and not applicable: unchanged.
    assert.equal(doc(ready380).report_due_date, "2027-01-07");
    assert.equal(doc(needsData381, "sales_credit_note").report_due_date, "2027-01-07");
    assert.equal(doc(failed380).report_due_date, "2027-01-07");
    assert.equal(doc(submitted380).report_due_date, "2027-01-07");
    assert.equal(doc(rejectedAfterSend).report_due_date, "2027-01-07");
    assert.equal(doc(ready480).report_due_date, "2027-01-13");
    assert.equal(doc(accepted380).report_due_date, "2027-01-13");
    assert.equal(doc(notApplicable380).report_due_date, "2027-01-13");
    assert.deepEqual(customerLog(doc(ready380).id), [["2027-01-07", "2027-01-13"]]);
    for (const [id, hash] of payloadsBefore) assert.equal(doc(id).payload_hash, hash, "no payload is rebuilt by the migration");

    // Running it again changes nothing more.
    const count = logged.length;
    migrateCustomerTinAndEInvoiceDelivery(sqlite);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM data_migration_log WHERE migration_version = 79").get() as { n: number }).n, count);
  });

  await t.test("v79 on a database from before it: adds the columns (with the delivery check) and keeps every row", () => {
    const db = new Database(":memory:");
    migrateBusinessDatabase(db, "v79 test");
    db.exec("ALTER TABLE customers DROP COLUMN einvoice_delivery; ALTER TABLE customers DROP COLUMN tin");
    const now = new Date().toISOString();
    db.prepare("INSERT INTO customers (id, name, electronic_address, electronic_address_scheme, country_code, created_at, updated_at) VALUES ('c1', 'Old', '9900000098', '0235', 'AE', ?, ?)").run(now, now);
    migrateCustomerTinAndEInvoiceDelivery(db);
    assert.deepEqual(db.prepare("SELECT tin, einvoice_delivery, electronic_address FROM customers WHERE id = 'c1'").get(), { tin: null, einvoice_delivery: "not_on_einvoicing", electronic_address: null });
    db.prepare("INSERT INTO customers (id, name, created_at, updated_at) VALUES ('c2', 'New', ?, ?)").run(now, now);
    assert.equal((db.prepare("SELECT einvoice_delivery AS d FROM customers WHERE id = 'c2'").get() as { d: string }).d, "network");
    assert.throws(() => db.prepare("UPDATE customers SET einvoice_delivery = 'fax' WHERE id = 'c2'").run(), /CHECK constraint/);
    db.close();
  });
});
