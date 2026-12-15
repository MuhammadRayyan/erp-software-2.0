import assert from "node:assert/strict";
import test from "node:test";
import {
  computeOrderInvoicing,
  lineMatchKey,
  orderLinesLeft,
  lineBaseMinor,
  parsePositiveNumber,
  planOrderInvoice,
  OrderInvoicingError,
  type InvoiceForOrder,
  type OrderLineForInvoicing,
} from "../../src/modules/documents/engine/order-invoicing-math";

const Q = 10_000; // one unit of quantity (4 decimals)
const AED = { minorUnit: 2, amountsIncludeTax: false, documentDiscount: { type: "none" as const, value: "0" } };
const line = (id: string, quantity: number, priceMinor: number, extra: Partial<OrderLineForInvoicing> = {}): OrderLineForInvoicing => ({
  id, quantityMicros: Math.round(quantity * Q), unitPriceMinor: priceMinor, discountType: "none", discountValue: "0", rateBasisPoints: 500, vatGroupKey: "standard|500|charged", ...extra,
});
const posted = (id: string, subtotalMinor: number): InvoiceForOrder => ({ id, subtotalMinor, taxMinor: Math.round(subtotalMinor * 0.05), posted: true });
const draft = (id: string, subtotalMinor: number): InvoiceForOrder => ({ id, subtotalMinor, taxMinor: Math.round(subtotalMinor * 0.05), posted: false });

// AED 50,000 excl. VAT (52,500 with VAT) in one line: the 50 / 40 / 10 case.
const oneLine = [line("L1", 1, 5_000_000)];
const order = { subtotalMinor: 5_000_000, taxMinor: 250_000, totalMinor: 5_250_000 };

test("no invoices: not invoiced, everything remaining", () => {
  const result = computeOrderInvoicing(order, []);
  assert.deepEqual([result.status, result.remainingMinor, result.invoicedMinor, result.inDraftMinor], ["not_invoiced", 5_000_000, 0, 0]);
});

test("only posted invoices count as invoiced; drafts are held back from what remains", () => {
  let result = computeOrderInvoicing(order, [draft("D1", 2_500_000)]);
  assert.deepEqual([result.status, result.invoicedMinor, result.inDraftMinor, result.remainingMinor], ["not_invoiced", 0, 2_500_000, 2_500_000]);
  result = computeOrderInvoicing(order, [posted("I1", 2_500_000), draft("D2", 2_500_000)]);
  assert.deepEqual([result.status, result.remainingMinor], ["partly_invoiced", 0], "a draft for the rest leaves nothing to invoice but does not complete");
  result = computeOrderInvoicing(order, [posted("I1", 2_500_000), posted("I2", 2_500_000)]);
  assert.equal(result.status, "invoiced");
});

test("the overview splits every figure into net, VAT and total (SO-0004: three invoices with VAT cover 10,500)", () => {
  const so4 = { subtotalMinor: 1_000_000, taxMinor: 50_000 };
  const result = computeOrderInvoicing(so4, [posted("I1", 400_000), posted("I2", 500_000), posted("I3", 100_000)]);
  assert.equal(result.status, "invoiced");
  assert.deepEqual(result.amounts.ordered, { net: 1_000_000, vat: 50_000, total: 1_050_000 });
  assert.deepEqual(result.amounts.invoiced, { net: 1_000_000, vat: 50_000, total: 1_050_000 }, "the VAT was charged on each part");
  assert.deepEqual(result.amounts.remaining, { net: 0, vat: 0, total: 0 });
  const partway = computeOrderInvoicing(so4, [posted("I1", 400_000), draft("D1", 100_000)]);
  assert.deepEqual(partway.amounts.inDraft, { net: 100_000, vat: 5_000, total: 105_000 });
  assert.deepEqual(partway.amounts.remaining, { net: 500_000, vat: 25_000, total: 525_000 });
});

test("anything above the order (extra work) is shown, never negative remaining", () => {
  const result = computeOrderInvoicing(order, [posted("I1", 5_500_000)]);
  assert.deepEqual([result.status, result.remainingMinor, result.aboveOrderMinor], ["invoiced", 0, 500_000]);
});

test("50% of a lump sum: one unit at half the price, not half a unit", () => {
  const plan = planOrderInvoice(oneLine, order, computeOrderInvoicing(order, []), { mode: "percentage", percentage: 50 }, AED);
  assert.deepEqual(plan.lines, [{ orderLineId: "L1", quantityMicros: Q, unitPriceMinor: 2_500_000, discountValue: "0" }]);
  assert.deepEqual([plan.subtotalMinor, plan.totalMinor], [2_500_000, 2_625_000]);
});

test("whole units stay whole: 40% of 10 units is 4 units; 50% of 3 units is 3 at half the price; fractional quantities scale", () => {
  const ten = [line("L1", 10, 100_000)];
  const tenOrder = { subtotalMinor: 1_000_000, taxMinor: 50_000, totalMinor: 1_050_000 };
  let plan = planOrderInvoice(ten, tenOrder, computeOrderInvoicing(tenOrder, []), { mode: "percentage", percentage: 40 }, AED);
  assert.deepEqual([plan.lines[0].quantityMicros, plan.lines[0].unitPriceMinor], [4 * Q, 100_000]);
  const three = [line("L1", 3, 100_000)];
  const threeOrder = { subtotalMinor: 300_000, taxMinor: 15_000, totalMinor: 315_000 };
  plan = planOrderInvoice(three, threeOrder, computeOrderInvoicing(threeOrder, []), { mode: "percentage", percentage: 50 }, AED);
  assert.deepEqual([plan.lines[0].quantityMicros, plan.lines[0].unitPriceMinor, plan.subtotalMinor], [3 * Q, 50_000, 150_000]);
  const kilos = [line("L1", 2.5, 100_000)];
  const kiloOrder = { subtotalMinor: 250_000, taxMinor: 12_500, totalMinor: 262_500 };
  plan = planOrderInvoice(kilos, kiloOrder, computeOrderInvoicing(kiloOrder, []), { mode: "percentage", percentage: 50 }, AED);
  assert.deepEqual([plan.lines[0].quantityMicros, plan.lines[0].unitPriceMinor], [1.25 * Q, 100_000]);
});

test("remaining is the order less posted and draft invoices", () => {
  const invoicing = computeOrderInvoicing(order, [posted("I1", 2_500_000), draft("D1", 2_000_000)]);
  const plan = planOrderInvoice(oneLine, order, invoicing, { mode: "remaining" }, AED);
  assert.equal(plan.subtotalMinor, 500_000);
  const full = computeOrderInvoicing(order, [posted("I1", 5_000_000)]);
  assert.throws(() => planOrderInvoice(oneLine, order, full, { mode: "remaining" }, AED), /Nothing is left/);
});

test("an amount comes out exact, excluding or including VAT", () => {
  const empty = computeOrderInvoicing(order, []);
  const net = planOrderInvoice(oneLine, order, empty, { mode: "amount", amountMinor: 1_234_567 }, AED);
  assert.equal(net.subtotalMinor, 1_234_567, "AED 12,345.67 excl. VAT");
  const gross = planOrderInvoice(oneLine, order, empty, { mode: "amount", amountMinor: 2_100_000, amountIncludesVat: true }, AED);
  assert.deepEqual([gross.subtotalMinor, gross.totalMinor], [2_000_000, 2_100_000], "21,000 with VAT = 20,000 + 1,000");
  const odd = planOrderInvoice(oneLine, order, empty, { mode: "amount", amountMinor: 1_000_001, amountIncludesVat: true }, AED);
  assert.equal(odd.totalMinor, 1_000_001, "an odd total with VAT is still met");
});

test("prices including VAT: an amount excl. VAT or with VAT is exact", () => {
  const lines = [line("G", 1, 5_250_000)];
  const options = { ...AED, amountsIncludeTax: true };
  const empty = computeOrderInvoicing(order, []);
  assert.equal(planOrderInvoice(lines, order, empty, { mode: "amount", amountMinor: 1_000_000 }, options).subtotalMinor, 1_000_000);
  assert.equal(planOrderInvoice(lines, order, empty, { mode: "amount", amountMinor: 1_050_000, amountIncludesVat: true }, options).totalMinor, 1_050_000);
});

test("mixed VAT rates and discounts: amounts still exact", () => {
  const lines = [
    line("A", 10, 300_000, { discountType: "fixed", discountValue: "1000" }),
    line("B", 3, 33_333, { discountType: "percentage", discountValue: "7.5" }),
    line("Z", 1, 2_100_000, { rateBasisPoints: 0, vatGroupKey: "zero_rated|0|charged" }),
  ];
  const bases = lines.map((l) => lineBaseMinor(l.quantityMicros, l.unitPriceMinor, l.discountType, l.discountValue, 2));
  const subtotal = bases.reduce((a, b) => a + b, 0) - 50_000;
  const options = { ...AED, documentDiscount: { type: "fixed" as const, value: "500" } };
  const mixed = { subtotalMinor: subtotal, totalMinor: subtotal + 150_000 };
  const empty = computeOrderInvoicing(mixed, []);
  for (const amountMinor of [1_000_000, 1_234_567, 99]) {
    assert.equal(planOrderInvoice(lines, mixed, empty, { mode: "amount", amountMinor }, options).subtotalMinor, amountMinor, String(amountMinor));
  }
  const forty = planOrderInvoice(lines, mixed, empty, { mode: "percentage", percentage: 40 }, options);
  assert.equal(forty.subtotalMinor, Math.round(subtotal * 0.4));
  assert.equal(forty.lines[0].discountValue, "400.00", "a fixed line discount scales");
  assert.equal(forty.lines[1].discountValue, "7.5", "a percentage stays");
  assert.equal(forty.documentDiscount.value, "200.00", "the fixed discount on the total scales");
});

test("bad choices are refused with a message the person can act on", () => {
  const empty = computeOrderInvoicing(order, []);
  for (const percentage of [0, -5, 101, Number.NaN]) {
    assert.throws(() => planOrderInvoice(oneLine, order, empty, { mode: "percentage", percentage }, AED), OrderInvoicingError);
  }
  assert.throws(() => planOrderInvoice(oneLine, order, empty, { mode: "amount", amountMinor: 0 }, AED), /above zero/);
  const free = [line("Z", 1, 0)];
  const zero = { subtotalMinor: 0, totalMinor: 0 };
  assert.throws(() => planOrderInvoice(free, zero, computeOrderInvoicing(zero, []), { mode: "amount", amountMinor: 100 }, AED), /no amount/);
});

test("an order with no amount is invoiced by any posted invoice", () => {
  assert.equal(computeOrderInvoicing({ subtotalMinor: 0 }, [posted("I", 0)]).status, "invoiced");
  assert.equal(computeOrderInvoicing({ subtotalMinor: 0 }, [draft("D", 0)]).status, "not_invoiced");
});

test("parsePositiveNumber reads plain numbers only", () => {
  assert.equal(parsePositiveNumber("1,250.50"), 1250.5);
  for (const bad of ["", "abc", "-5", "0", "40%", "1e3", " "]) assert.equal(parsePositiveNumber(bad), null, bad);
});

test("lines left: invoices matched to order lines by item, else description", () => {
  const key = (description: string) => lineMatchKey(null, description);
  const orderLines = [{ key: key("Phase 1"), baseMinor: 6_000_000 }, { key: key("Variation"), baseMinor: 500_000 }];
  assert.deepEqual(orderLinesLeft(orderLines, [{ key: key("phase  1 "), baseMinor: 3_000_000 }, { key: key("Phase 1"), baseMinor: 3_000_000 }]), [0, 500_000], "case and spacing ignored");
  assert.deepEqual(orderLinesLeft(orderLines, []), [6_000_000, 500_000]);
  assert.equal(orderLinesLeft(orderLines, [{ key: key("Advance payment"), baseMinor: 3_000_000 }]), null, "a renamed line cannot be matched");
  assert.equal(orderLinesLeft(orderLines, [{ key: key("Phase 1"), baseMinor: 6_100_000 }]), null, "more of a line than ordered");
  const twice = [{ key: key("Labour"), baseMinor: 100_000 }, { key: key("Labour"), baseMinor: 100_000 }];
  assert.deepEqual(orderLinesLeft(twice, [{ key: key("Labour"), baseMinor: 150_000 }]), [0, 50_000], "lines with one key are filled in order");
  assert.notEqual(lineMatchKey("item-1", "Phase 1"), lineMatchKey(null, "Phase 1"));
});

test("the rest after a variation is the new line; a part of it too, until it is more than is left", () => {
  const lines = [line("L1", 1, 6_000_000), line("L2", 1, 500_000)];
  const varied = { subtotalMinor: 6_500_000, taxMinor: 325_000, totalMinor: 6_825_000 };
  const invoicing = computeOrderInvoicing(varied, [posted("I1", 6_000_000)]);
  const options = { ...AED, leftPerLine: [0, 500_000] };
  let plan = planOrderInvoice(lines, varied, invoicing, { mode: "remaining" }, options);
  assert.deepEqual(plan.lines, [{ orderLineId: "L2", quantityMicros: Q, unitPriceMinor: 500_000, discountValue: "0" }]);
  plan = planOrderInvoice(lines, varied, invoicing, { mode: "amount", amountMinor: 210_000, amountIncludesVat: true }, options);
  assert.deepEqual([plan.lines.length, plan.lines[0].orderLineId, plan.subtotalMinor, plan.totalMinor], [1, "L2", 200_000, 210_000]);
  plan = planOrderInvoice(lines, varied, invoicing, { mode: "percentage", percentage: 10 }, options);
  assert.deepEqual([plan.lines.length, plan.subtotalMinor], [2, 650_000], "more than is left on the lines: every line takes a share");
  plan = planOrderInvoice(lines, varied, invoicing, { mode: "remaining" }, { ...AED, leftPerLine: null });
  assert.equal(plan.lines.length, 2, "unknown: an even share of every line");
});
