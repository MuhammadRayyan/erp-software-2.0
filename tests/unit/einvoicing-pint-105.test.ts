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
import { buyerIssues, documentIssues, hasBlockingIssues, lineIssues, sellerIssues } from "../../src/modules/einvoicing/readiness/rules";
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
}): CanonicalDocument {
  const kind = options.kind ?? "invoice";
  const lines: CanonicalLine[] = (options.lines?.length ? options.lines : [{ qty: "1", price: "100.00" }]).map((spec, index) => {
    const category = spec.category ?? "S";
    const allowance = spec.allowance ? round2(spec.allowance) : null;
    const net = spec.net ? new Decimal(spec.net) : round2(new Decimal(spec.qty).mul(spec.price).minus(allowance ?? 0));
    const vat = category === "S" ? round2(net.mul("0.05")) : new Decimal(0);
    return {
      id: String(index + 1), sourceLineId: `l${index + 1}`, quantity: spec.qty, unitCode: spec.unit ?? "C62", unitLabel: "ea",
      netAmount: net.toFixed(2), netPrice: spec.price, grossPrice: spec.price, baseQuantity: "1",
      allowance: allowance ? { amount: allowance.toFixed(2), reasonCode: "95", reason: "Discount" } : null,
      item: {
        name: spec.name ?? `Item ${index + 1}`, description: spec.description ?? spec.name ?? `Item ${index + 1}`, sellerItemId: null,
        type: spec.type === undefined ? "G" : spec.type, hsCode: spec.hs === undefined ? "847130" : spec.hs, serviceAccountingCode: spec.sac ?? null, itemId: `i${index + 1}`,
      },
      vat: vatOf(category), lineVatAed: vat.toFixed(2), lineAmountAed: net.plus(vat).toFixed(2),
    };
  });
  const categories = [...new Set(lines.map((line) => line.vat.category as Category))];
  const allowanceOf = (category: Category) => new Decimal(options.documentAllowances?.[category] ?? 0);
  const vatBreakdown = categories.map((category) => {
    const taxable = lines.filter((line) => line.vat.category === category).reduce((sum, line) => sum.plus(line.netAmount), new Decimal(0)).minus(allowanceOf(category));
    return { ...vatOf(category), taxableAmount: taxable.toFixed(2), taxAmount: (category === "S" ? round2(taxable.mul("0.05")) : new Decimal(0)).toFixed(2) };
  });
  const allowances = categories.filter((category) => allowanceOf(category).gt(0))
    .map((category) => ({ amount: allowanceOf(category).toFixed(2), reasonCode: "95" as const, reason: "Discount", vat: vatOf(category) }));
  const lineExtension = lines.reduce((sum, line) => sum.plus(line.netAmount), new Decimal(0));
  const allowanceTotal = allowances.reduce((sum, allowance) => sum.plus(allowance.amount), new Decimal(0));
  const tax = vatBreakdown.reduce((sum, group) => sum.plus(group.taxAmount), new Decimal(0));
  const taxExclusive = lineExtension.minus(allowanceTotal);
  const onlyEO = categories.every((category) => category === "E" || category === "O");
  return {
    canonicalVersion: CANONICAL_VERSION, specificationVersion: options.spec ?? "1.0.5", documentKind: kind,
    typeCode: options.typeCode ?? (kind === "invoice" ? (onlyEO ? "480" : "380") : (onlyEO ? "81" : "381")),
    number: options.number ?? (kind === "invoice" ? "INV-0105" : "CN-0105"), uuid: "6f1c2a64-6f0b-4d8e-9a55-1f2f3e4d5c6b", issueDate: "2026-12-04",
    vatPointDate: null, dueDate: kind === "invoice" ? "2027-01-03" : null, currency: "AED", taxCurrency: "AED", fx: null, transactionFlags: "00000000",
    buyerReference: "AP-7", orderReference: "PO-1", note: options.note === undefined ? null : options.note,
    seller: { ...SELLER, ...options.seller }, buyer: { ...BUYER, ...options.buyer },
    payment: options.payment !== undefined ? options.payment : kind === "invoice" ? { meansCode: "30", accountId: "AE070331234567890123456", accountName: "Seller LLC", financialInstitutionId: "ABORAEADXXX" } : null,
    paymentTerms: options.paymentTerms === undefined ? "30 days" : options.paymentTerms,
    creditNote: kind === "credit_note" ? options.creditNote ?? { reasonCode: "DL8.61.1.D", reasonText: "Returned goods", precedingInvoice: { id: "s0", number: "INV-0099", issueDate: "2026-12-01" } } : null,
    vatBreakdown, ...(allowances.length ? { allowances } : {}),
    totals: {
      lineExtension: lineExtension.toFixed(2), ...(allowances.length ? { allowanceTotal: allowanceTotal.toFixed(2) } : {}),
      taxExclusive: taxExclusive.toFixed(2), tax: tax.toFixed(2), taxInclusive: taxExclusive.plus(tax).toFixed(2), payable: taxExclusive.plus(tax).toFixed(2),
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
  assert.ok(buyerIssues(doc.buyer).some((issue) => issue.ruleId === "BUYER_REGISTRATION" && issue.specRules.includes("ibr-149-ae")));
});

test("ibr-185-ae removed (Change 6): services without a SAC pass and are only a readiness warning", { skip: NO_105 }, () => {
  const doc = makeDoc({ lines: [{ qty: "1", price: "100.00", type: "S", hs: null, sac: null }, { qty: "1", price: "10.00", type: "B", hs: "847330", sac: null }] });
  assert.deepEqual(fatalRules(generatePintAe105Xml(doc)), []);
  if (HAS_104) assert.ok(fatalRules(generatePintAe104Xml({ ...doc, specificationVersion: "1.0.4" }), "1.0.4").includes("ibr-185-ae"));
  const issues = documentIssues(doc, { calculationVersion: 2 });
  assert.equal(hasBlockingIssues(issues), false);
  assert.deepEqual(issues.filter((issue) => issue.ruleId === "LINE_SERVICE_CODE").map((issue) => issue.severity), ["warning", "warning"]);
  // "Both" still needs the HS code (ibr-186-ae).
  assert.ok(fatalRules(generatePintAe105Xml(makeDoc({ lines: [{ qty: "1", price: "10.00", type: "B", hs: null }] }))).includes("ibr-186-ae"));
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
