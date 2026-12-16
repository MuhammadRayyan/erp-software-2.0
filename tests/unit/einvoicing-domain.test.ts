import assert from "node:assert/strict";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import { addBusinessDays, reportingDueDate } from "../../src/modules/einvoicing/domain/deadline";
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

test("reporting deadline counts 14 business days (Mon–Fri)", () => {
  assert.equal(addBusinessDays("2026-11-20", 1), "2026-11-23", "Friday + 1 business day is Monday");
  assert.equal(reportingDueDate("2026-11-20"), "2026-12-10");
  assert.equal(reportingDueDate("2026-11-21"), "2026-12-10", "a Saturday transaction counts from the next Monday");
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
  assert.deepEqual(buyerIssues(doc.buyer, { outOfScope: true }).map((i) => i.ruleId), ["BUYER_REGISTRATION"]);
  const line = doc.lines[0];
  assert.deepEqual(lineIssues({ ...line, item: { ...line.item, hsCode: null } }, 0).map((i) => i.ruleId), ["LINE_HS_CODE"]);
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
  assert.match(eInvoiceLockReason(fake("Accepted"), "sales_invoice", "x", "void", on)!, /credit note/);
  assert.match(eInvoiceLockReason(fake("Queued"), "sales_credit_note", "x", "fiscal", on)!, /queued/);
  assert.equal(eInvoiceLockReason(fake("Rejected", "provider"), "sales_invoice", "x", "fiscal", on), null);
  assert.match(eInvoiceLockReason(fake("Rejected", "reporting"), "sales_invoice", "x", "fiscal", on)!, /after it was transmitted/);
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
  assert.match(eInvoiceLockReason(fake("Rejected", "exchange"), "sales_invoice", "x", "void", off)!, /after it was transmitted/);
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
