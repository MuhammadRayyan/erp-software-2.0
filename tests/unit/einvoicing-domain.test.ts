import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { addBusinessDays, addCalendarDays, reportingDueDate, usesVatLawTimeline } from "../../src/modules/einvoicing/domain/deadline";
import { parseTransactionFlags, transactionFlagString } from "../../src/modules/einvoicing/domain/flags";
import { endpointFromTrn } from "../../src/modules/einvoicing/domain/codelists";
import { CANONICAL_VERSION, parseCanonical, type CanonicalDocument } from "../../src/modules/einvoicing/domain/canonical";
import { buyerIssues, documentIssues, lineIssues, sellerIssues } from "../../src/modules/einvoicing/readiness/rules";
import { linePricing } from "../../src/modules/einvoicing/mapping/build-canonical";
import { generatePintAe104Xml, escapeXml } from "../../src/modules/einvoicing/pint-ae/v1.0.4/xml-generator";
import { eInvoiceLockReason } from "../../src/modules/einvoicing/guard";

const FIXTURES = path.join(import.meta.dirname, "fixtures", "einvoicing");

function goldenDocument(): CanonicalDocument {
  const party = {
    tradingName: null, identifier: null,
    address: { line1: "1 Sheikh Zayed Road", line2: null, city: "Dubai", subdivision: "DXB", postalCode: null, countryCode: "AE" },
  };
  return {
    canonicalVersion: CANONICAL_VERSION, specificationVersion: "1.0.4", documentKind: "invoice", typeCode: "380",
    number: "INV-0001", uuid: "4b6000ca-0128-4bdc-99a6-406f2909247f", issueDate: "2026-11-20", vatPointDate: null, dueDate: "2026-12-20",
    currency: "AED", taxCurrency: "AED", fx: null, transactionFlags: "00000000", buyerReference: "AP-7", orderReference: "PO-1",
    note: null, paymentTerms: "30 days & <net>",
    seller: { ...party, legalName: "Seller LLC", trn: "135790246801003", endpoint: { scheme: "0235", id: "1357902468" }, legalRegistration: { id: "112345678900003", type: "TL", authority: "Dubai DET" } },
    buyer: { ...party, customerId: "c1", partyKind: "business", legalName: "Buyer LLC", tradingName: "Buyer", trn: "134567890123003", endpoint: { scheme: "0235", id: "1345678901" }, legalRegistration: null, address: { ...party.address, city: "Abu Dhabi", subdivision: "AUH" } },
    payment: { meansCode: "30", accountId: "AE070331234567890123456", accountName: "Main" },
    creditNote: null,
    vatBreakdown: [
      { category: "S", rate: "5.00", exemptionReasonCode: null, exemptionReason: null, taxableAmount: "1225.00", taxAmount: "61.25" },
      { category: "E", rate: null, exemptionReasonCode: "DL8.46.1", exemptionReason: "Financial services", taxableAmount: "100.00", taxAmount: "0.00" },
    ],
    totals: { lineExtension: "1325.00", taxExclusive: "1325.00", tax: "61.25", taxInclusive: "1386.25", payable: "1386.25" },
    lines: [
      { id: "1", sourceLineId: "l1", quantity: "2", unitCode: "H87", unitLabel: "pcs", netAmount: "1000.00", netPrice: "500.00", grossPrice: "500.00", baseQuantity: "1", allowance: null,
        item: { name: "Laptop", description: "Laptop 14\"", sellerItemId: "LAP-14", type: "G", hsCode: "847130", serviceAccountingCode: null, itemId: "i1" },
        vat: { category: "S", rate: "5.00", exemptionReasonCode: null, exemptionReason: null }, lineVatAed: "50.00", lineAmountAed: "1050.00" },
      { id: "2", sourceLineId: "l2", quantity: "2.5", unitCode: "C62", unitLabel: "ea", netAmount: "225.00", netPrice: "100.00", grossPrice: "100.00", baseQuantity: "1",
        allowance: { amount: "25.00", reasonCode: "95", reason: "Discount" },
        item: { name: "Support", description: "Support hours", sellerItemId: null, type: "S", hsCode: null, serviceAccountingCode: "998313", itemId: "i2" },
        vat: { category: "S", rate: "5.00", exemptionReasonCode: null, exemptionReason: null }, lineVatAed: "11.25", lineAmountAed: "236.25" },
      { id: "3", sourceLineId: "l3", quantity: "1", unitCode: "C62", unitLabel: "ea", netAmount: "100.00", netPrice: "100.00", grossPrice: "100.00", baseQuantity: "1", allowance: null,
        item: { name: "Arrangement fee", description: "Arrangement fee", sellerItemId: null, type: null, hsCode: null, serviceAccountingCode: null, itemId: null },
        vat: { category: "E", rate: null, exemptionReasonCode: "DL8.46.1", exemptionReason: "Financial services" }, lineVatAed: "0.00", lineAmountAed: "100.00" },
    ],
    source: { type: "sales_invoice", id: "s1", calculationVersion: 2, amountsIncludeTax: false, builtAt: "2026-11-20T00:00:00.000Z" },
  };
}

test("reporting deadline: 14 calendar days for a registrant's 380/381, 14 business days (Mon–Fri) otherwise", () => {
  assert.equal(addBusinessDays("2026-11-20", 1), "2026-11-23", "Friday + 1 business day is Monday");
  assert.equal(addCalendarDays("2026-02-20", 14), "2026-03-06", "across the end of February");
  const registrant = (typeCode: "380" | "381" | "480" | "81") => ({ typeCode, sellerVatRegistered: true });
  // Tax invoices and tax credit notes: the VAT Law's 14 calendar days (MD 243/2025 Art. 6(4)).
  assert.equal(reportingDueDate("2026-11-20", registrant("380")), "2026-12-04");
  assert.equal(reportingDueDate("2026-11-21", registrant("380")), "2026-12-05", "a Saturday supply: due on a Saturday, not moved");
  assert.equal(reportingDueDate("2026-12-24", registrant("381")), "2027-01-07", "across the year end");
  assert.equal(reportingDueDate("2026-12-31", registrant("380")), "2027-01-14");
  // Commercial invoices and credit notes (480 / 81): 14 business days (MD 197/2026).
  assert.equal(reportingDueDate("2026-11-20", registrant("480")), "2026-12-10");
  assert.equal(reportingDueDate("2026-11-21", registrant("81")), "2026-12-10", "a Saturday transaction counts from the next Monday");
  assert.equal(reportingDueDate("2026-12-24", registrant("480")), "2027-01-13", "across the year end, weekends skipped");
  // A seller that is not VAT registered: business days whatever the type code.
  assert.equal(reportingDueDate("2026-11-20", { typeCode: "380", sellerVatRegistered: false }), "2026-12-10");
  assert.equal(usesVatLawTimeline({ typeCode: "381", sellerVatRegistered: true }), true);
  assert.equal(usesVatLawTimeline({ typeCode: "81", sellerVatRegistered: true }), false);
  assert.throws(() => reportingDueDate("2026-13-01x", registrant("380")), /Invalid date/);
});

test("transaction flags serialise in code-list order", () => {
  assert.equal(transactionFlagString(parseTransactionFlags(null)), "00000000");
  assert.equal(transactionFlagString(parseTransactionFlags('{"freeTradeZone":true,"export":true}')), "10000001");
  assert.equal(transactionFlagString(parseTransactionFlags("not json")), "00000000");
});

test("endpoint is the TIN (first 10 digits of the TRN)", () => {
  assert.equal(endpointFromTrn("100234567800003"), "1002345678");
  assert.equal(endpointFromTrn("1234"), null);
});

test("line pricing: discounts become allowances, tax-inclusive prices are derived", () => {
  assert.deepEqual(linePricing({ quantity_micros: 25_000, unit_price_minor: 10_000, net_amount_minor: 22_500, gross_amount_minor: 23_625, rate_basis_points: 500 }, false), { netPrice: "100.00", allowanceMinor: 2_500 });
  const inclusive = linePricing({ quantity_micros: 30_000, unit_price_minor: 10_500, net_amount_minor: 28_500, gross_amount_minor: 29_925, rate_basis_points: 500 }, true);
  assert.equal(inclusive.allowanceMinor, 1_500, "5% of 315.00 gross = 15.75 gross = 15.00 net");
  assert.equal(inclusive.netPrice, "100");
});

test("readiness rules have stable ids and spec references", () => {
  const doc = goldenDocument();
  assert.deepEqual(documentIssues(doc, { calculationVersion: 2 }).filter((i) => i.severity === "error"), []);
  assert.deepEqual(sellerIssues({ ...doc.seller, trn: "100000000000001" }).map((i) => i.ruleId), ["SELLER_TRN"]);
  assert.deepEqual(sellerIssues({ ...doc.seller, legalRegistration: { id: "1", type: "TL", authority: null } }).map((i) => i.ruleId), ["SELLER_REGISTRATION_AUTHORITY"]);
  assert.deepEqual(sellerIssues({ ...doc.seller, legalRegistration: { id: "1", type: "PAS", authority: "India" } }).map((i) => i.ruleId), ["SELLER_PASSPORT_COUNTRY"]);
  assert.deepEqual(buyerIssues({ ...doc.buyer, address: { ...doc.buyer.address, subdivision: null } }).map((i) => i.ruleId), ["BUYER_EMIRATE"]);
  assert.deepEqual(buyerIssues({ ...doc.buyer, endpoint: { scheme: "0235", id: "9900000098" }, trn: null }).map((i) => i.ruleId), ["BUYER_IDENTIFIER"]);
  assert.deepEqual(buyerIssues(doc.buyer, { outOfScope: true }).map((i) => i.ruleId), ["BUYER_REGISTRATION", "BUYER_REGISTRATION_TYPE", "BUYER_REGISTRATION_AUTHORITY"], "number, type and authority are asked for at once");
  const line = doc.lines[0];
  assert.deepEqual(lineIssues({ ...line, item: { ...line.item, hsCode: null } }, 0), [], "goods go out without an HS code");
  assert.deepEqual(lineIssues({ ...line, unitCode: null }, 0).map((i) => i.ruleId), ["LINE_UNIT_CODE"]);
  assert.deepEqual(lineIssues({ ...line, vat: { ...line.vat, rate: "10.00" } }, 0).map((i) => i.ruleId), ["LINE_STANDARD_RATE"]);
  const v1 = { ...doc, vatBreakdown: [{ ...doc.vatBreakdown[0], taxAmount: "61.40" }] };
  assert.deepEqual(documentIssues(v1, { calculationVersion: 1 }).filter((i) => i.severity === "error").map((i) => i.ruleId), ["VAT_ROUNDING"]);
});

test("canonical snapshots round-trip and reject unknown versions", () => {
  const doc = goldenDocument();
  assert.deepEqual(parseCanonical(JSON.stringify(doc)), doc);
  assert.throws(() => parseCanonical(JSON.stringify({ ...doc, canonicalVersion: 99 })), /Unsupported canonical/);
});

test("PINT AE 1.0.4 generator matches the committed golden file", () => {
  const xml = generatePintAe104Xml(goldenDocument());
  const file = path.join(FIXTURES, "golden-invoice-1.0.4.xml");
  if (process.env.UPDATE_GOLDEN === "1" || !existsSync(file)) writeFileSync(file, xml);
  assert.equal(xml, readFileSync(file, "utf8"));
  assert.match(xml, /<cbc:Note>|<cbc:PaymentTerms>|30 days &amp; &lt;net&gt;/);
  assert.equal(escapeXml("a\u0001b<"), "ab&lt;");
  assert.throws(() => generatePintAe104Xml({ ...goldenDocument(), currency: "USD" }), /not supported/);
});

test("guard blocks fiscal changes only while the e-invoice is locked", () => {
  const fake = (status: string, rejection_stage: string | null = null) => ({ prepare: () => ({ get: () => ({ status, rejection_stage }) }) }) as never;
  const on = () => true;
  assert.equal(eInvoiceLockReason(fake("Ready"), "sales_invoice", "x", "fiscal", on), null);
  assert.equal(eInvoiceLockReason(fake("Accepted"), "sales_invoice", "x", "internal", on), null);
  assert.match(eInvoiceLockReason(fake("Accepted"), "sales_invoice", "x", "void", on)!, /^Delivered as an e-invoice\. To change it, cancel it with a corrected copy\.$/);
  assert.match(eInvoiceLockReason(fake("Queued"), "sales_credit_note", "x", "fiscal", on)!, /is being sent\. Cancel sending first/);
  assert.equal(eInvoiceLockReason(fake("Rejected", "provider"), "sales_invoice", "x", "fiscal", on), null);
  assert.match(eInvoiceLockReason(fake("Rejected", "reporting"), "sales_invoice", "x", "fiscal", on)!, /rejected after it was sent/);
});

test("guard: with the account's e-invoicing module off only Queued opens up; the module is asked only for Queued", () => {
  const fake = (status: string, rejection_stage: string | null = null) => ({ prepare: () => ({ get: () => ({ status, rejection_stage }) }) }) as never;
  let asked = 0;
  const off = () => { asked += 1; return false; };
  for (const change of ["fiscal", "void", "delete"] as const) {
    assert.equal(eInvoiceLockReason(fake("Queued"), "sales_invoice", "x", change, off), null, change);
    assert.equal(eInvoiceLockReason(fake("Queued"), "sales_credit_note", "x", change, off), null, change);
  }
  assert.equal(asked, 6);
  asked = 0;
  for (const status of ["Submitting", "Submitted", "Accepted", "Failed", "Held"]) {
    assert.notEqual(eInvoiceLockReason(fake(status), "sales_invoice", "x", "fiscal", off), null, status);
    assert.notEqual(eInvoiceLockReason(fake(status), "sales_invoice", "x", "void", off), null, status);
  }
  assert.match(eInvoiceLockReason(fake("Rejected", "exchange"), "sales_invoice", "x", "void", off)!, /rejected after it was sent/);
  assert.equal(asked, 0, "the account is not looked up for other statuses");
});

test("UI status helpers: deadlines, attention and the list lock agree with the guard", async () => {
  const { deadlinePhrase, eInvoiceNeedsAttention, eInvoiceLocksSource } = await import("../../src/modules/einvoicing/ui/status");
  assert.equal(deadlinePhrase("2026-12-10", "2026-12-01"), "in 9 days");
  assert.equal(deadlinePhrase("2026-12-02", "2026-12-01"), "tomorrow");
  assert.equal(deadlinePhrase("2026-12-01", "2026-12-01"), "today");
  assert.equal(deadlinePhrase("2026-11-30", "2026-12-01"), "1 day overdue");
  assert.equal(deadlinePhrase("2026-11-01", "2026-12-01"), "30 days overdue");
  // Across a month and a year boundary (no time-zone drift).
  assert.equal(deadlinePhrase("2027-01-02", "2026-12-31"), "in 2 days");

  assert.equal(eInvoiceNeedsAttention({ status: "NeedsData" }), true);
  assert.equal(eInvoiceNeedsAttention({ status: "Failed", nextAttemptAt: "2026-12-01T10:00:00Z" }), false, "retrying by itself");
  assert.equal(eInvoiceNeedsAttention({ status: "Failed", nextAttemptAt: null }), true, "retries used up");
  assert.equal(eInvoiceNeedsAttention({ status: "Ready" }), false);
  assert.equal(eInvoiceNeedsAttention({ status: "Ready", overdue: true }), true);
  assert.equal(eInvoiceNeedsAttention({ status: "Accepted", overdue: true }), false);
  // "Not needed" never asks for attention; "Can't be made here" always does (the document needs an e-invoice).
  assert.equal(eInvoiceNeedsAttention({ status: "NotApplicable", notApplicableCode: "consumer", overdue: true }), false);
  assert.equal(eInvoiceNeedsAttention({ status: "NotApplicable", notApplicableCode: "unsupported" }), true);
  assert.equal(eInvoiceNeedsAttention({ status: "Unsupported" }), true);
  assert.equal(eInvoiceLocksSource("Unsupported"), false);
  assert.equal(eInvoiceLocksSource("Rejected"), false, "a rejection depends on its stage: left to the server");
  assert.equal(eInvoiceLocksSource(undefined), false);

  // The list hides Edit exactly when the server would refuse a fiscal change (Rejected depends on its stage, left to the server).
  const Database = (await import("better-sqlite3")).default;
  const db = new Database(":memory:");
  db.exec("CREATE TABLE einvoice_documents (source_type TEXT, source_id TEXT, status TEXT, rejection_stage TEXT)");
  const statuses = ["NotApplicable", "NeedsData", "Ready", "Queued", "Submitting", "Submitted", "Accepted", "Failed", "Held"] as const;
  for (const status of statuses) {
    db.prepare("DELETE FROM einvoice_documents").run();
    db.prepare("INSERT INTO einvoice_documents VALUES ('sales_invoice', 'x', ?, NULL)").run(status);
    assert.equal(eInvoiceLocksSource(status), eInvoiceLockReason(db, "sales_invoice", "x", "fiscal", () => true) !== null, status);
  }
  db.close();
});

test("buyer identity: IBT-046 is the TIN (scheme 0235) only without a TRN, never the registration number", async () => {
  const { buyerFromCustomerRow } = await import("../../src/modules/einvoicing/mapping/parties");
  const row = (values: Record<string, string | null>) => buyerFromCustomerRow({
    id: "c", name: "Buyer LLC", trn: null, legal_registration_identifier: "TL-12345", legal_registration_type: "TL", legal_registration_authority: "Dubai DET",
    electronic_address: null, electronic_address_scheme: null, tin: null, einvoice_delivery: "network",
    address_line_1: "1 Road", address_line_2: null, city: "Dubai", country_subdivision: "dubai", postal_code: null, country_code: "AE",
    buyer_reference: null, einvoice_party_kind: "business", ...values,
  });
  const pick = (buyer: ReturnType<typeof row>) => ({ endpoint: buyer.endpoint, identifier: buyer.identifier, identifierScheme: buyer.identifierScheme });

  // With a TRN: the TRN identifies the buyer (IBT-048); the endpoint is its TIN.
  assert.deepEqual(pick(row({ trn: "100234567800003" })), { endpoint: { scheme: "0235", id: "1002345678" }, identifier: null, identifierScheme: null });
  // A tax-group member: its own TIN is the endpoint; the group TRN is IBT-048.
  assert.deepEqual(pick(row({ trn: "100234567800003", tin: "1112223334" })), { endpoint: { scheme: "0235", id: "1112223334" }, identifier: null, identifierScheme: null });
  // Not on UAE e-invoicing, TIN only: predefined endpoint, IBT-046 = TIN.
  assert.deepEqual(pick(row({ einvoice_delivery: "not_on_einvoicing", tin: "1987654321" })), { endpoint: { scheme: "0235", id: "9900000098" }, identifier: "1987654321", identifierScheme: "0235" });
  // Spaces and dashes in a stored TIN are ignored.
  assert.equal(row({ tin: "198-765 4321" }).identifier, "1987654321");
  // Government buyer on the network with a TIN only.
  assert.deepEqual(pick(row({ einvoice_party_kind: "government", tin: "1555666777", legal_registration_identifier: null })), { endpoint: { scheme: "0235", id: "1555666777" }, identifier: "1555666777", identifierScheme: "0235" });
  // Neither TRN nor TIN: no endpoint on the network, no identifier off it. The registration number is never used.
  assert.deepEqual(pick(row({})), { endpoint: null, identifier: null, identifierScheme: null });
  assert.deepEqual(pick(row({ einvoice_delivery: "not_on_einvoicing" })), { endpoint: { scheme: "0235", id: "9900000098" }, identifier: null, identifierScheme: null });
  assert.equal(row({}).legalRegistration?.id, "TL-12345", "the registration number stays IBT-047");
  // Off the network the document decides the predefined address (98, or 99 on an export); a stored Peppol ID is ignored.
  // The values v88 retired (deemed supply, export) read as "not on the network" should one still be stored.
  assert.equal(row({ einvoice_delivery: "deemed_supply", trn: "100234567800003" }).endpoint?.id, "9900000098");
  assert.equal(row({ einvoice_delivery: "not_on_einvoicing", country_code: "GB", electronic_address: "5901234123457", electronic_address_scheme: "0088" }).endpoint?.id, "9900000098");
  const exported = (values: Record<string, string | null>) => buyerFromCustomerRow({
    id: "c", name: "Buyer Ltd", trn: null, legal_registration_identifier: null, legal_registration_type: null, legal_registration_authority: null,
    electronic_address: null, electronic_address_scheme: null, tin: null, einvoice_delivery: "network",
    address_line_1: "1 High St", address_line_2: null, city: "London", country_subdivision: "Greater London", postal_code: null, country_code: "GB",
    buyer_reference: null, einvoice_party_kind: "business", ...values,
  }, { export: true });
  assert.equal(exported({ einvoice_delivery: "not_on_einvoicing" }).endpoint?.id, "9900000099");
  // "On the UAE network" abroad without a Peppol ID or a UAE TRN: no address, never a silent 9900000098 / 99.
  assert.equal(exported({}).endpoint, null);
  assert.equal(row({ country_code: "GB", legal_registration_identifier: null }).endpoint, null);
  assert.equal(row({ country_code: "GB", einvoice_delivery: "not_on_einvoicing" }).endpoint?.id, "9900000098", "not an export: 98");
  // A non-resident registrant: a UAE-format TRN is a UAE TRN whatever the country, and gives the TIN address.
  const nonResident = row({ country_code: "GB", trn: "100 2345 6780 0003" });
  assert.deepEqual([nonResident.trn, nonResident.endpoint, nonResident.identifier], ["100234567800003", { scheme: "0235", id: "1002345678" }, null]);
  // An export customer that joined Peppol: its own address, on an export too.
  assert.deepEqual(exported({ electronic_address: "5901234123457", electronic_address_scheme: "0088" }).endpoint, { scheme: "0088", id: "5901234123457" });
  // A buyer abroad: its VAT number as typed (IBT-048), its tax number as IBT-046 without a scheme; no UAE TIN is derived.
  const french = exported({ trn: "FR 12345678901", tin: "FR-TIN-77" });
  assert.deepEqual([french.trn, french.identifier, french.identifierScheme], ["FR 12345678901", "FR-TIN-77", null]);
  assert.equal(exported({ trn: "100234567800003", einvoice_delivery: "not_on_einvoicing" }).endpoint?.id, "9900000099", "off the network the predefined address stands, also for a UAE TRN");
  assert.equal(exported({ trn: "123456789012345" }).endpoint, null, "15 digits that are not a UAE TRN give no TIN");
  // A UAE customer on the export tax code keeps its own address.
  assert.equal(buyerFromCustomerRow({ ...({ id: "c", name: "UAE Buyer", trn: "100234567800003", legal_registration_identifier: null, legal_registration_type: null, legal_registration_authority: null, electronic_address: null, electronic_address_scheme: null, tin: null, einvoice_delivery: "network", address_line_1: "1 Road", address_line_2: null, city: "Dubai", country_subdivision: "dubai", postal_code: null, country_code: "AE", buyer_reference: null, einvoice_party_kind: "business" }) }, { export: true }).endpoint?.id, "1002345678");
  // An explicit Peppol ID overrides the TIN on the network, with its own scheme.
  assert.deepEqual(row({ trn: "100234567800003", electronic_address: "5901234123457", electronic_address_scheme: "0088" }).endpoint, { scheme: "0088", id: "5901234123457" });

  // Readiness: a UAE business buyer with neither TRN nor TIN waits for data (no fallback).
  const message = /no TRN or TIN/;
  const onNetwork = buyerIssues(row({}));
  assert.deepEqual(onNetwork.filter((i) => i.severity === "error").map((i) => i.ruleId), ["BUYER_ENDPOINT"]);
  assert.match(onNetwork[0].message, message);
  const offNetwork = buyerIssues(row({ einvoice_delivery: "not_on_einvoicing" })).filter((i) => i.severity === "error");
  assert.deepEqual(offNetwork.map((i) => i.ruleId), ["BUYER_IDENTIFIER"]);
  assert.match(offNetwork[0].message, message);
  assert.deepEqual(buyerIssues(row({ einvoice_delivery: "not_on_einvoicing", tin: "1987654321" })).filter((i) => i.severity === "error"), []);
  assert.deepEqual(buyerIssues(row({ einvoice_delivery: "not_on_einvoicing", tin: "0987654321" })).map((i) => i.ruleId), ["BUYER_TIN"]);
  // A ten-digit Peppol ID of another scheme is not a UAE TIN: without a TRN or TIN the buyer is still unidentified.
  const otherScheme = buyerIssues(row({ electronic_address: "1234567890", electronic_address_scheme: "0060" })).filter((i) => i.severity === "error");
  assert.deepEqual(otherScheme.map((i) => i.ruleId), ["BUYER_IDENTIFIER"]);
  assert.deepEqual(buyerIssues(row({ electronic_address: "1234567890", electronic_address_scheme: "0060", tin: "1987654321" })).filter((i) => i.severity === "error"), []);
  assert.deepEqual(buyerIssues(row({ electronic_address: "1234567890", electronic_address_scheme: "0235" })).filter((i) => i.severity === "error"), [], "a 0235 TIN address identifies the buyer (ibr-135-ae)");

  // A buyer abroad: no UAE TRN format; without an export it needs a tax number (ibr-135-ae), on an export nothing.
  const abroad = { country_code: "GB", country_subdivision: "Greater London", einvoice_delivery: "not_on_einvoicing", legal_registration_identifier: null, legal_registration_type: null, legal_registration_authority: null };
  const errors = (buyer: ReturnType<typeof row>, options = {}) => buyerIssues(buyer, options).filter((i) => i.severity === "error");
  assert.deepEqual(errors(row({ ...abroad, trn: "GB123456789" })), [], "a foreign VAT number is not held to the UAE format");
  assert.deepEqual(errors(row({ ...abroad, tin: "UTR-12345" })), []);
  const unidentified = errors(row(abroad));
  assert.deepEqual(unidentified.map((i) => i.ruleId), ["BUYER_IDENTIFIER"]);
  assert.match(unidentified[0].message, /no tax ID/);
  assert.deepEqual(errors(row(abroad), { export: true }), [], "an export needs no buyer tax identifier");
  assert.deepEqual(errors(row({ ...abroad, country_subdivision: null }), { export: true }).map((i) => i.ruleId), ["BUYER_SUBDIVISION"], "the export delivery address needs the region (ibr-152-ae)");
  assert.deepEqual(errors(row({ ...abroad, tin: "UTR-12345" }), { outOfScope: true }).map((i) => i.ruleId), ["BUYER_REGISTRATION"], "a commercial invoice needs the buyer's registration number (ibr-136-ae); off the network its type and authority may be left out");
  assert.deepEqual(errors(row({ trn: "GB123456789" })).map((i) => i.ruleId), ["BUYER_TRN"], "in the UAE the TRN format still applies; a wrong TRN is not missing too");
  // On the network abroad with nothing to address it by: asked for, in words that fit.
  const noAddress = errors(row({ ...abroad, einvoice_delivery: "network", trn: "GB123456789" }));
  assert.deepEqual(noAddress.map((i) => i.ruleId), ["BUYER_ENDPOINT"]);
  assert.match(noAddress[0].message, /no Peppol ID or UAE TRN.*Not on the network/);
  assert.deepEqual(errors(row({ ...abroad, einvoice_delivery: "network", trn: "100234567800003" })), [], "a non-resident with a UAE TRN is addressed by its TIN");
  // Scheme 0235 only takes a UAE TIN (or a predefined address): a foreign Peppol ID saved without its scheme is an issue.
  for (const id of ["DE123456789", "0123456789", "2000000001", "9123456789", "12345678901"]) {
    const found = errors(row({ trn: "100234567800003", electronic_address: id, electronic_address_scheme: null }));
    assert.deepEqual(found.map((i) => i.ruleId), ["BUYER_ENDPOINT_FORMAT"], id);
    assert.match(found[0].message, /is not a UAE TIN/);
  }
  assert.deepEqual(errors(row({ trn: "100234567800003", electronic_address: "DE123456789", electronic_address_scheme: "9930" })), [], "with its own scheme it is a Peppol ID");
  assert.deepEqual(errors(row({ trn: "100234567800003", einvoice_delivery: "not_on_einvoicing" })), [], "a predefined address is fine on 0235");
});

test("customer input: TIN format, delivery choice, predefined endpoints and TINs typed as the electronic address", async () => {
  const { customerInputSchema } = await import("../../src/modules/customers/customer-input");
  const parse = (values: Record<string, unknown>) => customerInputSchema.safeParse({ name: "Buyer LLC", countryCode: "AE", ...values });
  const ok = (values: Record<string, unknown>) => {
    const result = parse(values);
    assert.ok(result.success, JSON.stringify(result.error?.issues));
    const { tin, einvoiceDelivery, electronicAddress, electronicAddressScheme } = result.data;
    return { tin, einvoiceDelivery, electronicAddress, electronicAddressScheme };
  };
  assert.deepEqual(ok({}), { tin: "", einvoiceDelivery: "network", electronicAddress: "", electronicAddressScheme: "" });
  assert.equal(ok({ tin: " 198 765-4321 " }).tin, "1987654321");
  // Nothing chosen: a customer abroad is off the UAE network, unless it has a UAE TRN or a Peppol ID.
  assert.equal(ok({ countryCode: "GB" }).einvoiceDelivery, "not_on_einvoicing");
  assert.equal(ok({ countryCode: "GB", trn: "100234567800003" }).einvoiceDelivery, "network");
  assert.equal(ok({ countryCode: "GB", einvoiceDelivery: "network" }).einvoiceDelivery, "network");
  assert.deepEqual(ok({ countryCode: "GB", electronicAddress: "GB123456789", electronicAddressScheme: "9932" }), { tin: "", einvoiceDelivery: "network", electronicAddress: "GB123456789", electronicAddressScheme: "9932" });
  for (const bad of ["12345", "0987654321", "19876543210", "1987abc321"]) {
    const result = parse({ tin: bad });
    assert.equal(result.success, false, bad);
    assert.deepEqual(result.error!.issues.map((issue) => issue.path.join(".")), ["tin"], bad);
  }
  // A customer abroad keeps its own tax number, in any format (v88).
  assert.equal(ok({ countryCode: "GB", tin: " GB-123 456 " }).tin, "GB-123 456");
  assert.equal(ok({ countryCode: "GB", trn: "GB999999973", tin: "1002345678" }).tin, "1002345678", "never compared with a UAE TRN");
  assert.equal(parse({ countryCode: "GB", tin: "x".repeat(31) }).success, false);
  assert.equal(parse({ einvoiceDelivery: "fax" }).success, false);
  // Predefined endpoints typed (or sent by an older client) as the electronic address become the choice.
  assert.deepEqual(ok({ electronicAddress: " 9900000098 ", electronicAddressScheme: "0235" }), { tin: "", einvoiceDelivery: "not_on_einvoicing", electronicAddress: "", electronicAddressScheme: "" });
  assert.equal(ok({ electronicAddress: "9900000097" }).einvoiceDelivery, "not_on_einvoicing");
  assert.deepEqual(ok({ electronicAddress: "9900000099", countryCode: "GB" }), { tin: "", einvoiceDelivery: "not_on_einvoicing", electronicAddress: "", electronicAddressScheme: "" });
  // The two choices v88 retired are no longer accepted.
  assert.equal(parse({ einvoiceDelivery: "deemed_supply" }).success, false);
  assert.equal(parse({ einvoiceDelivery: "export_not_on_peppol" }).success, false);
  // A TIN typed as the electronic address: the TRN's own TIN is dropped, another one becomes the TIN.
  assert.deepEqual(ok({ trn: "100234567800003", electronicAddress: "1002345678" }), { tin: "", einvoiceDelivery: "network", electronicAddress: "", electronicAddressScheme: "" });
  assert.deepEqual(ok({ trn: "100234567800003", electronicAddress: "1112223334" }), { tin: "1112223334", einvoiceDelivery: "network", electronicAddress: "", electronicAddressScheme: "" });
  // ... unless the customer has another TIN already: then it stays the explicit address.
  assert.deepEqual(ok({ tin: "1555666777", electronicAddress: "1112223334" }), { tin: "1555666777", einvoiceDelivery: "network", electronicAddress: "1112223334", electronicAddressScheme: "0235" });
  // Another scheme is a Peppol ID: kept on the network, cleared off it.
  assert.deepEqual(ok({ electronicAddress: "5901234123457", electronicAddressScheme: "0088" }), { tin: "", einvoiceDelivery: "network", electronicAddress: "5901234123457", electronicAddressScheme: "0088" });
  assert.deepEqual(ok({ einvoiceDelivery: "not_on_einvoicing", tin: "1987654321", electronicAddress: "5901234123457", electronicAddressScheme: "0088" }), { tin: "1987654321", einvoiceDelivery: "not_on_einvoicing", electronicAddress: "", electronicAddressScheme: "" });
  // A TIN equal to the TRN's first 10 digits is derived, not stored, so it follows a corrected TRN; another TIN is kept.
  assert.equal(ok({ trn: "100234567800003", tin: "1002345678" }).tin, "");
  assert.equal(ok({ trn: "100234567800003", tin: "1112223334" }).tin, "1112223334");
  assert.equal(ok({ trn: "100234567800003", tin: "1002345678", electronicAddress: "1002345678" }).electronicAddress, "");
  // A stale predefined endpoint left in the electronic address is cleared off the network.
  assert.deepEqual(ok({ einvoiceDelivery: "not_on_einvoicing", electronicAddress: "9900000099" }), { tin: "", einvoiceDelivery: "not_on_einvoicing", electronicAddress: "", electronicAddressScheme: "" });
  assert.equal(ok({ einvoiceDelivery: "network", electronicAddress: "9900000098" }).einvoiceDelivery, "not_on_einvoicing");
  assert.equal(parse({}).data?.einvoiceSameTaxGroup, false);
  assert.equal(parse({ einvoiceSameTaxGroup: true }).data?.einvoiceSameTaxGroup, true);
  // Abroad a Peppol ID needs its scheme: without one it would be saved under the UAE TIN scheme (0235).
  const noScheme = parse({ countryCode: "DE", electronicAddress: "DE123456789" });
  assert.equal(noScheme.success, false);
  assert.deepEqual(noScheme.error!.issues.map((issue) => [issue.path.join("."), issue.message]), [["electronicAddressScheme", "Choose the scheme of the Peppol ID"]]);
  assert.deepEqual(ok({ countryCode: "DE", electronicAddress: "DE123456789", electronicAddressScheme: "9930" }), { tin: "", einvoiceDelivery: "network", electronicAddress: "DE123456789", electronicAddressScheme: "9930" });
  assert.equal(parse({ countryCode: "DE", electronicAddress: "DE123456789", einvoiceDelivery: "not_on_einvoicing" }).success, true, "off the network the ID is cleared, so no scheme is asked");
  assert.equal(ok({ countryCode: "AE", electronicAddress: "1002345678" }).electronicAddressScheme, "", "in the UAE an ID without a scheme is a TIN");
  // The Peppol ID scheme must be on the PINT AE list (checked only when an ID is entered).
  const badScheme = parse({ electronicAddress: "5901234123457", electronicAddressScheme: "9999" });
  assert.equal(badScheme.success, false);
  assert.deepEqual(badScheme.error!.issues.map((issue) => issue.path.join(".")), ["electronicAddressScheme"]);
  assert.equal(ok({ electronicAddress: "", electronicAddressScheme: "9999" }).electronicAddressScheme, "", "no ID, no scheme");
  assert.deepEqual(ok({ einvoiceDelivery: "not_on_einvoicing", tin: "1987654321", electronicAddress: "5901234123457", electronicAddressScheme: "9999" }).electronicAddressScheme, "", "off the network a stale scheme is not checked, and is cleared");
  assert.equal(ok({ electronicAddress: "123456789", electronicAddressScheme: "0192" }).electronicAddressScheme, "0192");
});
