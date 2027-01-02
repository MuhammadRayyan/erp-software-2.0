import assert from "node:assert/strict";
import test from "node:test";

const { commonTaxCodeId, lineTaxCodeIds, newLineTaxCodeId, computeDocumentTotals } = await import("../../src/components/documents/document-calculations");
const { columnsTheLinesNeed } = await import("../../src/components/documents/document-line-table");

const taxCodes = [
  { id: "vat5", name: "UAE VAT 5%", rateBasisPoints: 500, vatCategory: "standard" },
  { id: "novat", name: "No VAT", rateBasisPoints: 0, vatCategory: null },
  { id: "zero", name: "Zero rated", rateBasisPoints: 0, vatCategory: "zero_rated" },
  { id: "exempt", name: "Exempt", rateBasisPoints: 0, vatCategory: "exempt" },
  { id: "oos", name: "Out of scope", rateBasisPoints: 0, vatCategory: "out_of_scope" },
];
const line = (taxCodeId: string | null | undefined, unitPrice = "100.00", quantity = "1", extra: Record<string, unknown> = {}) => ({
  unitPrice,
  quantity,
  discountType: "none",
  discountValue: "0",
  taxCodeId,
  ...extra,
});
const totals = (lines: unknown[], options: { inclusive?: boolean; discount?: { type: "none" | "percentage" | "fixed"; value: string } } = {}) => {
  const result = computeDocumentTotals(lines as any[], taxCodes, 2, options.inclusive ?? false, 2, options.discount ?? { type: "none", value: "0" });
  return { ...result, figures: [result.subtotalMinor, result.taxMinor, result.totalMinor] };
};

// --- commonTaxCodeId / lineTaxCodeIds / newLineTaxCodeId ---

test("commonTaxCodeId: every line on the same code gives that code", () => {
  assert.equal(commonTaxCodeId([line("novat"), line("novat"), line("novat")]), "novat");
  assert.equal(commonTaxCodeId([line("vat5")]), "vat5");
});

test("commonTaxCodeId: lines on different codes give null (shown as Mixed)", () => {
  assert.equal(commonTaxCodeId([line("novat"), line("vat5")]), null);
  assert.deepEqual(lineTaxCodeIds([line("novat"), line("vat5"), line("novat")]), ["novat", "vat5"]);
});

test("commonTaxCodeId: no lines gives null; null/undefined input is accepted", () => {
  assert.equal(commonTaxCodeId([]), null);
  assert.equal(commonTaxCodeId(null), null);
  assert.equal(commonTaxCodeId(undefined), null);
  assert.deepEqual(lineTaxCodeIds([]), []);
});

test("commonTaxCodeId: a line without a code is not ignored — it cannot be saved, so the lines count as mixed", () => {
  assert.equal(commonTaxCodeId([line("vat5"), line("")]), null);
  assert.equal(commonTaxCodeId([line("vat5"), line(null)]), null);
  assert.equal(commonTaxCodeId([line("vat5"), line(undefined)]), null);
  assert.deepEqual(lineTaxCodeIds([line("vat5"), line(null), line("")]), ["vat5", ""], "null, undefined and \"\" are one blank value");
  assert.equal(commonTaxCodeId([line(""), line(null)]), null, "all blank: no shared code");
  assert.equal(commonTaxCodeId([null, undefined]), null, "holes in the array are tolerated");
});

test("newLineTaxCodeId: the shared code when lines agree (what Default tax shows)", () => {
  assert.equal(newLineTaxCodeId([line("novat"), line("novat")], "vat5"), "novat", "the restored-draft case: never the stale default");
});

test("newLineTaxCodeId: mixed lines give the last line's code", () => {
  assert.equal(newLineTaxCodeId([line("novat"), line("vat5")], "novat"), "vat5");
  assert.equal(newLineTaxCodeId([line("vat5"), line("novat")], "vat5"), "novat");
});

test("newLineTaxCodeId: skips trailing lines with no code, and falls back when no line has one", () => {
  assert.equal(newLineTaxCodeId([line("novat"), line("")], "vat5"), "novat");
  assert.equal(newLineTaxCodeId([line(""), line(null)], "vat5"), "vat5");
  assert.equal(newLineTaxCodeId([], "vat5"), "vat5");
  assert.equal(newLineTaxCodeId(undefined, ""), "", "no tax codes at all");
});

// --- columnsTheLinesNeed: the Tax code column shows when codes differ ---

test("columnsTheLinesNeed: tax code column only when the lines' codes differ", () => {
  assert.equal(columnsTheLinesNeed([line("vat5"), line("vat5")]).lineTaxCodes, false);
  assert.equal(columnsTheLinesNeed([line("novat"), line("vat5")]).lineTaxCodes, true);
  assert.equal(columnsTheLinesNeed([line("vat5"), line("")]).lineTaxCodes, true, "a blank code must be visible to be fixed");
  assert.equal(columnsTheLinesNeed([]).lineTaxCodes, false);
  assert.deepEqual(columnsTheLinesNeed(undefined), { accounts: false, discounts: false, projects: false, lineTaxCodes: false });
});

test("columnsTheLinesNeed: discount and project columns follow the lines", () => {
  const needs = columnsTheLinesNeed([line("vat5"), line("vat5", "10.00", "1", { discountType: "percentage", discountValue: "5", projectId: "p1" })]);
  assert.deepEqual(needs, { accounts: false, discounts: true, projects: true, lineTaxCodes: false });
  assert.equal(columnsTheLinesNeed([line("vat5", "1", "1", { discountType: "none", projectId: "" })]).discounts, false);
});

// --- computeDocumentTotals: VAT only on the lines whose code charges it ---

test("[No VAT, 5%] without a discount: VAT only on the 5% line", () => {
  const doc = totals([line("novat", "100.00"), line("vat5", "200.00")]);
  assert.deepEqual(doc.figures, [30_000, 1_000, 31_000]);
  assert.deepEqual(doc.previews.map((p) => p.taxMinor), [0, 1_000]);
});

test("[No VAT, 5%] all on No VAT: no VAT at all", () => {
  const doc = totals([line("novat", "100.00"), line("novat", "200.00")]);
  assert.deepEqual(doc.figures, [30_000, 0, 30_000]);
});

test("[No VAT, 5%] with 10% off the total: the discount spreads, VAT only on the 5% group", () => {
  const doc = totals([line("novat", "100.00"), line("vat5", "200.00")], { discount: { type: "percentage", value: "10" } });
  // 100 → 90 (no VAT), 200 → 180 (VAT 9.00).
  assert.deepEqual(doc.figures, [27_000, 900, 27_900]);
  assert.equal(doc.documentDiscountNetMinor, 3_000);
  assert.equal(doc.subtotalBeforeDiscountMinor, 30_000);
  assert.deepEqual(doc.previews.map((p) => p.taxMinor), [0, 1_000], "line previews are before the document discount");
});

test("[No VAT, 5%] with a fixed 30.00 off the total: pro rata 10.00 / 20.00", () => {
  const doc = totals([line("novat", "100.00"), line("vat5", "200.00")], { discount: { type: "fixed", value: "30" } });
  assert.deepEqual(doc.figures, [27_000, 900, 27_900]);
});

test("[No VAT, 5%] with a fixed 10.00 that does not split evenly: shares add up, VAT on the 5% share only", () => {
  const doc = totals([line("novat", "100.00"), line("vat5", "200.00")], { discount: { type: "fixed", value: "10" } });
  assert.equal(doc.documentDiscountNetMinor, 1_000, "the whole 10.00 comes off, no cent lost to rounding");
  assert.equal(doc.subtotalMinor, 29_000);
  // The 5% line keeps 200.00 less its share (6.67 or 6.66): VAT 9.67 either way.
  assert.equal(doc.taxMinor, 967);
  assert.equal(doc.totalMinor, doc.subtotalMinor + doc.taxMinor);
});

test("a fixed discount equal to the whole amount leaves nothing, VAT 0", () => {
  const doc = totals([line("novat", "100.00"), line("vat5", "200.00")], { discount: { type: "fixed", value: "300" } });
  assert.deepEqual(doc.figures, [0, 0, 0]);
});

test("standard, zero-rated, exempt and out-of-scope lines: VAT on the standard line only", () => {
  const doc = totals([line("vat5"), line("zero"), line("exempt"), line("oos")]);
  assert.deepEqual(doc.figures, [40_000, 500, 40_500]);
  assert.deepEqual(doc.previews.map((p) => p.taxMinor), [500, 0, 0, 0]);
});

test("the four categories with 25% off the total: only the standard line's VAT drops", () => {
  const doc = totals([line("vat5"), line("zero"), line("exempt"), line("oos")], { discount: { type: "percentage", value: "25" } });
  assert.deepEqual(doc.figures, [30_000, 375, 30_375]);
});

test("tax-inclusive [No VAT 105.00, 5% 105.00]: VAT is split out of the 5% line only", () => {
  const doc = totals([line("novat", "105.00"), line("vat5", "105.00")], { inclusive: true });
  assert.deepEqual(doc.figures, [20_500, 500, 21_000]);
  assert.deepEqual(doc.previews.map((p) => [p.netMinor, p.taxMinor, p.grossMinor]), [[10_500, 0, 10_500], [10_000, 500, 10_500]]);
});

test("tax-inclusive [No VAT, 5%] with 10% off the total: the gross drops 10%, VAT from the 5% gross only", () => {
  const doc = totals([line("novat", "105.00"), line("vat5", "105.00")], { inclusive: true, discount: { type: "percentage", value: "10" } });
  // Grosses 94.50 + 94.50 = 189.00; the 5% line: 90.00 + 4.50.
  assert.deepEqual(doc.figures, [18_450, 450, 18_900]);
});

test("partial quantities and a line discount on mixed codes round per line", () => {
  // 2.5 × 3.33 = 8.325 → 8.33 (No VAT); 0.5 × 10.01 = 5.005 → 5.01, less 10% → 4.51, VAT 0.23 (5%).
  const doc = totals([line("novat", "3.33", "2.5"), line("vat5", "10.01", "0.5", { discountType: "percentage", discountValue: "10" })]);
  assert.equal(doc.previews[0].taxMinor, 0);
  assert.equal(doc.taxMinor, doc.previews[1].taxMinor);
  assert.equal(doc.totalMinor, doc.subtotalMinor + doc.taxMinor);
  assert.deepEqual(doc.figures, [doc.previews[0].netMinor + doc.previews[1].netMinor, 23, doc.previews[0].netMinor + doc.previews[1].netMinor + 23]);
});

test("zero quantity and a line with no code add nothing and charge no VAT", () => {
  const doc = totals([line("vat5", "100.00", "0"), line("", "50.00"), line("vat5", "20.00")]);
  assert.deepEqual(doc.previews.map((p) => p.taxMinor), [0, 0, 100]);
  assert.deepEqual(doc.figures, [7_000, 100, 7_100]);
});

test("columnsTheLinesNeed: the sales account shows only when a line posts elsewhere than the default", () => {
  const on = (salesAccountId: string, more: object = {}) => ({ ...line("vat5"), salesAccountId, ...more });
  assert.equal(columnsTheLinesNeed([on("sales"), on("sales")], "sales").accounts, false);
  assert.equal(columnsTheLinesNeed([on("sales"), on("rent")], "sales").accounts, true);
  assert.equal(columnsTheLinesNeed([on("")], "sales").accounts, true, "a blank account must be visible to be fixed");
  assert.equal(columnsTheLinesNeed([on("goods", { itemId: "i1" })], "sales").accounts, false, "an item posts to its own account");
  assert.equal(columnsTheLinesNeed([on("sales")], "").accounts, true, "no default to fall back on");
  assert.equal(columnsTheLinesNeed([on("rent")]).accounts, false, "purchases, quotes and orders don't ask");
  assert.equal(columnsTheLinesNeed(undefined, "sales").accounts, false);
});
