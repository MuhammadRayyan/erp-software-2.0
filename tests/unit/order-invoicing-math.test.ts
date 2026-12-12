import assert from "node:assert/strict";
import test from "node:test";
import {
  computeOrderInvoicing,
  lineBaseMinor,
  parsePositiveNumber,
  planOrderInvoice,
  OrderInvoicingError,
  type InvoiceForOrder,
  type OrderLineForInvoicing,
} from "../../src/modules/sales-orders/order-invoicing-math";

const Q = 10_000; // one unit of quantity (4 decimals)
const AED = { minorUnit: 2, amountsIncludeTax: false, documentDiscount: { type: "none" as const, minor: 0 } };
const line = (id: string, quantity: number, priceMinor: number, extra: Partial<OrderLineForInvoicing> = {}): OrderLineForInvoicing => {
  const base = { id, quantityMicros: Math.round(quantity * Q), unitPriceMinor: priceMinor, discountType: "none" as const, discountValue: "0", ...extra };
  const value = lineBaseMinor(base.quantityMicros, base.unitPriceMinor, base.discountType, base.discountValue, 2);
  return { valueMinor: value, netAmountMinor: value, ...base };
};
const invoice = (id: string, subtotalMinor: number, lines: InvoiceForOrder["lines"] = []): InvoiceForOrder => ({ id, subtotalMinor, lines });
const linked = (orderLineId: string, quantity: number, valueMinor: number) => ({ orderLineId, quantityMicros: Math.round(quantity * Q), valueMinor });
const totalOf = (lines: { quantityMicros: number; unitPriceMinor: number; discountValue: string }[], orderLines: OrderLineForInvoicing[]) =>
  lines.reduce((sum, planned, index) => sum + lineBaseMinor(planned.quantityMicros, planned.unitPriceMinor, orderLines[index].discountType, planned.discountValue, 2), 0);

// AED 50,000 excl. VAT in one line (the 50 / 40 / 10 case).
const oneLine = [line("L1", 1, 5_000_000)];
const order = { subtotalMinor: 5_000_000 };

test("no invoices: not invoiced, everything remaining", () => {
  const result = computeOrderInvoicing(order, oneLine, []);
  assert.equal(result.status, "not_invoiced");
  assert.equal(result.remainingMinor, 5_000_000);
});

test("50% then 40% then the rest, line by line", () => {
  let result = computeOrderInvoicing(order, oneLine, []);
  const half = planOrderInvoice(oneLine, result, { mode: "percentage", percentage: 50 }, AED);
  assert.deepEqual(half.lines, [{ orderLineId: "L1", quantityMicros: 0.5 * Q, unitPriceMinor: 5_000_000, discountValue: "0" }], "half the quantity at the ordered price");
  const first = invoice("I1", 2_500_000, [linked("L1", 0.5, 2_500_000)]);
  result = computeOrderInvoicing(order, oneLine, [first]);
  assert.equal(result.status, "partly_invoiced");
  assert.equal(result.remainingMinor, 2_500_000);

  const second = invoice("I2", 2_000_000, [linked("L1", 0.4, 2_000_000)]);
  result = computeOrderInvoicing(order, oneLine, [first, second]);
  assert.equal(result.remainingMinor, 500_000);
  const rest = planOrderInvoice(oneLine, result, { mode: "remaining" }, AED);
  assert.equal(totalOf(rest.lines, oneLine), 500_000);

  result = computeOrderInvoicing(order, oneLine, [first, second, invoice("I3", 500_000, [linked("L1", 0.1, 500_000)])]);
  assert.equal(result.status, "invoiced");
  assert.equal(result.remainingMinor, 0);
});

test("an amount that is not a clean share of a large price still comes out exact", () => {
  const empty = computeOrderInvoicing(order, oneLine, []);
  const plan = planOrderInvoice(oneLine, empty, { mode: "amount", amountMinor: 1_234_567 }, AED);
  assert.equal(totalOf(plan.lines, oneLine), 1_234_567, "AED 12,345.67 exactly");
  assert.equal(plan.lines[0].quantityMicros, Q, "the quantity stays and the unit price takes the amount");

  const third = planOrderInvoice(oneLine, empty, { mode: "percentage", percentage: 100 / 3 }, AED);
  assert.equal(totalOf(third.lines, oneLine), 1_666_667);
});

test("goods: a clean percentage scales the quantity; a fixed line discount scales with it", () => {
  const lines = [line("A", 10, 300_000, { discountType: "fixed", discountValue: "1000" }), line("B", 1, 2_100_000)];
  const empty = computeOrderInvoicing({ subtotalMinor: 5_000_000 }, lines, []);
  const forty = planOrderInvoice(lines, empty, { mode: "percentage", percentage: 40 }, AED);
  assert.deepEqual(forty.lines.map((l) => [l.quantityMicros, l.unitPriceMinor, l.discountValue]), [[4 * Q, 300_000, "400.00"], [0.4 * Q, 2_100_000, "0"]]);
  assert.equal(totalOf(forty.lines, lines), 2_000_000, "40% of (30,000 − 1,000 + 21,000)");
});

test("a percentage line discount: the amount still comes out exact", () => {
  const lines = [line("A", 3, 33_333, { discountType: "percentage", discountValue: "7.5" })];
  const subtotal = lines[0].valueMinor;
  const plan = planOrderInvoice(lines, computeOrderInvoicing({ subtotalMinor: subtotal }, lines, []), { mode: "amount", amountMinor: 12_345 }, AED);
  assert.equal(totalOf(plan.lines, lines), 12_345);
  assert.equal(plan.lines[0].discountValue, "7.5", "the percentage stays as ordered");
});

test("a fixed discount on the total is scaled and the amount covers it", () => {
  const lines = [line("A", 1, 3_000_000), line("B", 1, 2_100_000)];
  const options = { ...AED, documentDiscount: { type: "fixed" as const, minor: 100_000 } };
  const plan = planOrderInvoice(lines, computeOrderInvoicing({ subtotalMinor: 5_000_000 }, lines, []), { mode: "amount", amountMinor: 1_000_000 }, options);
  assert.equal(plan.fixedDocumentDiscountMinor, 20_000, "20% of the 1,000 discount");
  assert.equal(totalOf(plan.lines, lines) - plan.fixedDocumentDiscountMinor!, 1_000_000);
});

test("extra (variation) lines count as invoiced but never cover an order line", () => {
  const last = invoice("I1", 10_000_000, [linked("L1", 1, 5_000_000), { orderLineId: null, quantityMicros: Q, valueMinor: 5_000_000 }]);
  const result = computeOrderInvoicing(order, oneLine, [last]);
  assert.equal(result.status, "invoiced");
  assert.equal(result.aboveOrderMinor, 5_000_000);
});

test("an invoice linked with no line links covers every line in proportion to its amount", () => {
  const lines = [line("A", 10, 300_000), line("B", 2, 1_000_000)];
  const result = computeOrderInvoicing(order, lines, [invoice("I1", 2_500_000)]);
  assert.deepEqual(result.lines.map((l) => l.remainingShare), [0.5, 0.5]);
  const plan = planOrderInvoice(lines, result, { mode: "remaining" }, AED);
  assert.deepEqual(plan.lines.map((l) => l.quantityMicros), [5 * Q, 1 * Q]);
});

test("bad choices are refused with a message the person can act on", () => {
  const empty = computeOrderInvoicing(order, oneLine, []);
  for (const percentage of [0, -5, 101, Number.NaN]) {
    assert.throws(() => planOrderInvoice(oneLine, empty, { mode: "percentage", percentage }, AED), OrderInvoicingError);
  }
  assert.throws(() => planOrderInvoice(oneLine, empty, { mode: "amount", amountMinor: 0 }, AED), /above zero/);
  const full = computeOrderInvoicing(order, oneLine, [invoice("I1", 5_000_000, [linked("L1", 1, 5_000_000)])]);
  assert.throws(() => planOrderInvoice(oneLine, full, { mode: "remaining" }, AED), /Nothing is left/);
  const free = [line("Z", 1, 0)];
  assert.throws(() => planOrderInvoice(free, computeOrderInvoicing({ subtotalMinor: 0 }, free, []), { mode: "amount", amountMinor: 100 }, AED), /no amount/);
});

test("free lines are measured by quantity; an order with no amount is invoiced by any invoice", () => {
  const lines = [line("P", 1, 100_000), line("F", 4, 0)];
  const result = computeOrderInvoicing({ subtotalMinor: 100_000 }, lines, [invoice("I", 100_000, [linked("P", 1, 100_000), linked("F", 2, 0)])]);
  assert.equal(result.status, "partly_invoiced", "two of the four free items are still to go");
  assert.equal(result.lines[1].remainingShare, 0.5);
  const free = [line("Z", 3, 0)];
  assert.equal(computeOrderInvoicing({ subtotalMinor: 0 }, free, [invoice("I", 0)]).status, "invoiced");
});

test("parsePositiveNumber reads plain numbers only", () => {
  assert.equal(parsePositiveNumber("1,250.50"), 1250.5);
  for (const bad of ["", "abc", "-5", "0", "40%", "1e3", " "]) assert.equal(parsePositiveNumber(bad), null, bad);
});
