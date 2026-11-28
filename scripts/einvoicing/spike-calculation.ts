// E-invoicing plan, Phase 0.5: calculation conformance spike.
//
// Generates random sales invoices, runs them through the app's real line
// calculator (calculateLines/totalsForLines on a freshly migrated database),
// emits minimal PINT AE 1.0.4 UBL for the totals, and validates each document
// with the official Schematron. Two VAT strategies are compared:
//   A. per-line: category VAT = sum of the rounded line VAT (what the app stores)
//   B. category: category VAT = round(taxable x rate) (remainder allocated to lines)
//
//   npx tsx --import ./scripts/server-only-node.mjs scripts/einvoicing/spike-calculation.ts [count] [seed] [report.md]
//
// Requires the artefacts: node scripts/einvoicing/fetch-pint-artefacts.mjs
// Prints a Markdown report (and writes it to report.md when given). The result
// of the 2026-11-28 run is recorded in docs/EINVOICING_PLAN.md, section 5.5.

import Database from "better-sqlite3";
import { writeFileSync } from "node:fs";
import Decimal from "decimal.js";
import { businessMigrations } from "../../src/core/db/business-migrations";
import { runMigrations } from "../../src/core/db/migrations/runner";
import { calculateLines, totalsForLines, type StoredLine } from "../../src/modules/accounting/services/document-line-calculator";
import { validatePintAe104 } from "../../src/modules/einvoicing/pint-ae/v1.0.4/validator";

const COUNT = Number(process.argv[2] ?? 250);
let seed = Number(process.argv[3] ?? 20261128);
const random = () => { seed = (seed * 1103515245 + 12345) % 2147483648; return seed / 2147483648; };
const pick = <T,>(items: readonly T[]) => items[Math.floor(random() * items.length)];

const sqlite = new Database(":memory:");
runMigrations(sqlite, { label: "spike", migrations: businessMigrations });
const salesAccount = (sqlite.prepare("SELECT id FROM accounts WHERE type = 'income' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
type TaxRow = { id: string; vat_category: string; rate_basis_points: number };
const taxCodes = sqlite.prepare("SELECT id, vat_category, rate_basis_points FROM tax_codes WHERE is_active = 1 AND direction IN ('sales', 'both') AND vat_category IN ('standard', 'zero_rated', 'exempt', 'out_of_scope')").all() as TaxRow[];
const byCategory = (category: string) => taxCodes.find((code) => code.vat_category === category)!;
const PINT: Record<string, string> = { standard: "S", zero_rated: "Z", exempt: "E", out_of_scope: "O" };

const money = (minor: number | Decimal) => new Decimal(minor).div(100).toFixed(2);
const esc = (s: string) => s.replace(/&/g, "&amp;").replace(/</g, "&lt;");

type Scenario = { lines: number; inclusive: boolean; categories: string[]; discounts: boolean; fractionalQty: boolean };

function randomScenario(): Scenario {
  const size = random() < 0.6 ? 1 + Math.floor(random() * 5) : random() < 0.75 ? 6 + Math.floor(random() * 20) : 26 + Math.floor(random() * 75);
  const categories = random() < 0.6 ? ["standard"] : ["standard", "zero_rated", "exempt", "out_of_scope"].filter(() => random() < 0.6);
  // A tax invoice (380) may not consist of exempt/out-of-scope lines only (ibr-151-ae).
  const withTaxable = categories.some((c) => c === "standard" || c === "zero_rated") ? categories : [...categories, "standard"];
  return { lines: size, inclusive: random() < 0.3, categories: withTaxable, discounts: random() < 0.5, fractionalQty: random() < 0.4 };
}

function randomLines(scenario: Scenario) {
  return Array.from({ length: scenario.lines }, (_, index) => {
    const category = index === 0 ? (scenario.categories.includes("standard") ? "standard" : "zero_rated") : pick(scenario.categories);
    const quantity = scenario.fractionalQty ? (random() * 50 + 0.0001).toFixed(4) : String(1 + Math.floor(random() * 20));
    const unitPrice = (random() < 0.3 ? random() * 10 : random() * 2500).toFixed(2);
    const discountType = scenario.discounts && random() < 0.5 ? pick(["percentage", "fixed"] as const) : "none";
    const discountValue = discountType === "percentage" ? (random() * 30).toFixed(2) : discountType === "fixed" ? (random() * 5).toFixed(2) : "0";
    return {
      description: `Line ${index + 1}`,
      quantity: Number(quantity) > 0 ? quantity : "1",
      unitPrice: Number(unitPrice) > 0 ? unitPrice : "1.00",
      discountType, discountValue,
      salesAccountId: salesAccount,
      taxCodeId: byCategory(category).id,
      projectId: "",
    };
  });
}

/** Category VAT under strategy B and the per-line VAT re-allocated to sum to it (largest remainder). */
function categoryLevelVat(lines: StoredLine[], rateOf: (line: StoredLine) => number) {
  const groups = new Map<string, StoredLine[]>();
  for (const line of lines) groups.set(line.taxCodeId, [...(groups.get(line.taxCodeId) ?? []), line]);
  const lineVat = new Map<string, number>();
  for (const group of groups.values()) {
    const rate = rateOf(group[0]);
    const taxable = group.reduce((sum, line) => sum + line.netAmountMinor, 0);
    const total = Number(new Decimal(taxable).mul(rate).div(10000).toDecimalPlaces(0, Decimal.ROUND_HALF_UP));
    const exact = group.map((line) => new Decimal(line.netAmountMinor).mul(rate).div(10000));
    const floors = exact.map((value) => value.floor().toNumber());
    let remainder = total - floors.reduce((a, b) => a + b, 0);
    const order = exact.map((value, i) => ({ i, frac: value.minus(value.floor()).toNumber() })).sort((a, b) => b.frac - a.frac);
    for (const { i } of order) { if (remainder <= 0) break; floors[i] += 1; remainder -= 1; }
    group.forEach((line, i) => lineVat.set(line.id, floors[i]));
  }
  return lineVat;
}

function buildXml(id: number, lines: StoredLine[], inclusive: boolean, vatOf: (line: StoredLine) => number) {
  const rateOf = (line: StoredLine) => taxCodes.find((code) => code.id === line.taxCodeId)!;
  const categories = new Map<string, { code: TaxRow; taxable: number; tax: number }>();
  for (const line of lines) {
    const code = rateOf(line);
    const entry = categories.get(code.id) ?? { code, taxable: 0, tax: 0 };
    entry.taxable += line.netAmountMinor;
    entry.tax += vatOf(line);
    categories.set(code.id, entry);
  }
  const net = lines.reduce((s, l) => s + l.netAmountMinor, 0);
  const tax = [...categories.values()].reduce((s, c) => s + c.tax, 0);
  const pct = (code: TaxRow) => (code.vat_category === "exempt" || code.vat_category === "out_of_scope") ? "" : `<cbc:Percent>${new Decimal(code.rate_basis_points).div(100).toFixed(2)}</cbc:Percent>`;
  const exemption = (code: TaxRow) => code.vat_category === "exempt" ? "<cbc:TaxExemptionReasonCode>DL8.46.1</cbc:TaxExemptionReasonCode>" : "";
  const subtotals = [...categories.values()].map(({ code, taxable, tax: t }) => `
    <cac:TaxSubtotal><cbc:TaxableAmount currencyID="AED">${money(taxable)}</cbc:TaxableAmount><cbc:TaxAmount currencyID="AED">${money(t)}</cbc:TaxAmount>
      <cac:TaxCategory><cbc:ID>${PINT[code.vat_category]}</cbc:ID>${pct(code)}${code.vat_category === "exempt" ? "<cbc:TaxExemptionReason>Exempt financial service</cbc:TaxExemptionReason>" : ""}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:TaxCategory></cac:TaxSubtotal>`).join("");
  const invoiceLines = lines.map((line, index) => {
    const code = rateOf(line);
    const qty = new Decimal(line.quantityMicros).div(10000);
    // Line discount as an allowance (reason 95). Tax-inclusive lines are emitted
    // tax-exclusive: the allowance is converted and the net price is derived
    // with enough decimals that quantity x price - allowance rounds to the net.
    const lineTotal = Number(new Decimal(line.unitPriceMinor).mul(line.quantityMicros).div(10000).toDecimalPlaces(0, Decimal.ROUND_HALF_UP));
    const discount = Math.max(0, lineTotal - (inclusive ? line.grossAmountMinor : line.netAmountMinor));
    const allowance = inclusive
      ? Number(new Decimal(discount).mul(10000).div(10000 + code.rate_basis_points).toDecimalPlaces(0, Decimal.ROUND_HALF_UP))
      : discount;
    const price = inclusive
      ? new Decimal(line.netAmountMinor + allowance).div(100).div(qty).toDecimalPlaces(12, Decimal.ROUND_HALF_UP).toString()
      : money(line.unitPriceMinor);
    const lineVat = vatOf(line);
    const ext = code.vat_category === "exempt"
      ? `<cac:ItemPriceExtension><cbc:Amount currencyID="AED">${money(line.netAmountMinor)}</cbc:Amount></cac:ItemPriceExtension>`
      : `<cac:ItemPriceExtension><cbc:Amount currencyID="AED">${money(line.netAmountMinor + lineVat)}</cbc:Amount><cac:TaxTotal><cbc:TaxAmount currencyID="AED">${money(lineVat)}</cbc:TaxAmount></cac:TaxTotal></cac:ItemPriceExtension>`;
    return `
  <cac:InvoiceLine><cbc:ID>${index + 1}</cbc:ID><cbc:InvoicedQuantity unitCode="C62">${qty.toString()}</cbc:InvoicedQuantity><cbc:LineExtensionAmount currencyID="AED">${money(line.netAmountMinor)}</cbc:LineExtensionAmount>
    ${allowance > 0 ? `<cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:AllowanceChargeReasonCode>95</cbc:AllowanceChargeReasonCode><cbc:AllowanceChargeReason>Discount</cbc:AllowanceChargeReason><cbc:Amount currencyID="AED">${money(allowance)}</cbc:Amount></cac:AllowanceCharge>` : ""}
    <cac:Item><cbc:Description>${esc(line.description)}</cbc:Description><cbc:Name>${esc(line.description)}</cbc:Name><cac:CommodityClassification><cbc:CommodityCode>G</cbc:CommodityCode><cbc:ItemClassificationCode listID="HS" listVersionID="1.0">847130</cbc:ItemClassificationCode></cac:CommodityClassification>
      <cac:ClassifiedTaxCategory><cbc:ID>${PINT[code.vat_category]}</cbc:ID>${pct(code)}${exemption(code)}<cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:ClassifiedTaxCategory></cac:Item>
    <cac:Price><cbc:PriceAmount currencyID="AED">${price}</cbc:PriceAmount><cbc:BaseQuantity unitCode="C62">1</cbc:BaseQuantity><cac:AllowanceCharge><cbc:ChargeIndicator>false</cbc:ChargeIndicator><cbc:Amount currencyID="AED">0</cbc:Amount><cbc:BaseAmount currencyID="AED">${price}</cbc:BaseAmount></cac:AllowanceCharge></cac:Price>
    ${ext}
  </cac:InvoiceLine>`;
  }).join("");
  return `<?xml version="1.0" encoding="UTF-8"?>
<Invoice xmlns="urn:oasis:names:specification:ubl:schema:xsd:Invoice-2" xmlns:cac="urn:oasis:names:specification:ubl:schema:xsd:CommonAggregateComponents-2" xmlns:cbc="urn:oasis:names:specification:ubl:schema:xsd:CommonBasicComponents-2">
  <cbc:CustomizationID>urn:peppol:pint:billing-1@ae-1</cbc:CustomizationID><cbc:ProfileID>urn:peppol:bis:billing</cbc:ProfileID><cbc:ProfileExecutionID>00000000</cbc:ProfileExecutionID>
  <cbc:ID>SPIKE-${id}</cbc:ID><cbc:UUID>00000000-0000-4000-8000-${String(id).padStart(12, "0")}</cbc:UUID><cbc:IssueDate>2026-11-28</cbc:IssueDate><cbc:IssueTime>10:00:00+04:00</cbc:IssueTime><cbc:DueDate>2026-12-28</cbc:DueDate>
  <cbc:InvoiceTypeCode>380</cbc:InvoiceTypeCode><cbc:DocumentCurrencyCode>AED</cbc:DocumentCurrencyCode><cbc:BuyerReference>SPIKE</cbc:BuyerReference>
  <cac:AccountingSupplierParty><cac:Party><cbc:EndpointID schemeID="0235">1987654321</cbc:EndpointID>
    <cac:PostalAddress><cbc:StreetName>Street</cbc:StreetName><cbc:CityName>Dubai</cbc:CityName><cbc:CountrySubentity>DXB</cbc:CountrySubentity><cac:Country><cbc:IdentificationCode>AE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyTaxScheme><cbc:CompanyID>198765432102003</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
    <cac:PartyLegalEntity><cbc:RegistrationName>Spike Seller LLC</cbc:RegistrationName><cbc:CompanyID schemeAgencyID="TL" schemeAgencyName="Dubai DET">112345678900003</cbc:CompanyID></cac:PartyLegalEntity></cac:Party></cac:AccountingSupplierParty>
  <cac:AccountingCustomerParty><cac:Party><cbc:EndpointID schemeID="0235">1345678901</cbc:EndpointID>
    <cac:PostalAddress><cbc:StreetName>Street</cbc:StreetName><cbc:CityName>Abu Dhabi</cbc:CityName><cbc:CountrySubentity>AUH</cbc:CountrySubentity><cac:Country><cbc:IdentificationCode>AE</cbc:IdentificationCode></cac:Country></cac:PostalAddress>
    <cac:PartyTaxScheme><cbc:CompanyID>134567890123003</cbc:CompanyID><cac:TaxScheme><cbc:ID>VAT</cbc:ID></cac:TaxScheme></cac:PartyTaxScheme>
    <cac:PartyLegalEntity><cbc:RegistrationName>Spike Buyer LLC</cbc:RegistrationName></cac:PartyLegalEntity></cac:Party></cac:AccountingCustomerParty>
  <cac:PaymentMeans><cbc:PaymentMeansCode>30</cbc:PaymentMeansCode><cac:PayeeFinancialAccount><cbc:ID>AE070331234567890123456</cbc:ID></cac:PayeeFinancialAccount></cac:PaymentMeans>
  <cac:TaxTotal><cbc:TaxAmount currencyID="AED">${money(tax)}</cbc:TaxAmount>${subtotals}
  </cac:TaxTotal>
  <cac:LegalMonetaryTotal><cbc:LineExtensionAmount currencyID="AED">${money(net)}</cbc:LineExtensionAmount><cbc:TaxExclusiveAmount currencyID="AED">${money(net)}</cbc:TaxExclusiveAmount><cbc:TaxInclusiveAmount currencyID="AED">${money(net + tax)}</cbc:TaxInclusiveAmount><cbc:PayableAmount currencyID="AED">${money(net + tax)}</cbc:PayableAmount></cac:LegalMonetaryTotal>${invoiceLines}
</Invoice>`;
}

type Outcome = { id: number; scenario: Scenario; strategy: "A" | "B"; valid: boolean; rules: string[]; maxCategoryDelta: number; storedVsB: number };
const outcomes: Outcome[] = [];
let sample = "";
const started = performance.now();
for (let id = 1; id <= COUNT; id++) {
  const scenario = randomScenario();
  const lines = calculateLines(sqlite, randomLines(scenario), 2, { accountTypeFilter: "income", taxDirection: "sales", supportItems: false, accountFieldOnLine: "salesAccountId", amountsIncludeTax: scenario.inclusive });
  const totals = totalsForLines(lines);
  if (totals.totalMinor !== totals.subtotalMinor + totals.taxMinor) throw new Error(`Invoice ${id}: total != subtotal + tax`);
  const rate = (line: StoredLine) => taxCodes.find((code) => code.id === line.taxCodeId)!.rate_basis_points;
  const allocated = categoryLevelVat(lines, rate);
  // Largest |sum of line VAT - taxable x rate| over the invoice's categories, in fils.
  const deltas = [...new Set(lines.map((l) => l.taxCodeId))].map((codeId) => {
    const group = lines.filter((l) => l.taxCodeId === codeId);
    const taxable = group.reduce((s, l) => s + l.netAmountMinor, 0);
    return Math.abs(group.reduce((s, l) => s + l.taxAmountMinor, 0) - taxable * rate(group[0]) / 10000);
  });
  const storedVsB = lines.reduce((s, l) => s + l.taxAmountMinor, 0) - [...allocated.values()].reduce((a, b) => a + b, 0);
  for (const strategy of ["A", "B"] as const) {
    const xml = buildXml(id, lines, scenario.inclusive, strategy === "A" ? (l) => l.taxAmountMinor : (l) => allocated.get(l.id)!);
    const result = validatePintAe104(xml);
    const rules = [...new Set(result.issues.filter((i) => i.flag === "fatal").map((i) => i.ruleId))];
    if (!sample && !result.valid) sample = `${strategy} #${id}: ${result.issues.filter((i) => i.flag === "fatal").slice(0, 3).map((i) => `${i.ruleId} ${i.message}`).join(" | ")}`;
    outcomes.push({ id, scenario, strategy, valid: result.valid, rules, maxCategoryDelta: Math.max(...deltas), storedVsB });
  }
}
const seconds = ((performance.now() - started) / 1000).toFixed(1);

const of = (strategy: "A" | "B", filter: (o: Outcome) => boolean = () => true) => outcomes.filter((o) => o.strategy === strategy && filter(o));
const failRate = (list: Outcome[]) => `${list.filter((o) => !o.valid).length}/${list.length}`;
const ruleCounts = (list: Outcome[]) => {
  const counts = new Map<string, number>();
  for (const o of list) for (const r of o.rules) counts.set(r, (counts.get(r) ?? 0) + 1);
  return [...counts.entries()].sort((a, b) => b[1] - a[1]).map(([r, n]) => `${r} (${n})`).join(", ") || "none";
};
const bands: [string, (o: Outcome) => boolean][] = [
  ["1-5 lines", (o) => o.scenario.lines <= 5],
  ["6-25 lines", (o) => o.scenario.lines > 5 && o.scenario.lines <= 25],
  ["26-100 lines", (o) => o.scenario.lines > 25],
  ["tax-inclusive", (o) => o.scenario.inclusive],
  ["with discounts", (o) => o.scenario.discounts],
  ["fractional quantities", (o) => o.scenario.fractionalQty],
];
const changedByB = of("A").filter((o) => o.storedVsB !== 0).length;

const report = `# Calculation conformance spike (E-invoicing plan, Phase 0.5)

Generated by \`scripts/einvoicing/spike-calculation.ts\` (${COUNT} invoices, seed ${process.argv[3] ?? 20261128}) on ${new Date().toISOString().slice(0, 10)}.
Validator: official OpenPeppol PINT AE 1.0.4 Schematron (shared PINT rules + UAE rules) via Saxon-JS. Run time ${seconds}s for ${COUNT * 2} validations.

Each invoice goes through the app's real \`calculateLines\` / \`totalsForLines\`; the XML carries only what the totals need
(parties, payment means, VAT breakdown, lines with discounts as allowances, BTAE-08/10).

| Strategy | Failing invoices | Failing rules |
|---|---|---|
| A. Sum of rounded line VAT (current app) | ${failRate(of("A"))} | ${ruleCounts(of("A"))} |
| B. Category VAT = round(taxable x rate), remainder allocated to lines | ${failRate(of("B"))} | ${ruleCounts(of("B"))} |

Strategy A failures by scenario:

| Scenario | A failing | B failing |
|---|---|---|
${bands.map(([label, f]) => `| ${label} | ${failRate(of("A", f))} | ${failRate(of("B", f))} |`).join("\n")}

- Largest difference between summed line VAT and taxable x rate in one category: ${Math.max(...of("A").map((o) => o.maxCategoryDelta)).toFixed(2)} fils (the S-category tolerance is 2 fils).
- Invoices whose total VAT would change under B: ${changedByB}/${COUNT}.
- Exchange rates are stored as text with 6 decimals (e.g. 3.672500), within the 6-decimal limit; FX documents are out of scope for Phase 1 (D5).
- First failure seen: ${sample || "none"}

## Reading

${of("A").some((o) => !o.valid)
    ? "Per-line rounding fails the category-tax rule on invoices with many standard-rated lines. Strategy B passes by construction because the category VAT is computed once and the per-line VAT is an allocation of it."
    : "Per-line rounding passed every generated invoice."}

The decision (D3) is recorded in docs/EINVOICING_PLAN.md section 8.
`;
if (process.argv[4]) writeFileSync(process.argv[4], report);
console.log(report);
