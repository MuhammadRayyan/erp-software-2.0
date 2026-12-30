import assert from "node:assert/strict";
import test from "node:test";
import {
  computeOrderInvoicing,
  lineMatchKey,
  orderLinesLeft,
  lineBaseMinor,
  parsePositiveNumber,
  planInvoiceForQuantities,
  planOrderInvoice,
  OrderInvoicingError,
  type EarlierGoods,
  type InvoiceForOrder,
  type OrderLineForInvoicing,
} from "../../src/modules/documents/engine/order-invoicing-math";
import { priceDocumentLines } from "../../src/modules/accounting/calculations/document-pricing";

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
  assert.deepEqual(plan.lines, [{ orderLineId: "L1", quantityMicros: Q, unitPriceMinor: 2_500_000, discountValue: "0", part: { quantityMicros: Q, unitPriceMinor: 5_000_000 } }]);
  assert.deepEqual([plan.subtotalMinor, plan.totalMinor], [2_500_000, 2_625_000]);
});

test("whole units stay whole: 40% of 10 units is 4 units; 50% of 3 units, or of 2.5 kg, is one unit at its amount", () => {
  const ten = [line("L1", 10, 100_000)];
  const tenOrder = { subtotalMinor: 1_000_000, taxMinor: 50_000, totalMinor: 1_050_000 };
  let plan = planOrderInvoice(ten, tenOrder, computeOrderInvoicing(tenOrder, []), { mode: "percentage", percentage: 40 }, AED);
  assert.deepEqual([plan.lines[0].quantityMicros, plan.lines[0].unitPriceMinor], [4 * Q, 100_000]);
  const three = [line("L1", 3, 100_000)];
  const threeOrder = { subtotalMinor: 300_000, taxMinor: 15_000, totalMinor: 315_000 };
  plan = planOrderInvoice(three, threeOrder, computeOrderInvoicing(threeOrder, []), { mode: "percentage", percentage: 50 }, AED);
  assert.deepEqual([plan.lines[0].quantityMicros, plan.lines[0].unitPriceMinor, plan.subtotalMinor], [Q, 150_000, 150_000]);
  const kilos = [line("L1", 2.5, 100_000)];
  const kiloOrder = { subtotalMinor: 250_000, taxMinor: 12_500, totalMinor: 262_500 };
  plan = planOrderInvoice(kilos, kiloOrder, computeOrderInvoicing(kiloOrder, []), { mode: "percentage", percentage: 50 }, AED);
  assert.deepEqual([plan.lines[0].quantityMicros, plan.lines[0].unitPriceMinor, plan.lines[0].part], [Q, 125_000, { quantityMicros: 2.5 * Q, unitPriceMinor: 100_000 }]);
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

test("goods received in parts: every invoice bills the received quantities, and the last one lands on the order to the fil", () => {
  // Repeatable pseudo-random orders: line and total discounts of every kind, prices with and without VAT, broken quantities.
  let seed = 11;
  const random = (below: number) => {
    seed = (seed + 0x6d2b79f5) | 0;
    let value = Math.imul(seed ^ (seed >>> 15), 1 | seed);
    value = (value + Math.imul(value ^ (value >>> 7), 61 | value)) ^ value;
    return ((value ^ (value >>> 14)) >>> 0) % below;
  };
  const pick = <T,>(values: readonly T[]) => values[random(values.length)];
  type Billed = { line: OrderLineForInvoicing; quantityMicros: number; unitPriceMinor: number; discountType: OrderLineForInvoicing["discountType"]; discountValue: string };
  const baseOf = (row: Billed) => lineBaseMinor(row.quantityMicros, row.unitPriceMinor, row.discountType, row.discountValue, 2);
  for (let run = 0; run < 400; run += 1) {
    const amountsIncludeTax = random(3) === 0;
    const documentDiscount = pick([{ type: "none" as const, value: "0" }, { type: "percentage" as const, value: "7.5" }, { type: "fixed" as const, value: "5.01" }]);
    const lines = Array.from({ length: 1 + random(3) }, (_, index) => {
      const discountType = pick(["none", "percentage", "fixed"] as const);
      const rateBasisPoints = pick([500, 0]);
      return line(`L${index}`, 2 + random(20) + pick([0, 0, 0.5, 0.3333]), 500 + random(20_000), {
        matchKey: `item:${index}`, discountType, discountValue: { none: "0", percentage: "12.5", fixed: "3.33" }[discountType], rateBasisPoints, vatGroupKey: `${rateBasisPoints}`,
      });
    });
    const total = (rows: readonly Billed[], discount: typeof documentDiscount) => priceDocumentLines(
      rows.map((row) => ({ baseMinor: baseOf(row), rateBasisPoints: row.line.rateBasisPoints, selfAssessed: false, groupKey: row.line.vatGroupKey })),
      { amountsIncludeTax, calculationVersion: 2, discount, minorUnit: 2 },
    );
    const whole = total(lines.map((row) => ({ ...row, line: row })), documentDiscount);
    const invoicing = () => computeOrderInvoicing({ subtotalMinor: whole.subtotalMinor, taxMinor: whole.totalMinor - whole.subtotalMinor, amountsIncludeTax }, invoices);
    const open = new Map(lines.map((row) => [row.id, row.quantityMicros]));
    const invoices: InvoiceForOrder[] = [];
    const billed: Billed[] = [];
    const earlier: EarlierGoods[] = [];
    for (let step = 0; [...open.values()].some((quantity) => quantity > 0); step += 1) {
      const parts = lines.flatMap((row) => {
        const quantityMicros = step > 2 ? open.get(row.id)! : Math.min(open.get(row.id)!, random(5) * Q);
        return quantityMicros ? [{ orderLineId: row.id, quantityMicros }] : [];
      });
      if (!parts.length) continue;
      for (const part of parts) open.set(part.orderLineId, open.get(part.orderLineId)! - part.quantityMicros);
      const left = orderLinesLeft(lines.map((row) => ({ key: row.matchKey!, baseMinor: baseOf({ ...row, line: row }) })), billed.map((row) => ({ key: row.line.matchKey!, baseMinor: baseOf(row) })));
      const plan = planInvoiceForQuantities(lines, whole, invoicing(), parts, { minorUnit: 2, amountsIncludeTax, documentDiscount, leftPerLine: left, earlier });
      assert.deepEqual(plan.lines.map((row) => [row.orderLineId, row.quantityMicros]), parts.map((part) => [part.orderLineId, part.quantityMicros]), `run ${run}`);
      const rows = plan.lines.map((row) => ({ ...row, line: lines.find((entry) => entry.id === row.orderLineId)! }));
      billed.push(...rows);
      earlier.push(...rows.map((row) => ({
        key: row.line.matchKey!, lines: [{ quantityMicros: row.quantityMicros, amountMinor: baseOf(row), receivedMicros: row.quantityMicros }],
        worthMinor: Math.round((baseOf({ ...row.line, line: row.line }) * row.quantityMicros) / row.line.quantityMicros),
      })));
      assert.equal(plan.advanceMinor, 0);
      const { subtotalMinor, totalMinor } = total(rows, plan.documentDiscount as typeof documentDiscount);
      invoices.push({ id: String(step), subtotalMinor, taxMinor: totalMinor - subtotalMinor, posted: true });
    }
    // Before VAT, or with it when prices include it: what the customer agreed to.
    const sum = invoices.reduce((minor, invoice) => minor + invoice.subtotalMinor + (amountsIncludeTax ? invoice.taxMinor : 0), 0);
    assert.equal(sum, amountsIncludeTax ? whole.totalMinor : whole.subtotalMinor, `run ${run}`);
    assert.deepEqual([invoicing().status, invoicing().remainingMinor], ["invoiced", 0], `run ${run}`);
  }
});

test("prices including VAT: uneven parts and the rest add up to the order's total; two halves too", () => {
  let seed = 5;
  const random = (below: number) => (seed = (seed * 48271) % 2147483647) % below;
  for (let run = 0; run < 300; run += 1) {
    const lines = Array.from({ length: 1 + random(3) }, (_, index) => line(`L${index}`, 1 + random(9), 1 + random(40_000), { matchKey: `item:${index}`, rateBasisPoints: random(4) ? 500 : 0, vatGroupKey: String(random(4) ? 500 : 0) }));
    for (const entry of lines) entry.vatGroupKey = String(entry.rateBasisPoints);
    const price = (rows: { quantityMicros: number; unitPriceMinor: number; rateBasisPoints: number }[]) => priceDocumentLines(rows.map((row) => ({ baseMinor: lineBaseMinor(row.quantityMicros, row.unitPriceMinor, "none", "0", 2), rateBasisPoints: row.rateBasisPoints, selfAssessed: false, groupKey: String(row.rateBasisPoints) })), { amountsIncludeTax: true, calculationVersion: 2, discount: { type: "none", value: "0" }, minorUnit: 2 });
    const whole = price(lines);
    if (whole.totalMinor < 1_000) continue;
    const order = { subtotalMinor: whole.subtotalMinor, taxMinor: whole.totalMinor - whole.subtotalMinor, amountsIncludeTax: true };
    const invoices: InvoiceForOrder[] = [];
    const choices = random(2) ? [{ mode: "percentage" as const, percentage: 50 }, { mode: "percentage" as const, percentage: 50 }] : [{ mode: "percentage" as const, percentage: 1 + random(40) }, { mode: "amount" as const, amountMinor: 1 + Math.floor(whole.totalMinor / (2 + random(5))), amountIncludesVat: true }, { mode: "remaining" as const }];
    for (const choice of choices) {
      const plan = planOrderInvoice(lines, whole, computeOrderInvoicing(order, invoices), choice, { minorUnit: 2, amountsIncludeTax: true, documentDiscount: { type: "none", value: "0" } });
      invoices.push({ id: String(invoices.length), subtotalMinor: plan.subtotalMinor, taxMinor: plan.totalMinor - plan.subtotalMinor, posted: true });
    }
    assert.equal(invoices.reduce((sum, invoice) => sum + invoice.subtotalMinor + invoice.taxMinor, 0), whole.totalMinor, `run ${run}`);
    assert.equal(computeOrderInvoicing(order, invoices).status, "invoiced", `run ${run}`);
  }
});

test("goods received after an advance: the ordered price, less what was invoiced, never more than the advance; a changed price is no advance", () => {
  const ten = line("L1", 10, 1_000, { matchKey: "item:a" }); // 100.00
  const plan = (quantity: number, earlier: EarlierGoods["lines"], invoicedMinor: number) => {
    const invoicing = computeOrderInvoicing({ subtotalMinor: 10_000 }, invoicedMinor ? [posted("I", invoicedMinor)] : []);
    const { lines, advanceMinor } = planInvoiceForQuantities([ten], { subtotalMinor: 10_000, totalMinor: 10_500 }, invoicing, [{ orderLineId: "L1", quantityMicros: quantity * Q }],
      { ...AED, leftPerLine: null, earlier: earlier.map((goods) => ({ key: "item:a", lines: [goods], worthMinor: (goods.receivedMicros / Q) * 1_000 })) });
    assert.equal(lines[0].alreadyInvoicedMinor ?? 0, advanceMinor);
    return [lines[0].quantityMicros / Q, lines[0].unitPriceMinor, advanceMinor];
  };
  // Received and invoiced at another price: the rest stays at the ordered price.
  for (const price of [1_050, 1_200, 1_700, 800]) assert.deepEqual(plan(4, [{ quantityMicros: 6 * Q, amountMinor: 6 * price, receivedMicros: 6 * Q }], 6 * price), [4, 1_000, 0], String(price));
  // 50% in advance, as 5 of 10 or as 10 at half the price; then in parts, the advance comes off the last goods.
  const half = { quantityMicros: 5 * Q, amountMinor: 5_000, receivedMicros: 0 };
  assert.deepEqual(plan(10, [half], 5_000), [10, 1_000, 5_000]);
  assert.deepEqual(plan(10, [{ ...half, quantityMicros: 10 * Q }], 5_000), [10, 1_000, 5_000]);
  assert.deepEqual(plan(4, [half], 5_000), [4, 1_000, 0]);
  const four = { quantityMicros: 4 * Q, amountMinor: 4_000, receivedMicros: 4 * Q };
  const rest = plan(6, [half, four], 9_000);
  assert.deepEqual(rest, [6, 1_000, 5_000]);
  // The advance is used up: goods above the order are invoiced in full.
  assert.deepEqual(plan(2, [half, four, { quantityMicros: 6 * Q, amountMinor: 1_000, receivedMicros: 6 * Q }], 10_000), [2, 1_000, 0]);
  // Invoiced beyond what came, at a higher price: it covers those goods, no more.
  assert.throws(() => plan(4, [{ quantityMicros: 10 * Q, amountMinor: 12_000, receivedMicros: 6 * Q }], 12_000), /already invoiced/);
});
