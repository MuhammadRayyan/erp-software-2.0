import { getBusinessTodayIso } from "../../src/core/format";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { existsSync, mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-einv-phase1-")),
  BETTER_AUTH_SECRET: "einvoicing-phase1-test-secret",
  NODE_ENV: "test",
  ERP_EINVOICE_VALIDATION: "inline",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { claimDueJobs, completeJob, failJob } = await import("../../src/core/jobs/job-queue");
const { createCustomer, updateCustomer } = await import("../../src/modules/customers/customer-service");
const { createInvoice, updateInvoice, getInvoice, voidInvoice } = await import("../../src/modules/sales-invoices/invoice-service");
const { saveCreditNote, cancelInvoiceWithCreditNote } = await import("../../src/modules/sales-credit-notes/credit-note-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { saveInventoryItem } = await import("../../src/modules/inventory/inventory-item-service");
const { saveEInvoiceSettings } = await import("../../src/modules/einvoicing/settings-service");
const { getEInvoiceDocumentBySource, parseValidation, JOB_SUBMIT, JOB_POLL, JOB_VALIDATE } = await import("../../src/modules/einvoicing/outbox/document-service");
const { handleSubmitJob, handlePollJob, handleValidateJob } = await import("../../src/modules/einvoicing/outbox/processor");
const { submitEInvoice, retryEInvoice, recheckEInvoice, cancelQueuedEInvoice, releaseHeldEInvoice, listEInvoiceRegister, getEInvoicePanel, eInvoiceStatusesForList, getEInvoiceXml, submitReadyEInvoices } = await import("../../src/modules/einvoicing/einvoice-service");
const { validatePintAe, pintArtefactsAvailable } = await import("../../src/modules/einvoicing/pint-ae/validator");
const { SourceLockedError } = await import("../../src/modules/documents/source-mutability");

const HAS_VALIDATOR = pintArtefactsAvailable("1.0.5");
/** Optional UBL 2.1 XSD check: set ERP_UBL_XSD_DIR to the folder holding maindoc/UBL-Invoice-2.1.xsd and have xmllint installed. */
const XSD_DIR = process.env.ERP_UBL_XSD_DIR;
const HAS_XSD = Boolean(XSD_DIR && existsSync(path.join(XSD_DIR, "maindoc", "UBL-Invoice-2.1.xsd")));
const scratch = mkdtempSync(path.join(tmpdir(), "einv-xml-"));

function assertOfficiallyValid(xml: string, label: string, version = "1.0.5") {
  if (pintArtefactsAvailable(version)) {
    const result = validatePintAe(version, xml);
    const fatal = result.issues.filter((issue) => issue.flag === "fatal");
    assert.deepEqual(fatal.map((issue) => `${issue.ruleId}: ${issue.message}`), [], `${label}: official PINT AE ${version} Schematron`);
  }
  if (HAS_XSD) {
    const file = path.join(scratch, `${label.replace(/\W+/g, "_")}.xml`);
    writeFileSync(file, xml);
    const schema = path.join(XSD_DIR!, "maindoc", xml.includes("<CreditNote") ? "UBL-CreditNote-2.1.xsd" : "UBL-Invoice-2.1.xsd");
    execFileSync("xmllint", ["--noout", "--schema", schema, file], { stdio: "pipe" });
  }
}

test("E-invoicing Phase 1: snapshot, readiness, XML, outbox, guard", async (t) => {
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
  sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = 'DL8.46.1' WHERE id = ?").run(exempt);
  const bank = (sqlite.prepare("SELECT id FROM bank_accounts WHERE is_active = 1 LIMIT 1").get() as { id: string }).id;
  sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456' WHERE id = ?").run(bank);
  sqlite.prepare(`UPDATE business_profile SET legal_name = 'Northstar Technical Services LLC', company_registration_number = '112345678900003',
    address_line_1 = '1 Sheikh Zayed Road', city = 'Dubai', state_or_emirate = 'dubai', country_code = 'AE'`).run();
  const goodsUnit = (sqlite.prepare("SELECT id FROM units_of_measure WHERE unece_code = 'H87' LIMIT 1").get() as { id: string } | undefined)?.id
    ?? (sqlite.prepare("SELECT id FROM units_of_measure WHERE is_default = 1").get() as { id: string }).id;
  const itemAccounts = sqlite.prepare("SELECT default_inventory_asset_account_id AS asset, default_cost_of_sales_account_id AS cogs FROM business_accounting_settings").get() as { asset: string; cogs: string };
  const item = (name: string, itemType: "G" | "S" | "B", codes: { hsCode?: string; serviceAccountingCode?: string } = {}) => saveInventoryItem(businessId, adminId, {
    name, sku: name.toUpperCase().replace(/\W+/g, "-"), unitId: goodsUnit, itemType, hsCode: codes.hsCode ?? "", serviceAccountingCode: codes.serviceAccountingCode ?? "",
    salesAccountId: salesAccount, inventoryAssetAccountId: itemAccounts.asset, costOfSalesAccountId: itemAccounts.cogs, isActive: true,
  });
  const laptop = item("Laptop", "G", { hsCode: "847130" });
  const support = item("Support plan", "S", { serviceAccountingCode: "998313" });
  const kit = item("Install kit", "B", { hsCode: "847330", serviceAccountingCode: "998719" });

  const customerId = createCustomer(businessId, adminId, {
    name: "Gulf Buyer", trn: "100234567800003", countryCode: "AE",
    addressLine1: "22 Corniche Road", city: "Abu Dhabi", countrySubdivision: "abu_dhabi",
    legalRegistrationIdentifier: "CN-1234567", legalRegistrationType: "TL", legalRegistrationAuthority: "Abu Dhabi DED",
  } as never);

  type Line = { description?: string; quantity?: string; unitPrice: string; taxCodeId?: string; itemId?: string; discountType?: "none" | "percentage" | "fixed"; discountValue?: string };
  const invoiceInput = (lines: Line[], extra: Record<string, unknown> = {}) => ({
    customerId, invoiceDate: "2026-11-20", dueDate: "2026-12-20", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
    paymentMeansCode: "30", paymentBankAccountId: bank, ...extra,
    lines: lines.map((line) => ({
      description: line.description ?? "Service", quantity: line.quantity ?? "1", unitPrice: line.unitPrice, salesAccountId: salesAccount,
      taxCodeId: line.taxCodeId ?? vat5, itemId: line.itemId ?? "", discountType: line.discountType ?? "none", discountValue: line.discountValue ?? "0",
    })),
  }) as never;
  const post = (lines: Line[], extra: Record<string, unknown> = {}) => createInvoice(businessId, adminId, invoiceInput(lines, extra), "post");
  const doc = (sourceId: string, sourceType: "sales_invoice" | "sales_credit_note" = "sales_invoice") => getEInvoiceDocumentBySource(sqlite, sourceType, sourceId)!;
  const enable = (overrides: Record<string, unknown> = {}) => saveEInvoiceSettings(businessId, adminId, {
    enabled: true, aspEnvironment: "mock", submissionMode: "manual", mockScenario: "accepted",
    legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "30", defaultPaymentBankAccountId: bank, ...overrides,
  } as never);

  /** Runs due e-invoice jobs like the background runner, at a chosen time. */
  async function drain(now = new Date(), rounds = 5) {
    for (let round = 0; round < rounds; round++) {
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
  const later = (minutes: number) => new Date(Date.now() + minutes * 60_000);

  await t.test("the committed golden XML files pass the official Schematron of their release", () => {
    const fixtures = path.join(import.meta.dirname, "..", "unit", "fixtures", "einvoicing");
    assertOfficiallyValid(readFileSync(path.join(fixtures, "golden-invoice-1.0.4.xml"), "utf8"), "golden invoice 1.0.4", "1.0.4");
    for (const name of ["golden-invoice-1.0.5.xml", "golden-credit-note-1.0.5.xml"]) {
      assertOfficiallyValid(readFileSync(path.join(fixtures, name), "utf8"), name);
    }
  });

  await t.test("disabled e-invoicing creates no e-invoice rows", () => {
    const id = post([{ unitPrice: "100.00" }]);
    assert.equal(getEInvoiceDocumentBySource(sqlite, "sales_invoice", id), undefined);
  });

  enable();

  await t.test("supported scenarios produce XML that passes the official Schematron", () => {
    const scenarios: [string, Line[], Record<string, unknown>?][] = [
      ["standard 5% with goods, services and both", [
        { itemId: laptop, description: "Laptop 14 inch", quantity: "2", unitPrice: "3500.00" },
        { itemId: support, description: "Annual support", unitPrice: "1200.00" },
        { itemId: kit, description: "Installation kit", quantity: "3", unitPrice: "75.50" },
      ]],
      ["mixed categories S, Z, E, O", [
        { unitPrice: "1000.00" },
        { unitPrice: "250.00", taxCodeId: zero },
        { unitPrice: "300.00", taxCodeId: exempt, description: "Exempt financial service" },
        { unitPrice: "50.00", taxCodeId: outOfScope, description: "Disbursement" },
      ]],
      ["line discounts (percentage and fixed) with fractional quantities", [
        { quantity: "2.5", unitPrice: "100.00", discountType: "percentage", discountValue: "10" },
        { quantity: "0.3333", unitPrice: "19.99", discountType: "fixed", discountValue: "1.25" },
        { quantity: "7", unitPrice: "3.33", discountType: "percentage", discountValue: "12.5", taxCodeId: zero },
      ]],
      ["tax-inclusive prices with discounts", [
        { quantity: "3", unitPrice: "105.00", discountType: "percentage", discountValue: "5" },
        { quantity: "1.75", unitPrice: "49.99", discountType: "fixed", discountValue: "2.00" },
        { unitPrice: "80.00", taxCodeId: zero },
      ], { amountsIncludeTax: true }],
      ["many standard-rated lines (category VAT)", Array.from({ length: 40 }, (_, i) => ({ description: `Line ${i + 1}`, quantity: "1", unitPrice: (0.1 + i * 0.37).toFixed(2) }))],
      ["out-of-scope invoice (480): only exempt and out-of-scope lines", [
        { unitPrice: "500.00", taxCodeId: exempt },
        { unitPrice: "20.00", taxCodeId: outOfScope },
      ]],
      ["VAT point before the issue date, PO number and payment terms", [{ unitPrice: "640.00" }], { taxDate: "2026-11-18", reference: "PO-7781", terms: "Payable within 30 days" }],
      ["card payment", [{ unitPrice: "99.00" }], { paymentMeansCode: "54", paymentBankAccountId: "" }],
      ["discount on the total (percentage) over S, Z, E and O lines with line discounts", [
        { quantity: "2.5", unitPrice: "100.00", discountType: "percentage", discountValue: "10" },
        { unitPrice: "250.00", taxCodeId: zero },
        { unitPrice: "300.00", taxCodeId: exempt, description: "Exempt financial service" },
        { unitPrice: "50.00", taxCodeId: outOfScope, description: "Disbursement" },
      ], { documentDiscountType: "percentage", documentDiscountValue: "7.5" }],
      ["discount on the total (fixed) with odd fils over many lines", Array.from({ length: 13 }, (_, i) => ({ description: `Line ${i + 1}`, quantity: "1", unitPrice: (0.1 + i * 0.37).toFixed(2) })), { documentDiscountType: "fixed", documentDiscountValue: "1.01" }],
      ["discount on the total, tax-inclusive prices", [
        { quantity: "3", unitPrice: "105.00", discountType: "percentage", discountValue: "5" },
        { quantity: "1.75", unitPrice: "49.99" },
        { unitPrice: "80.00", taxCodeId: zero },
      ], { amountsIncludeTax: true, documentDiscountType: "fixed", documentDiscountValue: "25.25" }],
    ];
    for (const [label, lines, extra] of scenarios) {
      const id = post(lines, extra);
      const row = doc(id);
      assert.equal(row.status, "Ready", `${label}: ${JSON.stringify(parseValidation(row.validation_json).readiness.filter((i) => i.severity === "error"))}`);
      assert.ok(row.xml_payload && row.payload_hash, `${label}: XML stored`);
      assertOfficiallyValid(row.xml_payload!, label);
      if (label.startsWith("out-of-scope")) assert.match(row.xml_payload!, /<cbc:InvoiceTypeCode>480</);
      if (label.startsWith("discount on the total")) {
        assert.match(row.xml_payload!, /<cac:AllowanceCharge>\s*<cbc:ChargeIndicator>false<\/cbc:ChargeIndicator>\s*<cbc:AllowanceChargeReasonCode>95</, `${label}: document level allowance`);
        assert.match(row.xml_payload!, /<cbc:AllowanceTotalAmount currencyID="AED">/, `${label}: allowance total`);
      }
      if (label.startsWith("VAT point")) assert.match(row.xml_payload!, /<cbc:TaxPointDate>2026-11-18</);
      // Tax invoices (380): the VAT Law's 14 calendar days from the date of supply; commercial invoices (480): 14 business days.
      const due = label.startsWith("out-of-scope") ? "2026-12-10" : label.startsWith("VAT point") ? "2026-12-02" : "2026-12-04";
      assert.equal(row.report_due_date, due, `${label}: report-by date from the VAT point date`);
    }
  });

  await t.test("credit notes (381, 81 and cancellation) pass the official Schematron", () => {
    const invoiceId = post([{ itemId: laptop, description: "Laptop", quantity: "2", unitPrice: "3500.00" }, { unitPrice: "100.00", taxCodeId: exempt }]);
    const partial = saveCreditNote(businessId, adminId, {
      customerId, sourceInvoiceId: invoiceId, date: "2026-11-25", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      reason: "Damaged unit returned", einvoiceReasonCode: "DL8.61.1.B",
      lines: [{ itemId: laptop, description: "Laptop returned", quantity: "1", unitPrice: "3500.00", salesAccountId: salesAccount, taxCodeId: vat5 }],
    } as never, "post");
    const note = doc(partial, "sales_credit_note");
    assert.equal(note.status, "Ready", JSON.stringify(parseValidation(note.validation_json).readiness));
    assert.match(note.xml_payload!, /<CreditNote /);
    assert.match(note.xml_payload!, /<cbc:CreditNoteTypeCode>381</);
    assert.match(note.xml_payload!, /<cbc:ResponseCode>DL8.61.1.B</);
    assertOfficiallyValid(note.xml_payload!, "credit note 381");
    assert.ok(!note.xml_payload!.includes("TaxPointDate"), "no VAT point date on credit notes (ibr-124-ae)");

    const exemptOnly = saveCreditNote(businessId, adminId, {
      customerId, sourceInvoiceId: invoiceId, date: "2026-11-25", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      einvoiceReasonCode: "DL8.61.1.E",
      lines: [{ description: "Exempt fee refund", quantity: "1", unitPrice: "100.00", salesAccountId: salesAccount, taxCodeId: exempt }],
    } as never, "post");
    assert.match(doc(exemptOnly, "sales_credit_note").xml_payload!, /<cbc:CreditNoteTypeCode>81</);
    assertOfficiallyValid(doc(exemptOnly, "sales_credit_note").xml_payload!, "credit note 81");

    const other = post([{ unitPrice: "400.00" }]);
    const cancellation = cancelInvoiceWithCreditNote(businessId, adminId, other);
    assert.equal(doc(cancellation, "sales_credit_note").status, "Ready");
    assertOfficiallyValid(doc(cancellation, "sales_credit_note").xml_payload!, "cancellation credit note");
  });

  await t.test("readiness: missing data gives NeedsData, fixing it and re-checking gives Ready", () => {
    const bare = createCustomer(businessId, adminId, { name: "Bare Customer LLC", countryCode: "AE" } as never);
    const id = createInvoice(businessId, adminId, invoiceInput([{ itemId: support, description: "Support", unitPrice: "10.00" }], { customerId: bare }), "post");
    const row = doc(id);
    assert.equal(row.status, "NeedsData");
    const rules = parseValidation(row.validation_json).readiness.filter((i) => i.severity === "error").map((i) => i.ruleId).sort();
    assert.deepEqual(rules, ["BUYER_ADDRESS_CITY", "BUYER_ADDRESS_LINE", "BUYER_EMIRATE", "BUYER_ENDPOINT"]);
    assert.equal(row.xml_payload, null);
    updateCustomer(businessId, adminId, bare, { name: "Bare Customer LLC", countryCode: "AE", trn: "100345678900003", addressLine1: "5 Al Wasl Road", city: "Dubai", countrySubdivision: "dubai" } as never);
    assert.equal(doc(id).status, "NeedsData", "saving the customer only queues the check (outbox/refresh.ts)");
    const result = recheckEInvoice(businessId, adminId, "sales_invoice", id);
    assert.equal(result.status, "Ready");
    assert.equal(doc(id).uuid, row.uuid, "the UUID is kept across rebuilds");
  });

  await t.test("readiness catches item, unit, tax-code, credit-note and payment gaps", () => {
    // PINT AE 1.0.5: a service without a service accounting code is complete as it is (ibr-185-ae removed).
    const bareService = item("Unclassified service", "S");
    const id = post([{ itemId: bareService, description: "Service", unitPrice: "10.00" }], { paymentMeansCode: "30", paymentBankAccountId: "" });
    const readiness = parseValidation(doc(id).validation_json).readiness;
    assert.ok(!readiness.some((i) => i.ruleId === "LINE_SERVICE_CODE"));
    assert.equal(doc(id).status, "Ready");
    const bareGoods = item("Unclassified goods", "G");
    const goods = post([{ itemId: bareGoods, description: "Goods", unitPrice: "10.00" }]);
    assert.equal(doc(goods).status, "Ready", "an HS code is optional");
    assert.doesNotMatch(doc(goods).xml_payload!, /CommodityClassification/);
    // The PDF falls back to the main bank account; so does the e-invoice. Without any IBAN the credit transfer has no account.
    sqlite.prepare("UPDATE business_einvoice_settings SET default_payment_bank_account_id = NULL").run();
    sqlite.prepare("UPDATE bank_accounts SET iban = NULL WHERE is_cash_account = 0").run();
    recheckEInvoice(businessId, adminId, "sales_invoice", id);
    assert.ok(parseValidation(doc(id).validation_json).readiness.some((i) => i.ruleId === "PAYMENT_ACCOUNT"));
    sqlite.prepare("UPDATE bank_accounts SET iban = 'AE070331234567890123456' WHERE id = ?").run(bank);
    enable();

    sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = NULL WHERE id = ?").run(exempt);
    const exemptInvoice = post([{ unitPrice: "100.00" }, { unitPrice: "10.00", taxCodeId: exempt }]);
    assert.ok(parseValidation(doc(exemptInvoice).validation_json).readiness.some((i) => i.ruleId === "LINE_EXEMPTION_REASON"));
    sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = 'DL8.46.1' WHERE id = ?").run(exempt);

    const noReason = saveCreditNote(businessId, adminId, {
      customerId, einvoiceReasonCode: "DL8.61.1.D", sourceInvoiceId: post([{ unitPrice: "50.00" }]), date: "2026-11-25", currencyCode: "AED", exchangeRateToBase: "1", amountsIncludeTax: false,
      lines: [{ description: "Refund", quantity: "1", unitPrice: "10.00", salesAccountId: salesAccount, taxCodeId: vat5 }],
    } as never, "post");
    // One posted before a reason was asked for.
    sqlite.prepare("UPDATE sales_credit_notes SET einvoice_reason_code = NULL WHERE id = ?").run(noReason);
    recheckEInvoice(businessId, adminId, "sales_credit_note", noReason);
    assert.ok(parseValidation(doc(noReason, "sales_credit_note").validation_json).readiness.some((i) => i.ruleId === "CREDIT_REASON"));

    const noCodeUnit = (sqlite.prepare("SELECT id FROM units_of_measure WHERE is_default = 1").get() as { id: string }).id;
    sqlite.prepare("UPDATE units_of_measure SET unece_code = NULL WHERE id = ?").run(noCodeUnit);
    const unitless = post([{ unitPrice: "10.00" }]);
    assert.equal(doc(unitless).status, "Ready");
    assert.match(doc(unitless).xml_payload!, /<cbc:InvoicedQuantity unitCode="C62">/, "a unit without a code is sent as one");
    sqlite.prepare("UPDATE units_of_measure SET unece_code = 'C62' WHERE id = ?").run(noCodeUnit);
  });

  await t.test("not applicable: consumer customers; a foreign-currency invoice is not", () => {
    const consumer = createCustomer(businessId, adminId, { name: "Walk-in", countryCode: "AE", einvoicePartyKind: "consumer" } as never);
    const b2c = createInvoice(businessId, adminId, invoiceInput([{ unitPrice: "10.00" }], { customerId: consumer }), "post");
    assert.equal(doc(b2c).status, "NotApplicable");
    assert.match(doc(b2c).not_applicable_reason!, /Private person/);

    const usd = (sqlite.prepare("SELECT id FROM customers WHERE name = 'Orion Export Services'").get() as { id: string }).id;
    const rate = sqlite.prepare("SELECT rate_date FROM exchange_rates WHERE currency_code = 'USD' AND source = 'CBUAE' LIMIT 1").get() as { rate_date: string };
    const fx = createInvoice(businessId, adminId, invoiceInput([{ unitPrice: "10.00", taxCodeId: zero }], {
      customerId: usd, currencyCode: "USD", exchangeRateToBase: "3.672500", exchangeRateDate: rate.rate_date, exchangeRateSource: "CBUAE", invoiceDate: rate.rate_date, dueDate: rate.rate_date,
    }), "post");
    // Foreign currency is e-invoiced since v88 (tests/accounting/einvoicing-more-cases.test.ts covers it).
    assert.notEqual(doc(fx).status, "NotApplicable");
    assert.match(doc(fx).canonical_json!, /"currency":"USD","taxCurrency":"AED","fx":\{"rate":"3.6725",/);
    assert.deepEqual([doc(b2c).not_applicable_code, doc(fx).not_applicable_code], ["consumer", null]);
  });

  await t.test("buyer not on UAE e-invoicing (9900000098) without a TRN is identified by its TIN, never its registration number", () => {
    const offNetwork = createCustomer(businessId, adminId, {
      name: "Small Shop", countryCode: "AE", addressLine1: "Shop 4, Souk", city: "Sharjah", countrySubdivision: "sharjah",
      einvoiceDelivery: "not_on_einvoicing", tin: "1987654321", legalRegistrationIdentifier: "SHJ-55821", legalRegistrationType: "TL", legalRegistrationAuthority: "Sharjah SEDD",
    } as never);
    const id = createInvoice(businessId, adminId, invoiceInput([{ unitPrice: "210.00" }], { customerId: offNetwork }), "post");
    assert.equal(doc(id).status, "Ready", JSON.stringify(parseValidation(doc(id).validation_json).readiness));
    assert.match(doc(id).xml_payload!, /<cbc:EndpointID schemeID="0235">9900000098</);
    assert.match(doc(id).xml_payload!, /<cac:PartyIdentification>\s*<cbc:ID schemeID="0235">1987654321<\/cbc:ID>/);
    assert.doesNotMatch(doc(id).xml_payload!, /<cac:PartyIdentification>\s*<cbc:ID[^>]*>SHJ-55821</);
    assertOfficiallyValid(doc(id).xml_payload!, "predefined endpoint 98");
  });

  await t.test("validation job records the official result", async () => {
    const id = post([{ unitPrice: "77.00" }]);
    assert.equal(parseValidation(doc(id).validation_json).schematron?.status, "pending");
    await drain();
    const schematron = parseValidation(doc(id).validation_json).schematron!;
    assert.equal(schematron.status, HAS_VALIDATOR ? "passed" : "unavailable");
    assert.equal(schematron.payloadHash, doc(id).payload_hash);
  });

  await t.test("submit → mock accepted; the document is then locked in the service and in the database", async () => {
    const id = post([{ unitPrice: "300.00" }]);
    const row = doc(id);
    submitEInvoice(businessId, adminId, row.id);
    assert.equal(doc(id).status, "Queued");
    assert.throws(() => updateInvoice(businessId, adminId, id, invoiceInput([{ unitPrice: "301.00" }]), "post"), SourceLockedError, "a queued document cannot be edited");
    await drain();
    const accepted = doc(id);
    assert.equal(accepted.status, "Accepted");
    assert.match(accepted.provider_document_id!, /^MOCK-/);
    const attempts = sqlite.prepare("SELECT status, idempotency_key, payload_hash FROM einvoice_submissions WHERE document_id = ?").all(row.id) as { status: string; idempotency_key: string; payload_hash: string }[];
    assert.deepEqual(attempts.map((a) => a.status), ["Accepted"]);
    assert.equal(attempts[0].idempotency_key, `${row.uuid}:${row.payload_hash}`);

    assert.throws(() => updateInvoice(businessId, adminId, id, invoiceInput([{ unitPrice: "350.00" }]), "post"), /Delivered as an e-invoice/);
    assert.throws(() => voidInvoice(businessId, adminId, id), /Delivered as an e-invoice/);
    // Database backstop: direct writes are refused too.
    assert.throws(() => sqlite.prepare("UPDATE sales_invoices SET total_minor = 1 WHERE id = ?").run(id), /submitted as an e-invoice/);
    assert.throws(() => sqlite.prepare("UPDATE sales_invoice_lines SET unit_price_minor = 1 WHERE invoice_id = ?").run(id), /submitted as an e-invoice/);
    assert.throws(() => sqlite.prepare("DELETE FROM sales_invoice_lines WHERE invoice_id = ?").run(id), /submitted as an e-invoice/);
    assert.throws(() => sqlite.prepare("UPDATE einvoice_documents SET xml_payload = '<x/>' WHERE id = ?").run(row.id), /cannot be changed/);
    // Internal re-coding (ledger account) stays possible.
    const line = (sqlite.prepare("SELECT id FROM sales_invoice_lines WHERE invoice_id = ?").get(id) as { id: string }).id;
    const otherIncome = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 AND id <> ? LIMIT 1").get(salesAccount) as { id: string }).id;
    recodeSelectedLines(businessId, adminId, { lines: [{ lineId: line, sourceType: "sales_invoice", sourceId: id }], action: { type: "account", targetAccountId: otherIncome } } as never);
    assert.throws(() => recodeSelectedLines(businessId, adminId, { lines: [{ lineId: line, sourceType: "sales_invoice", sourceId: id }], action: { type: "taxCode", targetTaxCodeId: zero } }), SourceLockedError);
    // The correction path still works.
    const credit = cancelInvoiceWithCreditNote(businessId, adminId, id);
    assert.equal(doc(credit, "sales_credit_note").status, "Ready");
  });

  await t.test("customer edits after posting do not change the XML; amendments while Ready rebuild it", () => {
    const id = post([{ unitPrice: "120.00" }]);
    const before = doc(id);
    updateCustomer(businessId, adminId, customerId, {
      name: "Gulf Buyer Trading LLC (renamed)", trn: "100234567800003", countryCode: "AE",
      addressLine1: "99 New Street", city: "Abu Dhabi", countrySubdivision: "abu_dhabi",
      legalRegistrationIdentifier: "CN-1234567", legalRegistrationType: "TL", legalRegistrationAuthority: "Abu Dhabi DED",
    } as never);
    assert.equal(doc(id).xml_payload, before.xml_payload);
    assert.ok(!doc(id).xml_payload!.includes("renamed"));
    updateInvoice(businessId, adminId, id, invoiceInput([{ unitPrice: "125.00" }]), "post");
    const after = doc(id);
    assert.equal(after.status, "Ready");
    assert.notEqual(after.payload_hash, before.payload_hash);
    assert.equal(after.uuid, before.uuid);
    assert.match(after.xml_payload!, /125\.00/);
    assert.match(after.xml_payload!, /renamed/, "an amendment reads the master data again");
  });

  await t.test("voiding an unsent document makes its e-invoice not applicable", () => {
    const id = post([{ unitPrice: "60.00" }]);
    voidInvoice(businessId, adminId, id);
    assert.equal(doc(id).status, "NotApplicable");
    assert.match(doc(id).not_applicable_reason!, /cancelled/i);
  });

  await t.test("delayed acceptance is resolved by polling", async () => {
    enable({ mockScenario: "delayed_acceptance" });
    const id = post([{ unitPrice: "88.00" }]);
    submitEInvoice(businessId, adminId, doc(id).id);
    await drain();
    assert.equal(doc(id).status, "Submitted");
    await drain(later(1));
    assert.equal(doc(id).status, "Submitted", "first status check: still pending");
    await drain(later(5));
    assert.equal(doc(id).status, "Accepted");
  });

  await t.test("provider (validation) rejection: editable, rebuilt and resent", async () => {
    enable({ mockScenario: "provider_rejected" });
    const id = post([{ unitPrice: "90.00" }]);
    submitEInvoice(businessId, adminId, doc(id).id);
    await drain();
    assert.equal(doc(id).status, "Rejected");
    assert.equal(doc(id).rejection_stage, "provider");
    enable({ mockScenario: "accepted" });
    updateInvoice(businessId, adminId, id, invoiceInput([{ unitPrice: "91.00" }]), "post");
    assert.equal(doc(id).status, "Ready");
    submitEInvoice(businessId, adminId, doc(id).id);
    await drain();
    assert.equal(doc(id).status, "Accepted");
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_submissions WHERE document_id = ?").get(doc(id).id) as { n: number }).n, 2);
  });

  await t.test("rejection after transmission (reporting): locked, credit note required", async () => {
    enable({ mockScenario: "reporting_rejected" });
    const id = post([{ unitPrice: "95.00" }]);
    submitEInvoice(businessId, adminId, doc(id).id);
    await drain();
    assert.equal(doc(id).status, "Rejected");
    assert.equal(doc(id).rejection_stage, "reporting");
    assert.throws(() => updateInvoice(businessId, adminId, id, invoiceInput([{ unitPrice: "96.00" }]), "post"), /rejected after it was sent/);
    // The same file cannot simply be sent again: the correction is a credit note.
    assert.throws(() => submitEInvoice(businessId, adminId, doc(id).id), /can't be sent again/);
    assert.equal(getEInvoicePanel(businessId, adminId, "sales_invoice", id).document?.rebuildable, false);
    enable({ mockScenario: "accepted" });
  });

  await t.test("transport errors: Failed with backoff, automatic retry, retries exhausted, manual retry", async () => {
    enable({ mockScenario: "flaky" });
    const flaky = post([{ unitPrice: "97.00" }]);
    submitEInvoice(businessId, adminId, doc(flaky).id);
    await drain();
    assert.equal(doc(flaky).status, "Failed");
    assert.ok(doc(flaky).next_attempt_at);
    await drain(later(2));
    assert.equal(doc(flaky).status, "Accepted", "the retry gets the outcome of the document the provider already received");
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_mock_transmissions WHERE document_uuid = ?").get(doc(flaky).uuid) as { n: number }).n, 1, "received once");

    enable({ mockScenario: "transport_error" });
    const down = post([{ unitPrice: "98.00" }]);
    submitEInvoice(businessId, adminId, doc(down).id);
    for (let minutes = 0; minutes <= 600; minutes += 61) await drain(later(minutes));
    assert.equal(doc(down).status, "Failed");
    assert.equal(doc(down).next_attempt_at, null);
    assert.doesNotMatch(doc(down).last_error!, /retr/i, "the reason alone: the tab says that it isn't tried again");
    assert.equal(doc(down).attempt_count, 8);
    enable({ mockScenario: "accepted" });
    retryEInvoice(businessId, adminId, doc(down).id);
    await drain(later(601));
    assert.equal(doc(down).status, "Accepted");
  });

  await t.test("a crash mid-submission neither loses nor double-sends the document", async () => {
    const id = post([{ unitPrice: "99.00" }]);
    const row = doc(id);
    submitEInvoice(businessId, adminId, row.id);
    // Simulate a process that claimed the job, entered Submitting, reached the
    // provider and died before recording the response.
    const [job] = claimDueJobs(sqlite, "crashed-process", { kinds: [JOB_SUBMIT], leaseMs: 5 * 60_000 });
    const { mockProvider } = await import("../../src/modules/einvoicing/providers/mock");
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Submitting', attempt_count = 1 WHERE id = ?").run(row.id);
    sqlite.prepare(`INSERT INTO einvoice_submissions (id, document_id, provider_key, provider_environment, attempt_number, status, submitted_at, created_at, idempotency_key, payload_hash)
      VALUES ('crash-attempt', ?, 'mock', 'mock', 1, 'Submitted', ?, ?, ?, ?)`).run(row.id, new Date().toISOString(), new Date().toISOString(), `${row.uuid}:${row.payload_hash}`, row.payload_hash);
    await mockProvider.submit({ sqlite, environment: "mock", config: { mockScenario: "accepted" }, now: new Date() }, {
      idempotencyKey: `${row.uuid}:${row.payload_hash}`, documentUuid: row.uuid, documentNumber: "x", documentKind: "invoice", payloadHash: row.payload_hash!, xml: row.xml_payload!,
    });
    assert.ok(job);
    assert.equal(doc(id).status, "Submitting");
    await drain(new Date(), 1);
    assert.equal(doc(id).status, "Submitting", "the job is leased by the crashed process");
    await drain(later(6));
    assert.equal(doc(id).status, "Accepted", "the expired lease is reclaimed and the outcome recorded");
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_mock_transmissions WHERE document_uuid = ?").get(row.uuid) as { n: number }).n, 1, "the provider received it once");
    const attempts = sqlite.prepare("SELECT attempt_number, responded_at FROM einvoice_submissions WHERE document_id = ? ORDER BY attempt_number").all(row.id) as { attempt_number: number; responded_at: string | null }[];
    assert.deepEqual(attempts.map((a) => [a.attempt_number, a.responded_at !== null]), [[1, false], [2, true]]);
  });

  await t.test("auto-on-post queues Ready documents at posting; cancelling a queued document", async () => {
    enable({ submissionMode: "auto_on_post" });
    const id = post([{ unitPrice: "45.00" }]);
    assert.equal(doc(id).status, "Queued");
    cancelQueuedEInvoice(businessId, adminId, doc(id).id);
    assert.equal(doc(id).status, "Ready");
    updateInvoice(businessId, adminId, id, invoiceInput([{ unitPrice: "46.00" }]), "post");
    assert.equal(doc(id).status, "Queued", "an amendment re-queues in automatic mode");
    await drain();
    assert.equal(doc(id).status, "Accepted");
    enable();
  });

  await t.test("leaving the mock environment resets test documents and keeps the attempt log", () => {
    const accepted = sqlite.prepare("SELECT id FROM einvoice_documents WHERE status = 'Accepted' LIMIT 1").get() as { id: string };
    const attemptsBefore = (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_submissions").get() as { n: number }).n;
    saveEInvoiceSettings(businessId, adminId, { enabled: false, aspEnvironment: "disabled", submissionMode: "manual" } as never);
    const reset = sqlite.prepare("SELECT status, environment FROM einvoice_documents WHERE id = ?").get(accepted.id) as { status: string; environment: string };
    assert.deepEqual(reset, { status: "Ready", environment: "disabled" });
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_submissions").get() as { n: number }).n, attemptsBefore);
    // A production acceptance is never reset.
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Accepted', environment = 'production' WHERE id = ?").run(accepted.id);
    assert.throws(() => sqlite.prepare("UPDATE einvoice_documents SET status = 'Ready' WHERE id = ?").run(accepted.id), /accepted in production/);
    enable();
  });

  await t.test("held documents (restored copy) are not submitted until released", async () => {
    const id = post([{ unitPrice: "33.00" }]);
    sqlite.prepare("UPDATE einvoice_documents SET status = 'Held' WHERE id = ?").run(doc(id).id);
    assert.throws(() => submitEInvoice(businessId, adminId, doc(id).id), /can't be sent/);
    assert.throws(() => updateInvoice(businessId, adminId, id, invoiceInput([{ unitPrice: "34.00" }]), "post"), /on hold/);
    await drain();
    assert.equal(doc(id).status, "Held");
    releaseHeldEInvoice(businessId, adminId, doc(id).id);
    assert.equal(doc(id).status, "Ready");
  });

  await t.test("register lists open work, overdue documents and counts; panel exposes the state", () => {
    const register = listEInvoiceRegister(businessId, adminId, { status: "all", pageSize: 200 });
    assert.ok(register.rows.length > 10);
    assert.ok(register.counts.Accepted >= 1);
    const needsData = listEInvoiceRegister(businessId, adminId, { status: "NeedsData", pageSize: 200 });
    assert.ok(needsData.rows.every((row) => row.status === "NeedsData" && row.issue));
    // Tax invoices dated 2026-11-20 are due 2026-12-04; overdue is relative to the
    // business's (UAE) today, which is a day ahead of UTC after 20:00 UTC.
    const today = getBusinessTodayIso();
    const overdue = listEInvoiceRegister(businessId, adminId, { status: "overdue", pageSize: 200 });
    assert.ok(overdue.rows.every((row) => row.reportDueDate! < today));
    const any = register.rows.find((row) => row.status === "Accepted")!;
    const panel = getEInvoicePanel(businessId, adminId, any.sourceType, any.sourceId);
    assert.equal(panel.document?.status, "Accepted");
    assert.ok(panel.attempts.length >= 1);
    assert.equal(getInvoice(businessId, adminId, any.sourceId)?.invoice.documentStatus ?? "posted", "posted");
  });

  await t.test("grouped register filters and list-page statuses agree with the per-status counts", () => {
    const { counts } = listEInvoiceRegister(businessId, adminId, { status: "all", pageSize: 200 });
    const attention = listEInvoiceRegister(businessId, adminId, { status: "attention", pageSize: 200 });
    assert.equal(attention.rows.length, Math.min(counts.attention, 500));
    assert.ok(attention.rows.every((row) => ["NeedsData", "Rejected", "Held", "Failed"].includes(row.status) || row.overdue));
    const inProgress = listEInvoiceRegister(businessId, adminId, { status: "in_progress", pageSize: 200 });
    assert.equal(inProgress.rows.length, counts.in_progress);
    assert.ok(inProgress.rows.every((row) => ["Queued", "Submitting", "Submitted", "Failed"].includes(row.status)));
    assert.equal(counts.all, Object.entries(counts).filter(([key]) => /^[A-Z]/.test(key)).reduce((sum, [, n]) => sum + n, 0));

    const sample = listEInvoiceRegister(businessId, adminId, { status: "all", pageSize: 200 }).rows.filter((row) => row.sourceType === "sales_invoice").slice(0, 5);
    const statuses = eInvoiceStatusesForList(businessId, adminId, "sales_invoice", [...sample.map((row) => row.sourceId), "missing-id"]);
    assert.ok(statuses);
    for (const row of sample) assert.equal(statuses[row.sourceId], row.status);
    assert.equal(statuses["missing-id"], undefined);
    // Users without e-invoicing View get no column at all.
    assert.equal(eInvoiceStatusesForList(businessId, "user-without-membership", "sales_invoice", []), null);
  });

  await t.test("user mistakes: double clicks, wrong-state actions, switched-off e-invoicing, consumer switch", async () => {
    enable({ mockScenario: "accepted" });
    const id = post([{ unitPrice: "61.00" }]);
    const documentId = doc(id).id;

    // Double-clicking Send queues once and transmits once.
    submitEInvoice(businessId, adminId, documentId);
    assert.throws(() => submitEInvoice(businessId, adminId, documentId), /can't be sent/);
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM background_jobs WHERE kind = ? AND dedupe_key = ? AND status IN ('pending', 'running')").get(JOB_SUBMIT, documentId) as { n: number }).n, 1);
    // Cancel, then send again: still one transmission.
    cancelQueuedEInvoice(businessId, adminId, documentId);
    assert.equal(doc(id).status, "Ready");
    assert.throws(() => cancelQueuedEInvoice(businessId, adminId, documentId), /no longer waiting to be sent/);
    submitEInvoice(businessId, adminId, documentId);
    await drain();
    assert.equal(doc(id).status, "Accepted");
    assert.equal((sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_submissions WHERE document_id = ?").get(documentId) as { n: number }).n, 1);

    // Actions that do not fit the state are refused and change nothing.
    const accepted = doc(id);
    assert.throws(() => retryEInvoice(businessId, adminId, documentId), /Only failed/);
    assert.throws(() => recheckEInvoice(businessId, adminId, "sales_invoice", id), /can't be checked again/);
    assert.throws(() => submitEInvoice(businessId, adminId, documentId), /can't be sent/);
    assert.equal(doc(id).payload_hash, accepted.payload_hash);
    assert.equal(doc(id).status, "Accepted");
    // The XML stays downloadable for View users only.
    assert.match(getEInvoiceXml(businessId, adminId, documentId).xml, /<Invoice /);
    assert.throws(() => getEInvoiceXml(businessId, "user-without-membership", documentId));

    // Send-all only takes Ready documents.
    const ready = post([{ unitPrice: "62.00" }]);
    const needsData = post([{ unitPrice: "63.00", taxCodeId: exempt }], { paymentMeansCode: "", paymentBankAccountId: "" });
    sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = NULL WHERE id = ?").run(exempt);
    recheckEInvoice(businessId, adminId, "sales_invoice", needsData);
    assert.equal(doc(needsData).status, "NeedsData");
    assert.deepEqual(submitReadyEInvoices(businessId, adminId, []), { queued: 0, skipped: 0 }, "nothing shown, nothing sent");
    const readyCount = (sqlite.prepare("SELECT COUNT(*) AS n FROM einvoice_documents WHERE status = 'Ready'").get() as { n: number }).n;
    assert.deepEqual(submitReadyEInvoices(businessId, adminId, listEInvoiceRegister(businessId, adminId, { status: "Ready", pageSize: 200 }).rows.map((row) => row.id)), { queued: readyCount, skipped: 0 });
    assert.equal(doc(ready).status, "Queued");
    assert.equal(doc(needsData).status, "NeedsData");
    sqlite.prepare("UPDATE tax_codes SET exemption_reason_code = 'DL8.46.1' WHERE id = ?").run(exempt);
    await drain();

    // Switching the customer to a consumer makes a re-checked e-invoice not applicable; switching back restores it.
    const switched = post([{ unitPrice: "64.00" }]);
    sqlite.prepare("UPDATE customers SET einvoice_party_kind = 'consumer' WHERE id = ?").run(customerId);
    recheckEInvoice(businessId, adminId, "sales_invoice", switched);
    assert.equal(doc(switched).status, "NotApplicable");
    assert.match(doc(switched).not_applicable_reason ?? "", /Private person/);
    sqlite.prepare("UPDATE customers SET einvoice_party_kind = 'business' WHERE id = ?").run(customerId);
    recheckEInvoice(businessId, adminId, "sales_invoice", switched);
    assert.equal(doc(switched).status, "Ready");

    // A draft has no e-invoice; checking it is refused with a clear message.
    const draft = createInvoice(businessId, adminId, invoiceInput([{ unitPrice: "65.00" }]), "draft");
    assert.equal(getEInvoiceDocumentBySource(sqlite, "sales_invoice", draft), undefined);
    assert.throws(() => recheckEInvoice(businessId, adminId, "sales_invoice", draft), /Only posted documents/);

    // With e-invoicing switched off nothing can be sent or checked, and nothing new is created.
    saveEInvoiceSettings(businessId, adminId, { enabled: false, aspEnvironment: "disabled", submissionMode: "manual", mockScenario: "accepted", legalRegistrationType: "TL", legalRegistrationAuthority: "Dubai DET", defaultPaymentMeansCode: "30", defaultPaymentBankAccountId: bank } as never);
    assert.throws(() => submitEInvoice(businessId, adminId, doc(switched).id));
    assert.throws(() => recheckEInvoice(businessId, adminId, "sales_invoice", switched));
    const offline = post([{ unitPrice: "66.00" }]);
    assert.equal(getEInvoiceDocumentBySource(sqlite, "sales_invoice", offline), undefined);
    // Practice leaves nothing behind: no column, no tab, nothing in the register.
    assert.deepEqual(eInvoiceStatusesForList(businessId, adminId, "sales_invoice", [id]), {}, "the column stays only for the one that was really sent");
    assert.equal(getEInvoicePanel(businessId, adminId, "sales_invoice", id).document, null);
    assert.equal(listEInvoiceRegister(businessId, adminId, { status: "all" }).counts.all, 1);
    enable();
  });

  await t.test("a standard user without e-invoicing submit permission cannot submit", () => {
    const ready = sqlite.prepare("SELECT id FROM einvoice_documents WHERE status = 'Ready' LIMIT 1").get() as { id: string };
    assert.throws(() => submitEInvoice(businessId, seeded.standard.id, ready.id), /PERMISSION_DENIED/);
  });
});
