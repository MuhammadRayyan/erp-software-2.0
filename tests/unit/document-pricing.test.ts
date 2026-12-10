import assert from "node:assert/strict";
import test from "node:test";

const { priceDocumentLines, allocateDocumentDiscount, normalizeDocumentDiscount, NO_DOCUMENT_DISCOUNT } = await import("../../src/modules/accounting/calculations/document-pricing");
const { calculateTax, splitTaxInclusive } = await import("../../src/modules/accounting/calculations/money");

type Line = { baseMinor: number; rateBasisPoints: number; selfAssessed: boolean; groupKey: string };
const vat = (baseMinor: number, rate = 500, selfAssessed = false): Line => ({ baseMinor, rateBasisPoints: rate, selfAssessed, groupKey: `std|${rate}|${selfAssessed ? "self" : "charged"}` });
const price = (lines: Line[], discount: { type: "none" | "percentage" | "fixed"; value: string }, amountsIncludeTax = false, minorUnit = 2, calculationVersion = 2) =>
  priceDocumentLines(lines, { amountsIncludeTax, calculationVersion, discount, minorUnit });
const pct = (value: string) => ({ type: "percentage" as const, value });
const fixed = (value: string) => ({ type: "fixed" as const, value });
const figures = (doc: ReturnType<typeof price>) => [doc.subtotalMinor, doc.taxMinor, doc.totalMinor];

test("tax-exclusive: the discount comes off the net and VAT is charged on what is left", () => {
  const doc = price([vat(10_000)], pct("10"));
  assert.deepEqual(figures(doc), [9_000, 450, 9_450]);
  assert.equal(doc.documentDiscountMinor, 1_000);
  assert.equal(doc.documentDiscountNetMinor, 1_000);
  assert.equal(doc.documentDiscountTaxMinor, 50, "VAT drops only because the taxable amount dropped");
  assert.equal(doc.documentDiscountGrossMinor, 1_050);
});

test("line discount and document discount compound: 100 − 10% line = 90, − 10% document = 81", () => {
  // The line base (90.00) already carries the line discount.
  const doc = price([vat(9_000)], pct("10"));
  assert.deepEqual(figures(doc), [8_100, 405, 8_505]);
});

test("a fixed discount over mixed VAT rates is split pro rata, so each rate's taxable amount drops in proportion", () => {
  const doc = price([vat(10_000, 500), vat(5_000, 0)], fixed("15"));
  assert.deepEqual(doc.lines.map((l) => l.documentDiscountShareMinor), [1_000, 500]);
  assert.deepEqual(doc.lines.map((l) => l.netAmountMinor), [9_000, 4_500]);
  assert.deepEqual(figures(doc), [13_500, 450, 13_950]);
});

test("tax-inclusive: a percentage comes off the gross; VAT is split out of the reduced gross", () => {
  const doc = price([vat(10_500)], pct("10"), true);
  assert.deepEqual(figures(doc), [9_000, 450, 9_450]);
  assert.equal(doc.documentDiscountNetMinor, 1_000);
});

test("tax-inclusive: a fixed amount is gross, so the total drops by exactly that amount", () => {
  const doc = price([vat(10_500), vat(2_100)], fixed("10.50"), true);
  assert.equal(doc.totalMinor, 12_600 - 1_050);
  assert.equal(doc.documentDiscountGrossMinor, 1_050);
  assert.equal(doc.subtotalMinor + doc.taxMinor, doc.totalMinor);
});

test("rounding: leftover fils go by largest remainder and the shares always add up exactly", () => {
  const doc = price([vat(100), vat(100), vat(100)], fixed("1.00"));
  assert.deepEqual(doc.lines.map((l) => l.documentDiscountShareMinor), [34, 33, 33]);
  const odd = price([vat(333), vat(333), vat(334)], pct("33.33"));
  assert.equal(odd.documentDiscountMinor, 333); // 33.33% of 10.00 = 3.333 → 3.33
  assert.equal(odd.lines.reduce((s, l) => s + l.documentDiscountShareMinor, 0), 333);
});

test("100% discount, a fixed amount above the total, and an empty document", () => {
  assert.deepEqual(figures(price([vat(10_000), vat(5_000, 0)], pct("100"))), [0, 0, 0]);
  assert.deepEqual(figures(price([vat(10_000)], fixed("100"))), [0, 0, 0], "exactly the document amount");
  // Above it: refused (a field error on the discount), never capped to a zero total.
  assert.throws(() => price([vat(10_000)], fixed("250")), (error: Error & { field?: string }) => error.field === "documentDiscountValue" && /\(100\.00\)/.test(error.message));
  assert.deepEqual(figures(price([], pct("10"))), [0, 0, 0]);
  assert.throws(() => price([vat(0)], fixed("5")), /can't be more than the lines it comes off \(0\.00\)/);
});

test("a zero-amount line takes no share", () => {
  const doc = price([vat(0), vat(1_000)], fixed("1"));
  assert.deepEqual(doc.lines.map((l) => l.documentDiscountShareMinor), [0, 100]);
});

test("self-assessed (reverse charge) lines: the price is the net, VAT is self-assessed, the supplier is owed the net", () => {
  const doc = price([vat(10_000, 500, true)], pct("10"), true);
  assert.deepEqual(doc.lines.map((l) => [l.netAmountMinor, l.taxAmountMinor, l.grossAmountMinor]), [[9_000, 450, 9_000]]);
  assert.equal(doc.totalMinor, 9_000);
});

test("three-decimal currencies", () => {
  const doc = price([vat(10_000), vat(5_000)], fixed("1.234"), false, 3);
  assert.equal(doc.documentDiscountMinor, 1_234);
  assert.deepEqual(doc.lines.map((l) => l.documentDiscountShareMinor), [823, 411]);
  assert.throws(() => price([vat(10_000)], fixed("1.2345"), false, 3), /decimal places/);
});

test("bad input is rejected, as for line discounts", () => {
  assert.throws(() => price([vat(10_000)], pct("100.01")), /Invalid discount percentage/);
  assert.throws(() => price([vat(10_000)], pct("-5")), /Invalid discount percentage/);
  assert.throws(() => price([vat(10_000)], fixed("abc")), /Discount amount/);
  assert.throws(() => allocateDocumentDiscount([100], 101), /more than the document amount/);
  assert.deepEqual(normalizeDocumentDiscount("percentage", " "), NO_DOCUMENT_DISCOUNT);
  assert.deepEqual(normalizeDocumentDiscount("bogus", "5"), NO_DOCUMENT_DISCOUNT);
  assert.deepEqual(normalizeDocumentDiscount("fixed", " 5 "), { type: "fixed", value: "5" });
});

test("no discount gives exactly the figures documents had before", () => {
  const lines = [vat(12_345), vat(6_789, 0), vat(1, 500)];
  for (const inclusive of [false, true]) {
    const doc = price(lines, NO_DOCUMENT_DISCOUNT, inclusive);
    assert.ok(doc.lines.every((l) => l.documentDiscountShareMinor === 0 && l.documentDiscountNetMinor === 0 && l.documentDiscountTaxMinor === 0));
  }
});

// Deterministic pseudo-random generator so failures reproduce.
function rng(seed: number) {
  return () => {
    seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648;
    return seed / 2_147_483_648;
  };
}

test("randomised: shares, totals, VAT per category and before/after figures always reconcile", () => {
  const rand = rng(20261204);
  const rates = [0, 500, 500, 500, 1_000];
  for (let run = 0; run < 3_000; run++) {
    const inclusive = rand() < 0.5;
    const version = rand() < 0.8 ? 2 : 1;
    const lines = Array.from({ length: 1 + Math.floor(rand() * 8) }, () => {
      const rate = rates[Math.floor(rand() * rates.length)];
      const selfAssessed = rate > 0 && rand() < 0.1;
      return vat(Math.floor(rand() * (rand() < 0.2 ? 200 : 5_000_000)), rate, selfAssessed);
    });
    const baseTotal = lines.reduce((s, l) => s + l.baseMinor, 0);
    const roll = rand();
    const discount = roll < 0.15 ? NO_DOCUMENT_DISCOUNT
      : roll < 0.6 ? pct((Math.floor(rand() * 10_001) / 100).toFixed(2))
      : fixed(((Math.floor(rand() * (baseTotal + 500))) / 100).toFixed(2));
    // A fixed amount above the lines is refused, never capped.
    if (discount.type === "fixed" && Math.round(Number(discount.value) * 100) > baseTotal) {
      assert.throws(() => price(lines, discount, inclusive, 2, version), /can't be more than the lines it comes off/);
      continue;
    }
    const doc = price(lines, discount, inclusive, 2, version);
    const before = price(lines, NO_DOCUMENT_DISCOUNT, inclusive, 2, version);
    const ctx = JSON.stringify({ run, inclusive, version, lines, discount });

    // The discount is fully and exactly allocated, never more than a line's own amount.
    const shares = doc.lines.map((l) => l.documentDiscountShareMinor);
    assert.equal(shares.reduce((a, b) => a + b, 0), doc.documentDiscountMinor, ctx);
    assert.ok(doc.documentDiscountMinor <= baseTotal, ctx);
    shares.forEach((share, i) => assert.ok(share >= 0 && share <= lines[i].baseMinor, ctx));

    // The amount the customer is charged drops by exactly the discount, in the document's own terms.
    if (inclusive) assert.equal(before.totalMinor - doc.totalMinor, doc.documentDiscountMinor, ctx);
    else assert.equal(before.subtotalMinor - doc.subtotalMinor, doc.documentDiscountMinor, ctx);

    // Before − after: per category (version 2 shares each category's VAT drop over its
    // lines by their discount shares, so no line's share is negative) and, in version 1,
    // line by line.
    const drops = new Map<string, { net: number; tax: number; gross: number }>();
    doc.lines.forEach((l, i) => {
      const key = version === 2 ? lines[i].groupKey : String(i);
      const d = drops.get(key) ?? { net: 0, tax: 0, gross: 0 };
      d.net += before.lines[i].netAmountMinor - l.netAmountMinor - l.documentDiscountNetMinor;
      d.tax += before.lines[i].taxAmountMinor - l.taxAmountMinor - l.documentDiscountTaxMinor;
      d.gross += before.lines[i].grossAmountMinor - l.grossAmountMinor - l.documentDiscountGrossMinor;
      drops.set(key, d);
      assert.ok(l.netAmountMinor >= 0 && l.taxAmountMinor >= 0 && l.grossAmountMinor >= 0, ctx);
      assert.ok(l.documentDiscountNetMinor >= 0 && l.documentDiscountTaxMinor >= 0 && l.documentDiscountGrossMinor >= 0, ctx);
    });
    for (const d of drops.values()) assert.deepEqual(d, { net: 0, tax: 0, gross: 0 }, ctx);
    assert.equal(doc.subtotalMinor + doc.documentDiscountNetMinor, before.subtotalMinor, ctx);
    assert.equal(doc.totalMinor, doc.lines.reduce((s, l) => s + l.grossAmountMinor, 0), ctx);
    assert.ok(doc.taxMinor <= before.taxMinor && doc.totalMinor <= before.totalMinor, ctx);

    // Version 2: one VAT figure per category and rate, on the reduced amounts.
    if (version === 2) {
      const groups = new Map<string, { net: number; gross: number; tax: number; rate: number; self: boolean }>();
      doc.lines.forEach((l, i) => {
        const g = groups.get(lines[i].groupKey) ?? { net: 0, gross: 0, tax: 0, rate: lines[i].rateBasisPoints, self: lines[i].selfAssessed };
        g.net += l.netAmountMinor; g.gross += l.grossAmountMinor; g.tax += l.taxAmountMinor;
        groups.set(lines[i].groupKey, g);
      });
      for (const g of groups.values()) {
        const expected = inclusive && !g.self ? splitTaxInclusive(g.gross, g.rate).taxMinor : calculateTax(g.net, g.rate);
        assert.equal(g.tax, expected, ctx);
      }
    }
  }
});
