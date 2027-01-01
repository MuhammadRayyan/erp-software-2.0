import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { existsSync, readFileSync, writeFileSync } from "node:fs";
import path from "node:path";
import test from "node:test";
import Decimal from "decimal.js";
import SaxonJS from "saxon-js";
import { CANONICAL_VERSION, type CanonicalDocument, type CanonicalLine, type CanonicalParty } from "../../src/modules/einvoicing/domain/canonical";
import { CODELIST_SOURCE } from "../../src/modules/einvoicing/domain/codelists/generated/source";
import { TAX_CATEGORY_CODES } from "../../src/modules/einvoicing/domain/codelists/generated/tax-categories";
import { LEGAL_REGISTRATION_TYPE_CODES } from "../../src/modules/einvoicing/domain/codelists/registration-types";
import { cleanIdentifier, cleanMultilineText, cleanText, isBlankText, truncateText } from "../../src/modules/einvoicing/domain/text";
import { documentTypeCode, isOutOfScopeType } from "../../src/modules/einvoicing/domain/document-type";
import { displayStatus, isInProgress, isOverdue, isRebuildableStatus, locksSource, needsAttention, shownWhileOff, statusSql, EINVOICE_STATUSES } from "../../src/modules/einvoicing/domain/status";
import { EINVOICE_ACTION_DONE, EINVOICE_STATUS_WORDS, lockMessage, refusal } from "../../src/modules/einvoicing/domain/status-words";
import { buyerIssues, documentIssues, hasBlockingIssues, isExportDocument, lineIssues, sellerIssues } from "../../src/modules/einvoicing/readiness/rules";
import { CURRENT_PINT_AE_VERSION, generateXml } from "../../src/modules/einvoicing/pint-ae/registry";
import { generatePintAe104Xml } from "../../src/modules/einvoicing/pint-ae/v1.0.4/xml-generator";
import { generatePintAe105Xml } from "../../src/modules/einvoicing/pint-ae/v1.0.5/xml-generator";
import { escapeXml, stripXmlIllegal } from "../../src/modules/einvoicing/pint-ae/xml-writer";
import { pintArtefactsAvailable, validatePintAe } from "../../src/modules/einvoicing/pint-ae/validator";

/**
 * PINT AE 1.0.5: generator, golden files, readiness rule changes and the
 * rule-by-rule behaviour of the official 1.0.5 Schematron on documents shaped
 * like ours (the Schematron cases skip when the artefacts are not fetched).
 */
const FIXTURES = path.join(import.meta.dirname, "fixtures", "einvoicing");
const HAS_105 = pintArtefactsAvailable("1.0.5");
const HAS_104 = pintArtefactsAvailable("1.0.4");
const NO_105 = !HAS_105 && "PINT AE 1.0.5 artefacts not fetched (node scripts/einvoicing/fetch-pint-artefacts.mjs)";

type Category = "S" | "Z" | "E" | "O";
type LineSpec = {
  qty: string; price: string; category?: Category; allowance?: string; net?: string;
  name?: string; description?: string; type?: "G" | "S" | "B" | null; hs?: string | null; sac?: string | null; unit?: string;
};

const round2 = (value: Decimal.Value) => new Decimal(value).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
const vatOf = (category: Category) => ({
  category,
  rate: category === "S" ? "5.00" : category === "Z" ? "0.00" : null,
  exemptionReasonCode: category === "E" ? "DL8.46.1" : null,
  exemptionReason: category === "E" ? "Certain financial services" : null,
});

const PARTY_ADDRESS = { line1: "1 Sheikh Zayed Road", line2: null, city: "Dubai", subdivision: "DXB", postalCode: null, countryCode: "AE" };
const SELLER: CanonicalParty = {
  legalName: "Seller LLC", tradingName: null, trn: "135790246801003", endpoint: { scheme: "0235", id: "1357902468" }, identifier: null,
  legalRegistration: { id: "112345678900003", type: "TL", authority: "Dubai DET" }, address: PARTY_ADDRESS,
};
const BUYER = {
  legalName: "Buyer LLC", tradingName: null, trn: "134567890123003", endpoint: { scheme: "0235", id: "1345678901" }, identifier: null,
  legalRegistration: { id: "CN-1234567", type: "TL", authority: "Abu Dhabi DED" }, address: { ...PARTY_ADDRESS, city: "Abu Dhabi", subdivision: "AUH" },
  customerId: "c1", partyKind: "business" as const,
};

/** A self-consistent canonical document (totals derived like the mapper does). */
function makeDoc(options: {
  lines?: LineSpec[]; kind?: "invoice" | "credit_note"; documentAllowances?: Partial<Record<Category, string>>; typeCode?: CanonicalDocument["typeCode"];
  seller?: Partial<CanonicalParty>; buyer?: Partial<CanonicalDocument["buyer"]>; note?: string | null; paymentTerms?: string | null;
  creditNote?: CanonicalDocument["creditNote"]; payment?: CanonicalDocument["payment"]; spec?: string; number?: string;
  /** Foreign currency: its code, decimals and rate to AED; the AED amounts are derived like the mapper's. */
  currency?: string; decimals?: number; rate?: string;
  flags?: string; delivery?: CanonicalDocument["delivery"]; precedingInvoices?: CanonicalDocument["precedingInvoices"]; sellerVatRegistered?: boolean;
}): CanonicalDocument {
  const kind = options.kind ?? "invoice";
  const dp = options.decimals ?? 2;
  const round2 = (value: Decimal.Value) => new Decimal(value).toDecimalPlaces(dp, Decimal.ROUND_HALF_UP);
  const inAed = (value: Decimal.Value) => new Decimal(value).mul(options.rate ?? 1).toDecimalPlaces(2, Decimal.ROUND_HALF_UP);
  const lines: CanonicalLine[] = (options.lines?.length ? options.lines : [{ qty: "1", price: "100.00" }]).map((spec, index) => {
    const category = spec.category ?? "S";
    const allowance = spec.allowance ? round2(spec.allowance) : null;
    const net = spec.net ? new Decimal(spec.net) : round2(new Decimal(spec.qty).mul(spec.price).minus(allowance ?? 0));
    const vat = category === "S" ? round2(net.mul("0.05")) : new Decimal(0);
    return {
      id: String(index + 1), sourceLineId: `l${index + 1}`, quantity: spec.qty, unitCode: spec.unit ?? "C62", unitLabel: "ea",
      netAmount: net.toFixed(dp), netPrice: spec.price, grossPrice: spec.price, baseQuantity: "1",
      allowance: allowance ? { amount: allowance.toFixed(dp), reasonCode: "95", reason: "Discount" } : null,
      item: {
        name: spec.name ?? `Item ${index + 1}`, description: spec.description ?? spec.name ?? `Item ${index + 1}`, sellerItemId: null,
        type: spec.type === undefined ? "G" : spec.type, hsCode: spec.hs === undefined ? "847130" : spec.hs, serviceAccountingCode: spec.sac ?? null, itemId: `i${index + 1}`,
      },
      vat: vatOf(category), lineVatAed: inAed(vat).toFixed(2), lineAmountAed: inAed(net).plus(inAed(vat)).toFixed(2),
    };
  });
  const categories = [...new Set(lines.map((line) => line.vat.category as Category))];
  const allowanceOf = (category: Category) => new Decimal(options.documentAllowances?.[category] ?? 0);
  const vatBreakdown = categories.map((category) => {
    const taxable = lines.filter((line) => line.vat.category === category).reduce((sum, line) => sum.plus(line.netAmount), new Decimal(0)).minus(allowanceOf(category));
    return { ...vatOf(category), taxableAmount: taxable.toFixed(dp), taxAmount: (category === "S" ? round2(taxable.mul("0.05")) : new Decimal(0)).toFixed(dp) };
  });
  const allowances = categories.filter((category) => allowanceOf(category).gt(0))
    .map((category) => ({ amount: allowanceOf(category).toFixed(dp), reasonCode: "95" as const, reason: "Discount", vat: vatOf(category) }));
  const lineExtension = lines.reduce((sum, line) => sum.plus(line.netAmount), new Decimal(0));
  const allowanceTotal = allowances.reduce((sum, allowance) => sum.plus(allowance.amount), new Decimal(0));
  const tax = vatBreakdown.reduce((sum, group) => sum.plus(group.taxAmount), new Decimal(0));
  const taxExclusive = lineExtension.minus(allowanceTotal);
  const onlyEO = categories.every((category) => category === "E" || category === "O");
  return {
    canonicalVersion: CANONICAL_VERSION, specificationVersion: options.spec ?? "1.0.5", documentKind: kind,
    typeCode: options.typeCode ?? (kind === "invoice" ? (onlyEO ? "480" : "380") : (onlyEO ? "81" : "381")),
    number: options.number ?? (kind === "invoice" ? "INV-0105" : "CN-0105"), uuid: "6f1c2a64-6f0b-4d8e-9a55-1f2f3e4d5c6b", issueDate: "2026-12-04",
    vatPointDate: null, dueDate: kind === "invoice" ? "2027-01-03" : null, currency: options.currency ?? "AED", taxCurrency: "AED",
    fx: options.currency && options.currency !== "AED" ? { rate: options.rate ?? "1", taxAmountAed: inAed(tax).toFixed(2), totalAmountAed: inAed(taxExclusive).plus(inAed(tax)).toFixed(2) } : null,
    transactionFlags: options.flags ?? "00000000",
    ...(options.sellerVatRegistered === false ? { sellerVatRegistered: false } : {}),
    ...(options.delivery ? { delivery: options.delivery } : {}),
    ...(options.precedingInvoices ? { precedingInvoices: options.precedingInvoices } : {}),
    buyerReference: "AP-7", orderReference: "PO-1", note: options.note === undefined ? null : options.note,
    seller: { ...SELLER, ...options.seller }, buyer: { ...BUYER, ...options.buyer },
    payment: options.payment !== undefined ? options.payment : kind === "invoice" ? { meansCode: "30", accountId: "AE070331234567890123456", accountName: "Seller LLC", financialInstitutionId: "ABORAEADXXX" } : null,
    paymentTerms: options.paymentTerms === undefined ? "30 days" : options.paymentTerms,
    creditNote: kind === "credit_note" ? options.creditNote ?? { reasonCode: "DL8.61.1.D", reasonText: "Returned goods", precedingInvoice: { id: "s0", number: "INV-0099", issueDate: "2026-12-01" } } : null,
    vatBreakdown, ...(allowances.length ? { allowances } : {}),
    totals: {
      lineExtension: lineExtension.toFixed(dp), ...(allowances.length ? { allowanceTotal: allowanceTotal.toFixed(dp) } : {}),
      taxExclusive: taxExclusive.toFixed(dp), tax: tax.toFixed(dp), taxInclusive: taxExclusive.plus(tax).toFixed(dp), payable: taxExclusive.plus(tax).toFixed(dp),
    },
    lines,
    source: { type: kind === "invoice" ? "sales_invoice" : "sales_credit_note", id: "s1", calculationVersion: 2, amountsIncludeTax: false, builtAt: "2026-12-04T00:00:00.000Z" },
  };
}

const fatalRules = (xml: string, version = "1.0.5") => validatePintAe(version, xml).issues.filter((issue) => issue.flag === "fatal").map((issue) => issue.ruleId);

/** Golden invoice: S, E (exempt) and service lines, a line discount, a discount on the total over S and E, subject, BIC. */
function goldenInvoice() {
  return makeDoc({
    lines: [
      { qty: "2", price: "500.00", name: "Laptop", description: "Laptop 14\"" },
      { qty: "2.5", price: "100.00", allowance: "25.00", name: "Support", type: "S", hs: null, sac: "998313" },
      { qty: "1", price: "100.00", category: "E", name: "Arrangement fee", type: null, hs: null },
      { qty: "3", price: "40.00", name: "Consulting hours", type: "S", hs: null, sac: null },
    ],
    documentAllowances: { S: "134.50", E: "10.00" },
    note: "Website & <portal> phase 2",
    paymentTerms: "30 days & <net>",
  });
}

function goldenCreditNote() {
  return makeDoc({
    kind: "credit_note",
    lines: [{ qty: "1", price: "500.00", name: "Laptop", description: "Laptop returned" }],
    note: "Returned goods",
    paymentTerms: null,
  });
}

function assertGolden(name: string, xml: string) {
  const file = path.join(FIXTURES, name);
  if (process.env.UPDATE_GOLDEN === "1" || !existsSync(file)) writeFileSync(file, xml);
  assert.equal(xml, readFileSync(file, "utf8"), `${name} changed (run with UPDATE_GOLDEN=1 after reviewing the diff)`);
}

test("1.0.5 is the current release and the code lists come from the 1.0.5 resources.zip", () => {
  assert.equal(CURRENT_PINT_AE_VERSION, "1.0.5");
  assert.equal(CODELIST_SOURCE.specVersion, "1.0.5");
  assert.equal(CODELIST_SOURCE.resourcesZipSha256, "93197ec3f64e644a71ca0753e830a99f859054797d149556970e1e1c1741fbb9");
  // Change 4: the margin-scheme code is the Latin N (U+004E), never the Greek Nu.
  assert.ok(TAX_CATEGORY_CODES.some((entry) => entry.code === "N"));
  assert.ok(TAX_CATEGORY_CODES.every((entry) => !entry.code.includes("Ν")));
  // Change 18: CL is gone from the registration types.
  assert.deepEqual([...LEGAL_REGISTRATION_TYPE_CODES].sort(), ["CD", "EID", "PAS", "TL"]);
});

test("registry: new documents are 1.0.5; the retired 1.0.4 generator only reproduces old snapshots", () => {
  const doc = goldenInvoice();
  assert.match(generateXml(doc), /<cbc:CustomizationID>urn:peppol:pint:billing-1@ae-1</);
  const old = { ...doc, specificationVersion: "1.0.4" };
  assert.throws(() => generateXml(old), /retired/);
  assert.equal(generateXml(old, { allowRetired: true }), generatePintAe104Xml(old));
  assert.throws(() => generateXml({ ...doc, specificationVersion: "1.0.6" }), /not supported/);
  assert.throws(() => generateXml({ ...doc, specificationVersion: "__proto__" }), /not supported/);
});

test("1.0.5 generator matches the committed golden invoice and credit note", () => {
  const invoice = generatePintAe105Xml(goldenInvoice());
  assertGolden("golden-invoice-1.0.5.xml", invoice);
  const creditNote = generatePintAe105Xml(goldenCreditNote());
  assertGolden("golden-credit-note-1.0.5.xml", creditNote);
  // IBT-022 subject, IBT-086 BIC, one BTAE-03, E allowance with IBT-196.
  assert.match(invoice, /<cbc:Note>Website &amp; &lt;portal&gt; phase 2<\/cbc:Note>/);
  assert.match(invoice, /<cac:FinancialInstitutionBranch>\s*<cbc:ID>ABORAEADXXX<\/cbc:ID>/);
  assert.match(invoice, /<cbc:ID>E<\/cbc:ID>\s*<cbc:Percent>0.00<\/cbc:Percent>\s*<cbc:TaxExemptionReasonCode>DL8.46.1</);
  assert.equal((creditNote.match(/<cac:DiscrepancyResponse>/g) ?? []).length, 1);
  assert.doesNotMatch(invoice, /InvoicePeriod|Description>Monthly/, "no frequency of billing (BTAE-06 removed, IBT-008 unused)");
  // A service line without a SAC is emitted without AdditionalItemIdentification (BTAE-17 optional).
  assert.equal((invoice.match(/schemeID="SAC"/g) ?? []).length, 1);
});

test("golden 1.0.5 files pass the official 1.0.5 Schematron", { skip: NO_105 }, () => {
  assert.deepEqual(fatalRules(generatePintAe105Xml(goldenInvoice())), []);
  assert.deepEqual(fatalRules(generatePintAe105Xml(goldenCreditNote())), []);
});

test("ibr-168-ae (Change 13): an exempt discount on the total needs IBT-196, which only the 1.0.5 generator emits", { skip: NO_105 }, () => {
  const doc = makeDoc({ lines: [{ qty: "1", price: "100.00" }, { qty: "1", price: "100.00", category: "E", type: null, hs: null }], documentAllowances: { S: "10.00", E: "10.00" } });
  assert.ok(fatalRules(generatePintAe104Xml({ ...doc, specificationVersion: "1.0.4" })).includes("ibr-168-ae"), "1.0.4 output fails 1.0.5");
  assert.deepEqual(fatalRules(generatePintAe105Xml(doc)), []);
});

test("ibr-198-ae (Change 17): a second credit note reason is refused", { skip: NO_105 }, () => {
  const xml = generatePintAe105Xml(goldenCreditNote());
  const doubled = xml.replace("</cac:DiscrepancyResponse>", "</cac:DiscrepancyResponse>\n  <cac:DiscrepancyResponse>\n    <cbc:ResponseCode>VD</cbc:ResponseCode>\n  </cac:DiscrepancyResponse>");
  assert.ok(fatalRules(doubled).includes("ibr-198-ae"));
  if (HAS_104) assert.ok(!fatalRules(doubled, "1.0.4").includes("ibr-198-ae"), "1.0.4 let it through");
});

test("ibr-122-ae (Change 5): an out-of-scope invoice (480) accepts only E and O", { skip: NO_105 }, () => {
  const eo = makeDoc({ lines: [{ qty: "1", price: "50.00", category: "E", type: null, hs: null }, { qty: "1", price: "20.00", category: "O", type: null, hs: null }] });
  assert.equal(eo.typeCode, "480");
  assert.deepEqual(fatalRules(generatePintAe105Xml(eo)), []);
  const withZero = makeDoc({ typeCode: "480", lines: [{ qty: "1", price: "50.00", category: "E", type: null, hs: null }, { qty: "1", price: "20.00", category: "Z" }] });
  assert.ok(fatalRules(generatePintAe105Xml(withZero)).includes("ibr-122-ae"));
});

test("ibr-177-ae (Change 19): every document, 480 included, needs the seller TRN; readiness blocks it first", { skip: NO_105 }, () => {
  const outOfScope = makeDoc({ seller: { trn: null }, lines: [{ qty: "1", price: "50.00", category: "E", type: null, hs: null }] });
  assert.ok(fatalRules(generatePintAe105Xml(outOfScope)).includes("ibr-177-ae"));
  if (HAS_104) assert.ok(!fatalRules(generatePintAe104Xml({ ...outOfScope, specificationVersion: "1.0.4" }), "1.0.4").includes("ibr-177-ae"));
  assert.ok(documentIssues(outOfScope, { calculationVersion: 2 }).some((issue) => issue.ruleId === "SELLER_TRN" && issue.severity === "error"));
});

test("ibr-183-ae (Change 18): CL is refused and only a TIN address (1XXXXXXXXX) is exempt", { skip: NO_105 }, () => {
  const buyer = { endpoint: { scheme: "0235", id: "9123456789" }, trn: null, identifier: "CN-1234567", legalRegistration: { id: "CN-1234567", type: "CL", authority: "DED" } };
  const xml = generatePintAe105Xml(makeDoc({ buyer }));
  assert.ok(fatalRules(xml).includes("ibr-183-ae"));
  if (HAS_104) assert.ok(!fatalRules(xml, "1.0.4").includes("ibr-183-ae"), "1.0.4 exempted any address starting with 9");
  assert.ok(buyerIssues({ ...BUYER, ...buyer }).some((issue) => issue.ruleId === "BUYER_REGISTRATION_TYPE" && /no longer accepted/.test(issue.message)));
  // On 9900000098 the type may be left out altogether (Change 20).
  const offNetwork = makeDoc({ buyer: { endpoint: { scheme: "0235", id: "9900000098" }, trn: null, identifier: "SHJ-1", legalRegistration: { id: "SHJ-1", type: null, authority: null } } });
  assert.deepEqual(fatalRules(generatePintAe105Xml(offNetwork)), []);
  assert.deepEqual(buyerIssues(offNetwork.buyer).filter((issue) => issue.severity === "error"), []);
});

test("ibr-149-ae (Change 3): a 0235 address that is not ten digits starting 1 or 9 needs IBT-047", { skip: NO_105 }, () => {
  const buyer = { endpoint: { scheme: "0235", id: "2000000001" }, trn: "134567890123003", identifier: null, legalRegistration: null };
  const doc = makeDoc({ buyer });
  assert.ok(fatalRules(generatePintAe105Xml(doc)).includes("ibr-149-ae"));
  // Readiness stops it earlier and more strictly: scheme 0235 takes a UAE TIN or a predefined address only.
  assert.ok(buyerIssues(doc.buyer).some((issue) => issue.ruleId === "BUYER_ENDPOINT_FORMAT" && issue.specRules.includes("ibr-149-ae")));
});

test("ibr-185-ae removed (Change 6): services without a SAC pass, without a note", { skip: NO_105 }, () => {
  const doc = makeDoc({ lines: [{ qty: "1", price: "100.00", type: "S", hs: null, sac: null }, { qty: "1", price: "10.00", type: "B", hs: "847330", sac: null }] });
  assert.deepEqual(fatalRules(generatePintAe105Xml(doc)), []);
  if (HAS_104) assert.ok(fatalRules(generatePintAe104Xml({ ...doc, specificationVersion: "1.0.4" }), "1.0.4").includes("ibr-185-ae"));
  const issues = documentIssues(doc, { calculationVersion: 2 });
  assert.equal(hasBlockingIssues(issues), false);
  assert.deepEqual(issues.filter((issue) => issue.ruleId === "LINE_SERVICE_CODE"), []);
  // Goods, and goods with services, without an HS code: the kind is left out, because naming it asks for the code (ibr-184-ae, ibr-186-ae).
  const uncoded = makeDoc({ lines: [{ qty: "1", price: "10.00", type: "G", hs: null }, { qty: "1", price: "10.00", type: "B", hs: null, sac: "998713" }] });
  assert.deepEqual(fatalRules(generatePintAe105Xml(uncoded)), []);
  assert.doesNotMatch(generatePintAe105Xml(uncoded), /CommodityClassification/);
  assert.deepEqual(documentIssues(uncoded, { calculationVersion: 2 }), []);
  assert.match(generatePintAe105Xml(makeDoc({ lines: [{ qty: "1", price: "10.00", type: "G", hs: "847330" }] })), /<cbc:CommodityCode>G<\/cbc:CommodityCode>\s*<cbc:ItemClassificationCode listID="HS">847330</);
});

test("ibr-147-ae (Change 24): line net amounts within 0.02 of quantity × price pass, 0.03 off fails", { skip: NO_105 }, () => {
  // 347.5 × 0.35 = 121.625: 121.63 was refused by 1.0.4 (floating point); 121.61–121.64 pass 1.0.5.
  const line = (net: string) => generatePintAe105Xml(makeDoc({ lines: [{ qty: "347.5", price: "0.35", net }] }));
  for (const net of ["121.61", "121.62", "121.63", "121.64"]) assert.ok(!fatalRules(line(net)).includes("ibr-147-ae"), net);
  for (const net of ["121.60", "121.65"]) assert.ok(fatalRules(line(net)).includes("ibr-147-ae"), net);
  if (HAS_104) assert.ok(fatalRules(generatePintAe104Xml({ ...makeDoc({ lines: [{ qty: "347.5", price: "0.35", net: "121.63" }] }), specificationVersion: "1.0.4" }), "1.0.4").includes("ibr-147-ae"));
});

test("our own rounding never relies on the tolerance: 150 lines of awkward quantities and prices are exact", { skip: NO_105 }, () => {
  let seed = 7;
  const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
  const lines: LineSpec[] = Array.from({ length: 150 }, () => ({
    qty: new Decimal(Math.floor(random() * 99_999) + 1).div(10_000).mul(Math.floor(random() * 100) + 1).toDecimalPlaces(4).toString(),
    price: new Decimal(Math.floor(random() * 1_000_000) + 1).div(100).toFixed(2),
    category: (["S", "S", "Z", "E", "O"] as const)[Math.floor(random() * 5)],
    type: null, hs: null,
  }));
  assert.deepEqual(fatalRules(generatePintAe105Xml(makeDoc({ lines, documentAllowances: { S: "0.01" } }))), []);
});

test("numbers at the edges: huge amounts, 4-decimal quantities, a 100% line discount, a zero total", { skip: NO_105 }, () => {
  const huge = makeDoc({ lines: [{ qty: "9999.9999", price: "999999999.99" }, { qty: "0.0001", price: "0.01" }] });
  assert.deepEqual(fatalRules(generatePintAe105Xml(huge)), []);
  const expected = round2(new Decimal("9999.9999").mul("999999999.99")).plus("0.00").toFixed(2);
  assert.ok(generatePintAe105Xml(huge).includes(`<cbc:LineExtensionAmount currencyID="AED">${expected}</cbc:LineExtensionAmount>`), expected);
  assert.ok(Number.isSafeInteger(Number(new Decimal(huge.totals.payable).mul(100))), "the total still fits the integer minor units the app stores");
  const freeLine = makeDoc({ lines: [{ qty: "2", price: "50.00", allowance: "100.00" }, { qty: "1", price: "10.00" }] });
  assert.deepEqual(fatalRules(generatePintAe105Xml(freeLine)), []);
  const zeroTotal = makeDoc({ lines: [{ qty: "1", price: "100.00", allowance: "100.00" }] });
  assert.equal(zeroTotal.totals.payable, "0.00");
  assert.deepEqual(fatalRules(generatePintAe105Xml(zeroTotal)), []);
  const discountEverything = makeDoc({ lines: [{ qty: "1", price: "100.00", allowance: "10.00" }], documentAllowances: { S: "90.00" } });
  assert.deepEqual(fatalRules(generatePintAe105Xml(discountEverything)), []);
});

// ---------------------------------------------------------------------------
// Hostile text

const HOSTILE = [
  "A & B <Trading> \"Co\" 'LLC' ]]> done",
  "شركة الخليج للتجارة ذ.م.م",
  "Emoji 🚚📦 and ZWJ 👩‍💻",
  "Zero​width‌join‍and﻿BOM ‮right-to-left‬",
  "Control\u0000\u0001\u0007\u0008\u000B\u000C\u000E\u001F chars",
  "Lone surrogates \uD800 and \uDFFF and ￾￿",
  "  leading and trailing  ",
  `${"Very long description ".repeat(60)}end`,
];

test("text clean-up: illegal XML characters, invisible-only values, code-point-safe truncation", () => {
  assert.equal(cleanText("  a\u0000b\tc\r\nd  "), "ab c d");
  assert.equal(cleanMultilineText("line 1\r\nline 2\u0001\r"), "line 1\nline 2");
  assert.equal(cleanText("​‌﻿ ‮"), null, "invisible only is blank");
  assert.equal(cleanText("\u0001\u0002"), null);
  assert.equal(isBlankText("  "), true, "non-breaking and em spaces are blank");
  assert.equal(isBlankText("ا"), false);
  assert.equal(cleanIdentifier("1002​3456﻿7800003"), "100234567800003", "invisible characters inside a TRN are removed");
  assert.equal(truncateText("ab😀cd", 3), "ab😀", "an emoji is never split");
  assert.equal(truncateText("😀".repeat(5), 2), "😀😀");
  assert.equal(stripXmlIllegal("x\uD83Dy\uDE00z😀"), "xyz😀", "only paired surrogates survive");
  assert.equal(escapeXml("]]><&\"'"), "]]&gt;&lt;&amp;&quot;&apos;");
});

function hostileDocument() {
  const pick = (index: number) => cleanText(HOSTILE[index % HOSTILE.length]) ?? "fallback";
  return makeDoc({
    seller: { legalName: pick(0), tradingName: pick(1), address: { ...PARTY_ADDRESS, line1: pick(2), line2: pick(6), city: pick(3) } },
    buyer: { legalName: pick(1), tradingName: pick(2), address: { ...BUYER.address, line1: pick(4), city: pick(5) } },
    note: pick(3),
    paymentTerms: cleanMultilineText(`${HOSTILE.join("\n")}\n${"😀".repeat(1200)}`),
    lines: HOSTILE.map((text) => ({ qty: "1", price: "10.00", name: truncateText(cleanText(text) ?? "x", 200), description: cleanMultilineText(text) ?? "x" })),
  });
}

test("hostile text reaches the XML escaped, without illegal characters, and the file parses", async () => {
  const xml = generatePintAe105Xml(hostileDocument());
  assert.doesNotMatch(xml, /[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/);
  assert.doesNotMatch(xml, /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/);
  assert.match(xml, /A &amp; B &lt;Trading&gt; &quot;Co&quot; &apos;LLC&apos; \]\]&gt; done/);
  assert.match(xml, /شركة الخليج للتجارة/);
  assert.match(xml, /🚚📦/);
  assert.doesNotMatch(xml, /<cbc:[A-Za-z]+>\s*<\/cbc:/, "no empty elements (ibr-079)");
  const terms = xml.match(/<cac:PaymentTerms>\s*<cbc:Note>([\s\S]*?)<\/cbc:Note>/)![1];
  assert.equal(Array.from(terms.replace(/&[a-z]+;/g, "_")).length <= 1000, true, "payment terms capped at 1000 characters");
  assert.doesNotMatch(terms, /[\uD800-\uDBFF]$/, "the cap never splits an emoji");
  // saxon-js parses (and rejects malformed XML) with getResource; its bundled types omit it.
  const parse = (text: string) => (SaxonJS as unknown as { getResource(options: { text: string; type: "xml" }): Promise<unknown> }).getResource({ text, type: "xml" });
  assert.ok(await parse(xml), "well-formed XML");
  await assert.rejects(parse("<a><b></a>"), "the parser does reject malformed XML");
  // Saxon's parser tolerates control characters; libxml2 (when installed) is strict about XML 1.0.
  const xmllint = spawnSync("xmllint", ["--noout", "-"], { input: xml, encoding: "utf8" });
  if (!xmllint.error) {
    assert.equal(xmllint.status, 0, xmllint.stderr);
    assert.notEqual(spawnSync("xmllint", ["--noout", "-"], { input: "<a>\u0001</a>", encoding: "utf8" }).status, 0, "xmllint rejects a control character");
  }
});

test("hostile text passes the official 1.0.5 Schematron", { skip: NO_105 }, () => {
  assert.deepEqual(fatalRules(generatePintAe105Xml(hostileDocument())), []);
});

test("the writer never emits an empty element, even from an unsanitised snapshot", () => {
  const doc = makeDoc({ lines: [{ qty: "1", price: "1.00" }], note: "\u0001\u0002", paymentTerms: "   " });
  const xml = generatePintAe105Xml({ ...doc, buyerReference: "\u0007", orderReference: " " });
  assert.doesNotMatch(xml, /<cbc:Note>|<cbc:BuyerReference>|<cac:OrderReference>\s*<\/cac:OrderReference>/);
});

// ---------------------------------------------------------------------------
// Readiness rules under 1.0.5

test("readiness: invisible-only names and descriptions are missing data, not valid values", () => {
  assert.deepEqual(sellerIssues({ ...SELLER, legalName: "​​" }).map((issue) => issue.ruleId), ["SELLER_NAME"]);
  assert.deepEqual(buyerIssues({ ...BUYER, legalName: "﻿" }).map((issue) => issue.ruleId), ["BUYER_NAME"]);
  const line = makeDoc({ lines: [{ qty: "1", price: "1.00" }] }).lines[0];
  assert.deepEqual(lineIssues({ ...line, item: { ...line.item, description: "​", name: "​" } }, 0).map((issue) => issue.ruleId), ["LINE_DESCRIPTION"]);
});

test("readiness: seller TRN that fails the PINT pattern, missing, or with spaces", () => {
  for (const trn of ["100000000000001", "200234567800003", "10023456780003", "1002345678000033", null]) {
    assert.ok(sellerIssues({ ...SELLER, trn }).some((issue) => issue.ruleId === "SELLER_TRN"), String(trn));
  }
  assert.deepEqual(sellerIssues({ ...SELLER, trn: "100234567800003" }), []);
});

test("readiness: registration types under 1.0.5 (CL, unknown, missing, waived on predefined endpoints)", () => {
  const withType = (type: string | null, authority: string | null = "DED", endpoint = BUYER.endpoint) =>
    buyerIssues({ ...BUYER, endpoint, legalRegistration: { id: "R-1", type, authority } }).map((issue) => issue.ruleId);
  assert.deepEqual(withType("CL"), ["BUYER_REGISTRATION_TYPE"]);
  assert.deepEqual(withType("XX"), ["BUYER_REGISTRATION_TYPE"]);
  assert.deepEqual(withType(null), ["BUYER_REGISTRATION_TYPE"]);
  assert.deepEqual(withType("TL", null), ["BUYER_REGISTRATION_AUTHORITY"]);
  const predefined = { scheme: "0235", id: "9900000098" };
  assert.deepEqual(withType(null, null, predefined), [], "type optional on 9900000098");
  assert.deepEqual(withType("TL", null, predefined), [], "authority optional on 9900000098");
  assert.deepEqual(withType("CL", null, predefined), ["BUYER_REGISTRATION_TYPE"], "an invalid value is still never sent");
  assert.deepEqual(withType("PAS", "Narnia", predefined), ["BUYER_PASSPORT_COUNTRY"], "ibr-010-ae is not waived");
  assert.deepEqual(sellerIssues({ ...SELLER, legalRegistration: { id: "1", type: "CL", authority: null } }).map((issue) => issue.ruleId), ["SELLER_REGISTRATION_TYPE"]);
});

test("readiness: units, exemption reasons, credit reasons, draft numbers, preceding invoice", () => {
  const doc = makeDoc({ lines: [{ qty: "1", price: "1.00" }, { qty: "1", price: "1.00", category: "E", type: null, hs: null }] });
  assert.deepEqual(lineIssues({ ...doc.lines[0], unitCode: "PIECES" }, 0).map((issue) => issue.ruleId), ["LINE_UNIT_CODE"]);
  assert.deepEqual(lineIssues({ ...doc.lines[1], vat: { ...doc.lines[1].vat, exemptionReasonCode: "VATEX-AE-EDU" } }, 1).filter((issue) => issue.severity === "error").map((issue) => issue.ruleId), ["LINE_EXEMPTION_REASON"]);
  const note = makeDoc({ kind: "credit_note", lines: [{ qty: "1", price: "1.00" }] });
  const reasons = (reasonCode: string | null, extra: Partial<NonNullable<CanonicalDocument["creditNote"]>> = {}) =>
    documentIssues({ ...note, creditNote: { ...note.creditNote!, reasonCode, ...extra } }, { calculationVersion: 2 }).filter((issue) => issue.severity === "error").map((issue) => issue.ruleId);
  assert.deepEqual(reasons("DL8.61.1.A"), []);
  assert.deepEqual(reasons("DL8.61.1.A DL8.61.1.B"), ["CREDIT_REASON"], "two reasons in one value (ibr-198-ae)");
  assert.deepEqual(reasons("DL8.61.1.A,VD"), ["CREDIT_REASON"]);
  assert.deepEqual(reasons(null), ["CREDIT_REASON"]);
  assert.deepEqual(reasons("VD", { precedingInvoice: null }), [], "volume discount without a preceding invoice");
  assert.deepEqual(reasons("DL8.61.1.A", { precedingInvoice: null }), ["CREDIT_PRECEDING_INVOICE"]);
  assert.deepEqual(documentIssues(doc, { calculationVersion: 2, draftNumber: "INV-0105" }).filter((issue) => issue.severity === "error").map((issue) => issue.ruleId), ["DOCUMENT_NUMBER"]);
  const warnings = (status: string | null) => documentIssues(note, { calculationVersion: 2, precedingEInvoiceStatus: status }).filter((issue) => issue.ruleId === "CREDIT_PRECEDING_NOT_EINVOICED");
  assert.equal(warnings(null).length, 1, "the invoice has no e-invoice");
  assert.equal(warnings("NotApplicable").length, 1);
  assert.equal(warnings("Accepted").length, 0);
  assert.equal(warnings(null)[0].severity, "warning", "never blocks the credit note");
});

// ---------------------------------------------------------------------------
// More cases (23 Dec 2026): a seller that is not VAT registered, foreign currency, exports and buyers abroad,
// part invoices. Each shape is the one the report's samples proved against the 1.0.5 Schematron.

const TIN_SELLER = { trn: null, taxRegistrationId: "1357902468" };
const O_LINE: LineSpec = { qty: "1", price: "1000.00", category: "O" };
const FOREIGN_ADDRESS = { line1: "12 Port Road", line2: null, city: "Kuwait City", subdivision: "Hawalli", postalCode: null, countryCode: "KW" };
const EXPORT_BUYER = { legalName: "Kuwait Trading Co", trn: null, identifier: null, identifierScheme: null, endpoint: { scheme: "0235", id: "9900000099" }, legalRegistration: null, address: FOREIGN_ADDRESS };
const errorIds = (doc: CanonicalDocument, context: Parameters<typeof documentIssues>[1] = { calculationVersion: 2 }) =>
  documentIssues(doc, context).filter((issue) => issue.severity === "error").map((issue) => issue.ruleId);

test("seller not VAT registered: a commercial invoice (480) and credit note (81) with the TIN under tax scheme TAX", { skip: NO_105 }, () => {
  const invoice = makeDoc({ seller: TIN_SELLER, sellerVatRegistered: false, lines: [O_LINE, { qty: "2", price: "50.00", category: "E", type: null, hs: null }] });
  assert.equal(invoice.typeCode, "480");
  const xml = generatePintAe105Xml(invoice);
  assert.match(xml, /<cac:PartyTaxScheme>\s*<cbc:CompanyID>1357902468<\/cbc:CompanyID>\s*<cac:TaxScheme>\s*<cbc:ID>TAX<\/cbc:ID>/);
  assert.equal((xml.match(/<cbc:CompanyID>135790246801003</g) ?? []).length, 0, "no TRN is sent");
  assert.match(xml, /<cac:ItemPriceExtension>\s*<cbc:Amount currencyID="AED">1000.00<\/cbc:Amount>\s*<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="AED">0.00</, "line VAT 0.00 is still there (ibr-104-ae)");
  assert.deepEqual(fatalRules(xml), []);
  assert.deepEqual(errorIds(invoice), []);
  const creditNote = makeDoc({ kind: "credit_note", seller: TIN_SELLER, sellerVatRegistered: false, lines: [O_LINE] });
  assert.equal(creditNote.typeCode, "81");
  assert.deepEqual(fatalRules(generatePintAe105Xml(creditNote)), []);
  assert.deepEqual(errorIds(creditNote), []);
});

test("seller not VAT registered: what is refused, by the Schematron and by readiness first", { skip: NO_105 }, () => {
  // No TIN typed: ibr-177-ae; readiness asks for it in the e-invoicing settings, and not for a TRN.
  const noTin = makeDoc({ seller: { trn: null, taxRegistrationId: null, endpoint: null }, sellerVatRegistered: false, lines: [O_LINE] });
  assert.ok(fatalRules(generatePintAe105Xml({ ...noTin, seller: { ...noTin.seller, endpoint: SELLER.endpoint } })).includes("ibr-177-ae"));
  assert.deepEqual(errorIds(noTin), ["SELLER_TIN"]);
  assert.equal(documentIssues(noTin, { calculationVersion: 2 })[0].fix.target, "einvoice-settings");
  for (const tin of ["135790246", "2357902468", "13579024680", "13579O2468"]) {
    assert.deepEqual(sellerIssues({ ...SELLER, ...TIN_SELLER, taxRegistrationId: tin }, { vatRegistered: false }).map((issue) => issue.ruleId), ["SELLER_TIN"], tin);
    if (/^\d{10}$/.test(tin)) assert.ok(fatalRules(generatePintAe105Xml(makeDoc({ seller: { trn: null, taxRegistrationId: tin }, sellerVatRegistered: false, lines: [O_LINE] }))).includes("ibr-148-ae"), tin);
  }
  // A registered seller is still asked for its TRN, never for a TIN.
  assert.deepEqual(sellerIssues({ ...SELLER, trn: null, taxRegistrationId: "1357902468" }).map((issue) => issue.ruleId), ["SELLER_TRN"]);
  // A tax invoice (380) from an unregistered seller fails ibr-134-ae: the mapper never builds one (see documentTypeCode).
  assert.ok(fatalRules(generatePintAe105Xml(makeDoc({ seller: TIN_SELLER, sellerVatRegistered: false, lines: [{ qty: "1", price: "100.00" }] }))).includes("ibr-134-ae"));
  // An old invoice that charged 5%: held with a plain message, not sent as a broken commercial invoice.
  const charged = makeDoc({ seller: TIN_SELLER, sellerVatRegistered: false, lines: [O_LINE] });
  const withVat = { ...charged, totals: { ...charged.totals, tax: "50.00", taxInclusive: "1050.00", payable: "1050.00" } };
  assert.deepEqual(errorIds(withVat), ["SELLER_NOT_VAT_REGISTERED"]);
  // The buyer's licence number is mandatory on a commercial invoice (ibr-136-ae).
  const noLicence = makeDoc({ seller: TIN_SELLER, sellerVatRegistered: false, lines: [O_LINE], buyer: { legalRegistration: null } });
  assert.ok(fatalRules(generatePintAe105Xml(noLicence)).includes("ibr-136-ae"));
  assert.deepEqual(errorIds(noLicence), ["BUYER_REGISTRATION", "BUYER_REGISTRATION_TYPE", "BUYER_REGISTRATION_AUTHORITY"]);
  // Summary, deemed-supply and margin flags are not allowed on one (ibr-157-ae); the export flag is.
  assert.ok(fatalRules(generatePintAe105Xml(makeDoc({ seller: TIN_SELLER, sellerVatRegistered: false, lines: [O_LINE], flags: "00010000" }))).includes("ibr-157-ae"));
});

test("document type: the VAT categories decide 380 / 480 and 381 / 81", () => {
  assert.equal(documentTypeCode("invoice", ["S", "O"]), "380");
  assert.equal(documentTypeCode("invoice", ["Z"]), "380");
  assert.equal(documentTypeCode("invoice", ["E", "O"]), "480");
  assert.equal(documentTypeCode("credit_note", ["O"]), "81");
  assert.equal(documentTypeCode("credit_note", ["E", "S"]), "381");
  assert.equal(documentTypeCode("invoice", []), "380", "no lines: readiness refuses the document anyway");
  assert.deepEqual(["380", "381", "480", "81", null].map(isOutOfScopeType), [false, false, true, true, false]);
});

function usdInvoice() {
  return makeDoc({
    currency: "USD", rate: "3.6725",
    lines: [
      { qty: "2", price: "500.00", name: "Laptop" },
      { qty: "3", price: "33.33", allowance: "9.99", name: "Support", type: "S", hs: null, sac: "998313" },
      { qty: "1", price: "40.00", category: "Z", name: "Freight" },
    ],
    documentAllowances: { S: "50.00" },
    note: "USD order",
  });
}
const usdCreditNote = () => makeDoc({ kind: "credit_note", currency: "USD", rate: "3.6725", lines: [{ qty: "1", price: "500.00", name: "Laptop" }], documentAllowances: { S: "25.00" }, note: "Returned goods", paymentTerms: null });

test("foreign currency: the USD invoice and credit note match their golden files and pass the Schematron", { skip: NO_105 }, () => {
  const invoice = generatePintAe105Xml(usdInvoice());
  assertGolden("golden-invoice-usd-1.0.5.xml", invoice);
  const creditNote = generatePintAe105Xml(usdCreditNote());
  assertGolden("golden-credit-note-usd-1.0.5.xml", creditNote);
  assert.deepEqual(fatalRules(invoice), []);
  assert.deepEqual(fatalRules(creditNote), []);
  for (const xml of [invoice, creditNote]) {
    assert.match(xml, /<cbc:DocumentCurrencyCode>USD<\/cbc:DocumentCurrencyCode>\s*<cbc:TaxCurrencyCode>AED</);
    assert.match(xml, /<cbc:ID>AED<\/cbc:ID>\s*<cbc:DocumentTypeCode>aedtotal-incl-vat<\/cbc:DocumentTypeCode>\s*<cbc:DocumentDescription>[\d.]+</);
    assert.match(xml, /<cbc:SourceCurrencyCode>USD<\/cbc:SourceCurrencyCode>\s*<cbc:TargetCurrencyCode>AED<\/cbc:TargetCurrencyCode>\s*<cbc:CalculationRate>3.6725</);
    assert.equal((xml.match(/<cac:TaxTotal>\s*<cbc:TaxAmount currencyID="AED">[\d.]+<\/cbc:TaxAmount>\s*<\/cac:TaxTotal>\s*<cac:LegalMonetaryTotal>/g) ?? []).length, 1, "a second TaxTotal with only the AED VAT");
    // Every amount is in USD, except the line amounts in ItemPriceExtension.
    const aedAmounts = xml.match(/currencyID="AED"/g) ?? [];
    const lineCount = (xml.match(/<cac:ItemPriceExtension>/g) ?? []).length;
    assert.equal(aedAmounts.length, 1 + 2 * lineCount);
  }
  // UBL 2.1 order: Invoice has AllowanceCharge then TaxExchangeRate; CreditNote the other way round.
  assert.ok(invoice.indexOf("<cac:TaxExchangeRate>") > invoice.indexOf("<cbc:AllowanceChargeReasonCode>95"));
  assert.ok(creditNote.indexOf("<cac:TaxExchangeRate>") < creditNote.indexOf("<cbc:AllowanceChargeReasonCode>95"));
  assert.ok(invoice.indexOf("<cac:TaxExchangeRate>") > invoice.indexOf("<cac:PaymentTerms>"));
  assert.ok(creditNote.indexOf("<cac:AdditionalDocumentReference>") > creditNote.indexOf("<cac:BillingReference>"));
});

test("foreign currency: what the Schematron refuses, and what the generator and readiness stop first", { skip: NO_105 }, () => {
  const xml = generatePintAe105Xml(usdInvoice());
  assert.ok(fatalRules(xml.replace(/<cac:AdditionalDocumentReference>[\s\S]*?<\/cac:AdditionalDocumentReference>\s*/, "")).includes("ibr-175-ae"), "no AED total");
  assert.ok(fatalRules(xml.replace(/<cac:TaxExchangeRate>[\s\S]*?<\/cac:TaxExchangeRate>\s*/, "")).includes("ibr-159-ae"), "no rate");
  assert.ok(fatalRules(xml.replace("<cbc:CalculationRate>3.6725<", "<cbc:CalculationRate>3.6725001<")).includes("ibr-002-ae"), "7 decimals");
  assert.ok(fatalRules(xml.replace("<cbc:SourceCurrencyCode>USD<", "<cbc:SourceCurrencyCode>EUR<")).includes("ibr-153-ae"));
  assert.throws(() => generatePintAe105Xml({ ...usdInvoice(), fx: null }), /needs its AED amounts/);
  assert.deepEqual(errorIds({ ...usdInvoice(), fx: { rate: "0", taxAmountAed: "0.00", totalAmountAed: "0.00" } }), ["EXCHANGE_RATE"]);
  assert.deepEqual(errorIds(usdInvoice()), []);
  // An AED document carries none of it.
  const aed = generatePintAe105Xml(goldenInvoice());
  assert.doesNotMatch(aed, /TaxCurrencyCode|TaxExchangeRate|aedtotal-incl-vat|<cac:Delivery>/);
});

test("foreign currency: currencies with 0 and 3 decimals, a whole-number rate, a fully discounted line", { skip: NO_105 }, () => {
  const yen = makeDoc({ currency: "JPY", decimals: 0, rate: "0.0245", lines: [{ qty: "3", price: "1500" }, { qty: "1", price: "333", allowance: "33" }] });
  const yenXml = generatePintAe105Xml(yen);
  assert.match(yenXml, /<cbc:PayableAmount currencyID="JPY">5040<\/cbc:PayableAmount>/);
  assert.match(yenXml, /<cbc:Amount currencyID="JPY">0<\/cbc:Amount>\s*<cbc:BaseAmount currencyID="JPY">1500</, "the zero price allowance has the currency's decimals");
  assert.deepEqual(fatalRules(yenXml), []);
  const dinar = makeDoc({ currency: "KWD", decimals: 3, rate: "11.95", lines: [{ qty: "2.5", price: "10.125" }], documentAllowances: { S: "1.313" } });
  const dinarXml = generatePintAe105Xml(dinar);
  assert.match(dinarXml, /<cbc:LineExtensionAmount currencyID="KWD">25.313<\/cbc:LineExtensionAmount>/);
  assert.match(dinarXml, /<cbc:Amount currencyID="KWD">0.000<\/cbc:Amount>/);
  assert.deepEqual(fatalRules(dinarXml), []);
  assert.deepEqual(fatalRules(generatePintAe105Xml(makeDoc({ currency: "SAR", rate: "1", lines: [{ qty: "1", price: "100.00" }] }))), []);
  const free = makeDoc({ currency: "USD", rate: "3.672501", lines: [{ qty: "4", price: "25.00", allowance: "100.00" }, { qty: "1", price: "10.00" }] });
  assert.equal(free.lines[0].lineAmountAed, "0.00");
  assert.deepEqual(fatalRules(generatePintAe105Xml(free)), []);
});

test("exports: flag 00000001, the predefined address 9900000099 and the deliver-to address", { skip: NO_105 }, () => {
  const z: LineSpec = { qty: "10", price: "120.00", category: "Z" };
  const doc = makeDoc({ flags: "00000001", buyer: EXPORT_BUYER, delivery: FOREIGN_ADDRESS, lines: [z] });
  assert.equal(isExportDocument(doc), true);
  const xml = generatePintAe105Xml(doc);
  assert.match(xml, /<cbc:ProfileExecutionID>00000001</);
  assert.match(xml, /<\/cac:AccountingCustomerParty>\s*<cac:Delivery>\s*<cac:DeliveryLocation>\s*<cac:Address>\s*<cbc:StreetName>12 Port Road<\/cbc:StreetName>\s*<cbc:CityName>Kuwait City<\/cbc:CityName>\s*<cbc:CountrySubentity>Hawalli<\/cbc:CountrySubentity>\s*<cac:Country>\s*<cbc:IdentificationCode>KW</);
  assert.ok(xml.indexOf("<cac:Delivery>") < xml.indexOf("<cac:PaymentMeans>"));
  assert.deepEqual(fatalRules(xml), []);
  assert.deepEqual(errorIds(doc), [], "no buyer TRN, TIN or licence is needed on an export");
  // Without the address ibr-152-ae fails; the same missing region is a readiness issue on the customer.
  assert.ok(fatalRules(generatePintAe105Xml({ ...doc, delivery: null })).includes("ibr-152-ae"));
  const noRegion = { ...FOREIGN_ADDRESS, subdivision: null };
  assert.ok(fatalRules(generatePintAe105Xml({ ...doc, delivery: noRegion })).includes("ibr-152-ae"));
  assert.deepEqual(errorIds({ ...doc, buyer: { ...doc.buyer, address: noRegion }, delivery: noRegion }), ["BUYER_SUBDIVISION"]);
  // 9900000099 without the flag is refused (ibr-135-ae): the mapper only uses it on an export.
  assert.ok(fatalRules(generatePintAe105Xml({ ...doc, transactionFlags: "00000000" })).includes("ibr-135-ae"));
  // An export customer that joined Peppol: its own address, the export flag stays.
  const onPeppol = makeDoc({ flags: "00000001", delivery: FOREIGN_ADDRESS, lines: [z], buyer: { ...EXPORT_BUYER, trn: "FR12345678901", endpoint: { scheme: "0009", id: "12345678200077" }, address: { ...FOREIGN_ADDRESS, countryCode: "FR", subdivision: "IDF" } } });
  assert.deepEqual(fatalRules(generatePintAe105Xml(onPeppol)), []);
  assert.deepEqual(errorIds(onPeppol), []);
  // Mixed lines: one export line next to a standard-rated one; the flag is set once for the document.
  const mixed = makeDoc({ flags: "00000001", buyer: EXPORT_BUYER, delivery: FOREIGN_ADDRESS, lines: [z, { qty: "1", price: "100.00" }] });
  assert.equal(mixed.typeCode, "380");
  assert.deepEqual(fatalRules(generatePintAe105Xml(mixed)), []);
  // Services exported in USD, and the credit note of an export.
  assert.deepEqual(fatalRules(generatePintAe105Xml(makeDoc({ flags: "00000001", buyer: EXPORT_BUYER, delivery: FOREIGN_ADDRESS, currency: "USD", rate: "3.6725", lines: [{ ...z, type: "S", hs: null }] }))), []);
  assert.deepEqual(fatalRules(generatePintAe105Xml(makeDoc({ kind: "credit_note", flags: "00000001", buyer: EXPORT_BUYER, delivery: FOREIGN_ADDRESS, lines: [z] }))), []);
  // An export delivered to an address in the UAE needs the emirate code like any UAE address (ibr-128-ae).
  assert.ok(fatalRules(generatePintAe105Xml({ ...doc, delivery: { ...FOREIGN_ADDRESS, countryCode: "AE" } })).includes("ibr-128-ae"));
  assert.deepEqual(fatalRules(generatePintAe105Xml({ ...doc, delivery: PARTY_ADDRESS })), []);
});

test("buyer abroad without an export: 9900000098 and its own tax number, no scheme", { skip: NO_105 }, () => {
  const french = { legalName: "France SARL", trn: null, identifier: "FR-TIN-123", identifierScheme: null, endpoint: { scheme: "0235", id: "9900000098" }, legalRegistration: { id: "RCS 555", type: null, authority: null }, address: { ...FOREIGN_ADDRESS, countryCode: "FR", subdivision: "IDF" } };
  const service = makeDoc({ buyer: french, lines: [{ qty: "1", price: "900.00", category: "O", type: "S", hs: null }] });
  assert.equal(service.typeCode, "480");
  const xml = generatePintAe105Xml(service);
  assert.match(xml, /<cac:PartyIdentification>\s*<cbc:ID>FR-TIN-123<\/cbc:ID>/, "no schemeID on a foreign tax number");
  assert.deepEqual(fatalRules(xml), []);
  assert.deepEqual(errorIds(service), []);
  // A foreign VAT number alone is enough, and is not held to the UAE TRN format (ibr-132-ae applies in the UAE only).
  const vatOnly = makeDoc({ buyer: { ...french, identifier: null, trn: "FR12345678901", legalRegistration: null }, lines: [{ qty: "1", price: "900.00" }] });
  assert.deepEqual(fatalRules(generatePintAe105Xml(vatOnly)), []);
  assert.deepEqual(errorIds(vatOnly), []);
  // Neither: ibr-135-ae, and readiness asks for the tax number.
  const none = makeDoc({ buyer: { ...french, identifier: null }, lines: [{ qty: "1", price: "900.00" }] });
  assert.ok(fatalRules(generatePintAe105Xml(none)).includes("ibr-135-ae"));
  assert.deepEqual(errorIds(none), ["BUYER_IDENTIFIER"]);
  // A commercial invoice needs its registration number as well (ibr-136-ae).
  assert.deepEqual(errorIds({ ...service, buyer: { ...service.buyer, legalRegistration: null } }), ["BUYER_REGISTRATION"]);
});

test("a later part invoice names the earlier invoices of its order (IBG-03)", { skip: NO_105 }, () => {
  const doc = makeDoc({ lines: [{ qty: "1", price: "400.00" }], precedingInvoices: [{ id: "a", number: "INV-0101", issueDate: "2026-11-01" }, { id: "b", number: "INV-0102", issueDate: "2026-11-20" }] });
  const xml = generatePintAe105Xml(doc);
  assert.equal((xml.match(/<cac:BillingReference>/g) ?? []).length, 2);
  assert.match(xml, /<cac:OrderReference>[\s\S]*?<\/cac:OrderReference>\s*<cac:BillingReference>\s*<cac:InvoiceDocumentReference>\s*<cbc:ID>INV-0101<\/cbc:ID>\s*<cbc:IssueDate>2026-11-01</);
  assert.deepEqual(fatalRules(xml), []);
  // A credit note keeps its one reference; earlier invoices are an invoice matter.
  const note = generatePintAe105Xml({ ...goldenCreditNote(), precedingInvoices: [{ id: "a", number: "INV-0101", issueDate: "2026-11-01" }] });
  assert.equal((note.match(/<cac:BillingReference>/g) ?? []).length, 1);
  assert.doesNotMatch(note, /INV-0101/);
});

// ---------------------------------------------------------------------------
// One rule, one function (F5); one word per status (F4)

test("status rules: attention, progress, locks and rebuilds, and the SQL built from the same lists", async () => {
  assert.equal(displayStatus("NotApplicable", "unsupported"), "Unsupported");
  assert.equal(displayStatus("NotApplicable", "consumer"), "NotApplicable");
  assert.equal(displayStatus("NotApplicable", null), "NotApplicable");
  assert.equal(displayStatus("Ready", "unsupported"), "Ready", "the code only counts on a NotApplicable document");
  assert.equal(displayStatus("Unsupported"), "Unsupported");
  assert.equal(isOverdue({ status: "Ready", environment: "production", reportDueDate: "2026-12-01" }, "2026-12-02"), true);
  assert.equal(isOverdue({ status: "Ready", environment: "production", reportDueDate: "2026-12-02" }, "2026-12-02"), false, "due today is not overdue");
  assert.equal(isOverdue({ status: "Ready", environment: "mock", reportDueDate: "2026-12-01" }, "2026-12-02"), false, "practice has no deadline");
  assert.equal(isOverdue({ status: "Cancelled", environment: "production", reportDueDate: "2026-12-01" }, "2026-12-02"), false, "a refused invoice that was cancelled is done with");
  assert.equal(displayStatus("Rejected", null, true), "Cancelled");
  assert.equal(displayStatus("Ready", null, true), "Ready", "a cancelled invoice that was never sent still has to go");
  assert.equal(needsAttention({ status: "Cancelled" }), false);
  assert.equal(isOverdue({ status: "Accepted", environment: "production", reportDueDate: "2026-12-01" }, "2026-12-02"), false);
  assert.equal(isOverdue({ status: "Unsupported", environment: "production", reportDueDate: "2026-12-01" }, "2026-12-02"), false);
  assert.equal(isInProgress({ status: "Failed", nextAttemptAt: "2026-12-01T00:00:00Z" }), true);
  assert.equal(isInProgress({ status: "Failed", nextAttemptAt: null }), false);
  assert.equal(isRebuildableStatus({ status: "Rejected", rejectionStage: "provider" }), true);
  assert.equal(isRebuildableStatus({ status: "Rejected", rejectionStage: "exchange" }), false);
  assert.equal(isRebuildableStatus({ status: "Unsupported" }), true);
  assert.equal(locksSource({ status: "Rejected", rejectionStage: null }), true, "a rejection of unknown stage stays locked");
  assert.equal(locksSource({ status: "Rejected", rejectionStage: "provider" }), false);

  // The SQL and the functions agree on every status, with and without a deadline passed, a retry pending or the unsupported code.
  const Database = (await import("better-sqlite3")).default;
  const db = new Database(":memory:");
  db.exec(`CREATE TABLE einvoice_documents (id INTEGER PRIMARY KEY, source_type TEXT DEFAULT 'sales_invoice', source_id TEXT, environment TEXT, status TEXT, not_applicable_code TEXT, next_attempt_at TEXT, report_due_date TEXT);
    CREATE TABLE sales_invoices (id TEXT PRIMARY KEY, total_minor INTEGER);
    CREATE TABLE sales_credit_notes (id INTEGER PRIMARY KEY, source_invoice_id TEXT, document_status TEXT, total_minor INTEGER);
    INSERT INTO sales_invoices VALUES ('live', 10000), ('cancelled', 10000);
    INSERT INTO sales_credit_notes (source_invoice_id, document_status, total_minor) VALUES ('live', 'posted', 9999), ('live', 'draft', 10000), ('live', 'void', 10000), ('cancelled', 'posted', 4000), ('cancelled', 'posted', 6000)`);
  const today = "2026-12-10";
  const rows: { status: (typeof EINVOICE_STATUSES)[number]; code: string | null; next: string | null; due: string | null; source: string; environment: string }[] = [];
  for (const status of EINVOICE_STATUSES) for (const code of [null, "consumer", "unsupported"]) for (const next of [null, "2026-12-11T00:00:00Z"]) for (const due of [null, "2026-12-09", "2026-12-10"]) for (const source of ["live", "cancelled"]) for (const environment of ["mock", "production"]) rows.push({ status, code, next, due, source, environment });
  const insert = db.prepare("INSERT INTO einvoice_documents (status, not_applicable_code, next_attempt_at, report_due_date, source_id, environment) VALUES (?, ?, ?, ?, ?, ?)");
  for (const row of rows) insert.run(row.status, row.code, row.next, row.due, row.source, row.environment);
  const rules = statusSql("d");
  const matching = (condition: string, ...params: string[]) => new Set((db.prepare(`SELECT id FROM einvoice_documents d WHERE ${condition}`).all(...params) as { id: number }[]).map((row) => row.id));
  const attention = matching(rules.attention("?"), today);
  const inProgress = matching(rules.inProgress);
  const overdue = matching(rules.overdue("?"), today);
  const unsupported = matching(rules.unsupported);
  const notNeeded = matching(rules.notNeeded);
  const cancelled = matching(rules.cancelled);
  const open = matching(rules.open);
  const whileOff = matching(rules.shownWhileOff);
  rows.forEach((row, index) => {
    const id = index + 1;
    const label = JSON.stringify(row);
    const shown = displayStatus(row.status, row.code, row.source === "cancelled");
    const late = isOverdue({ status: shown, reportDueDate: row.due, environment: row.environment }, today);
    assert.equal(attention.has(id), needsAttention({ status: shown, notApplicableCode: row.code, nextAttemptAt: row.next, overdue: late }), `attention ${label}`);
    assert.equal(inProgress.has(id), isInProgress({ status: row.status, nextAttemptAt: row.next }), `in progress ${label}`);
    assert.equal(overdue.has(id), late, `overdue ${label}`);
    assert.equal(unsupported.has(id), shown === "Unsupported", `unsupported ${label}`);
    assert.equal(notNeeded.has(id), shown === "NotApplicable", `not needed ${label}`);
    assert.equal(cancelled.has(id), shown === "Cancelled", `cancelled ${label}`);
    assert.equal(whileOff.has(id), shownWhileOff(row), `while off ${label}`);
    if (attention.has(id) || inProgress.has(id)) assert.ok(open.has(id), `open ${label}`);
    if (cancelled.has(id)) assert.ok(!open.has(id) && !attention.has(id), `done with ${label}`);
  });
  assert.equal(unsupported.size + notNeeded.size, rows.filter((row) => row.status === "NotApplicable").length);
  db.close();
});

test("status words: one label per status, the same vocabulary in toasts, refusals and lock messages", () => {
  const labels = Object.fromEntries(Object.entries(EINVOICE_STATUS_WORDS).map(([status, words]) => [status, words.label]));
  assert.deepEqual(labels, {
    NotApplicable: "Not needed", Unsupported: "Can't be made here", Cancelled: "Cancelled", NeedsData: "Needs details", Ready: "Ready to send", Queued: "Sending", Submitting: "Sending",
    Submitted: "Sent", Accepted: "Delivered", Rejected: "Rejected", Failed: "Not sent yet", Held: "On hold",
  });
  // No screen word leaks an internal status name or the old vocabulary.
  const everything = [
    ...Object.values(EINVOICE_STATUS_WORDS).flatMap((words) => Object.values(words)),
    ...Object.values(EINVOICE_ACTION_DONE),
    ...EINVOICE_STATUSES.flatMap((status) => [refusal("send", status), refusal("rebuild", status), lockMessage("sales_invoice", status) ?? "", lockMessage("sales_credit_note", status) ?? ""]),
  ].join("\n");
  assert.doesNotMatch(everything, /NeedsData|NotApplicable|Queued|Submitt|Accepted|submission|submit\b|needs data|queued/i);
  assert.equal(refusal("send", "Accepted"), "This e-invoice can't be sent: it is \"Delivered\".");
  assert.equal(lockMessage("sales_invoice", "Ready"), null);
  assert.match(lockMessage("sales_credit_note", "Queued")!, /^This credit note's e-invoice is being sent\. Cancel sending first/);
  assert.match(lockMessage("sales_invoice", "Accepted")!, /^Delivered as an e-invoice\. To change it, cancel it with a corrected copy\.$/);
  assert.equal(lockMessage("sales_invoice", "Failed"), "The provider may have this e-invoice already. To change it, cancel it with a corrected copy.");
});

test("a zero-rated sale abroad that is not marked as an export is held, with the question asked once", { skip: NO_105 }, () => {
  const z: LineSpec = { qty: "1", price: "100.00", category: "Z" };
  const british = { legalName: "GB VAT Ltd", trn: "GB123456789", identifier: null, identifierScheme: null, endpoint: { scheme: "0235", id: "9900000098" }, legalRegistration: null, address: { ...FOREIGN_ADDRESS, countryCode: "GB", subdivision: "London" } };
  const unmarked = makeDoc({ buyer: british, lines: [z, { qty: "1", price: "10.00" }] });
  // It passes the official check, which is why readiness has to ask.
  assert.deepEqual(fatalRules(generatePintAe105Xml(unmarked)), []);
  const issues = documentIssues(unmarked, { calculationVersion: 2 }).filter((issue) => issue.severity === "error");
  assert.deepEqual(issues.map((issue) => [issue.ruleId, issue.fix.target]), [["EXPORT_NOT_MARKED", "tax-code"]]);
  assert.match(issues[0].message, /if this is an export, use a tax code with Export ticked/);
  // Without any tax number: still only the export question, not "Customer has no tax number" beside it.
  assert.deepEqual(errorIds({ ...unmarked, buyer: { ...unmarked.buyer, trn: null } }), ["EXPORT_NOT_MARKED"]);
  // Marked as an export, standard-rated or out of scope abroad, or zero-rated in the UAE: not asked.
  assert.deepEqual(errorIds(makeDoc({ flags: "00000001", buyer: { ...british, endpoint: { scheme: "0235", id: "9900000099" } }, delivery: british.address, lines: [z] })), []);
  assert.deepEqual(errorIds(makeDoc({ buyer: british, lines: [{ qty: "1", price: "10.00" }] })), []);
  assert.deepEqual(errorIds(makeDoc({ lines: [z] })), []);
  // A seller that is not VAT registered sends such a line as out of scope, so there is no zero rate to ask about.
  assert.deepEqual(errorIds(makeDoc({ seller: TIN_SELLER, sellerVatRegistered: false, buyer: { ...british, legalRegistration: { id: "GB-1", type: null, authority: null } }, lines: [O_LINE] })), []);
});

test("the seller's address under scheme 0235 is a TIN", () => {
  assert.deepEqual(sellerIssues({ ...SELLER, endpoint: { scheme: "0235", id: "2357902468" } }).map((issue) => [issue.ruleId, issue.fix.target]), [["SELLER_ENDPOINT", "einvoice-settings"]]);
  assert.deepEqual(sellerIssues({ ...SELLER, endpoint: { scheme: "0235", id: "135790246" } }).map((issue) => issue.ruleId), ["SELLER_ENDPOINT"]);
  assert.deepEqual(sellerIssues({ ...SELLER, ...TIN_SELLER, endpoint: null }, { vatRegistered: false }), [], "an unregistered seller's missing address is the TIN issue, when the TIN is missing");
});

test("VAT registration is read as at a date", async () => {
  const { vatRegisteredOn } = await import("../../src/modules/tax/vat-registration");
  const now = (vatRegistered: boolean, effectiveDate: string | null = null, deregistrationDate: string | null = null) => ({ vatRegistered, effectiveDate, deregistrationDate });
  // No dates: today's answer stands for every document.
  assert.deepEqual([vatRegisteredOn(now(true), "2020-01-01"), vatRegisteredOn(now(false), "2030-01-01"), vatRegisteredOn(now(true, "2027-01-01"), null)], [true, false, true]);
  // Registered from 1 Jan 2027: before it not, on the day and after it yes.
  assert.deepEqual(["2026-12-31", "2027-01-01", "2027-06-01"].map((date) => vatRegisteredOn(now(true, "2027-01-01"), date)), [false, true, true]);
  // Deregistered on 1 Jul 2027 (today not registered): the period before it was, the day itself and later not.
  assert.deepEqual(["2026-12-31", "2027-01-01", "2027-06-30", "2027-07-01", "2028-01-01"].map((date) => vatRegisteredOn(now(false, "2027-01-01", "2027-07-01"), date)), [false, true, true, false, false]);
  assert.deepEqual(["2027-06-30", "2027-07-01"].map((date) => vatRegisteredOn(now(false, null, "2027-07-01"), date)), [true, false]);
  // A deregistration date in the future, while still registered.
  assert.deepEqual(["2027-06-30", "2027-07-01"].map((date) => vatRegisteredOn(now(true, "2027-01-01", "2027-07-01"), date)), [true, false]);
  // Not registered today, with only an old effective date left in the form: not registered.
  assert.equal(vatRegisteredOn(now(false, "2027-01-01"), "2027-03-01"), false);
});

// The Schematron does not check element order; the UBL 2.1 XSD does. It is not vendored (58 MB zip from
// https://docs.oasis-open.org/ubl/os-UBL-2.1/UBL-2.1.zip): unzip its xsd/ folder and set ERP_UBL_XSD_DIR to it, as tests/accounting/einvoicing-phase1.test.ts does.
const UBL_XSD_DIR = process.env.ERP_UBL_XSD_DIR;
test("every case is schema-valid UBL 2.1 (element order)", { skip: !UBL_XSD_DIR && "set ERP_UBL_XSD_DIR to the xsd folder of UBL 2.1" }, () => {
  const z: LineSpec = { qty: "10", price: "120.00", category: "Z" };
  const cases: Record<string, CanonicalDocument> = {
    invoice: goldenInvoice(),
    creditNote: goldenCreditNote(),
    usdInvoice: usdInvoice(),
    usdCreditNote: usdCreditNote(),
    unregisteredInvoice: makeDoc({ seller: TIN_SELLER, sellerVatRegistered: false, lines: [O_LINE] }),
    unregisteredCreditNote: makeDoc({ kind: "credit_note", seller: TIN_SELLER, sellerVatRegistered: false, lines: [O_LINE] }),
    exportInvoice: makeDoc({ flags: "00000001", buyer: EXPORT_BUYER, delivery: FOREIGN_ADDRESS, lines: [z], documentAllowances: { Z: "20.00" } }),
    exportUsdCreditNote: makeDoc({ kind: "credit_note", flags: "00000001", buyer: EXPORT_BUYER, delivery: FOREIGN_ADDRESS, currency: "USD", rate: "3.6725", lines: [z], documentAllowances: { Z: "20.00" } }),
    partInvoice: makeDoc({ currency: "KWD", decimals: 3, rate: "11.95", lines: [{ qty: "1", price: "400.000" }], precedingInvoices: [{ id: "a", number: "INV-0101", issueDate: "2026-11-01" }] }),
  };
  for (const [name, doc] of Object.entries(cases)) {
    const schema = path.join(UBL_XSD_DIR!, "maindoc", doc.documentKind === "invoice" ? "UBL-Invoice-2.1.xsd" : "UBL-CreditNote-2.1.xsd");
    const result = spawnSync("xmllint", ["--noout", "--schema", schema, "-"], { input: generatePintAe105Xml(doc), encoding: "utf8" });
    assert.equal(result.status, 0, `${name}: ${result.stderr}`);
  }
});
