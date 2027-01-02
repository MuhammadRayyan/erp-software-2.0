import assert from "node:assert/strict";
import test from "node:test";
import { computeOrderInvoicing, planOrderInvoice, orderLinesLeft, lineBaseMinor } from "../../src/modules/documents/engine/order-invoicing-math";
import { multiplyMoneyByQuantity } from "../../src/modules/accounting/calculations/money";
import { soldQuantities, type InvoicedGoods, type OrderedGoods } from "../../src/modules/reports/sold-quantity";

// Quantities as people write them, prices in fils.
const goods = (quantity: number, unitPriceMinor: number): OrderedGoods => {
  const quantityMicros = Math.round(quantity * 10_000);
  return { quantityMicros, unitPriceMinor, netMinor: multiplyMoneyByQuantity(unitPriceMinor, quantityMicros) };
};
/** One invoice per entry, each a list of [quantity, price]; "void" as the last entry of an invoice that no longer counts. */
type Lines = ([number, number] | "void")[];
function sold(ordered: [number, number][], ...invoices: Lines[]) {
  const rows = invoices.flatMap((lines, invoice) => lines.flatMap((line, index): InvoicedGoods[] =>
    (line === "void" ? [] : [{ ...goods(...line), id: `${invoice}-${index}`, invoiceId: String(invoice), counts: !lines.includes("void") }])));
  const quantities = soldQuantities(ordered.map((line) => goods(...line)), rows);
  return rows.map((row) => quantities.get(row.id)! / 10_000);
}

test("goods delivered at any price count as they stand", () => {
  assert.deepEqual(sold([[5, 10_000]], [[2, 15_000]]), [2], "dearer than ordered");
  assert.deepEqual(sold([[5, 10_000]], [[2, 9_000]]), [2], "cheaper than ordered");
  assert.deepEqual(sold([[5, 10_000]], [[1, 15_000]], [[1, 8_000]]), [1, 1], "one piece, dearer and cheaper");
  assert.deepEqual(sold([[5, 20_000]], [[2, 10_000]]), [2], "the order's price went up later");
  assert.deepEqual(sold([[5, 20_000]], [[1, 10_000]]), [1]);
  assert.deepEqual(sold([[5, 5_000]], [[2, 10_000]]), [2], "the order's price went down later");
  assert.deepEqual(sold([[5, 10_000]], [[7, 10_000]]), [7], "more than was ordered");
  assert.deepEqual(sold([[5, 10_000]], [[5, 10_000]], [[2, 10_000]]), [5, 2]);
  assert.deepEqual(sold([[5, 0]], [[5, 10_000]]), [5], "ordered free of charge");
  assert.deepEqual(sold([], [[2, 100]]), [2], "not on the order");
  assert.deepEqual(sold([[5, 10_000]], [[2, 0]]), [2]);
});

test("the rest of an order after goods at another price is the goods that are left", () => {
  // 5 at 100; 2 at 150, then what is left of the amount: 200 as 5 at 40.
  assert.deepEqual(sold([[5, 10_000]], [[2, 15_000]], [[5, 4_000]]), [2, 3]);
  assert.deepEqual(sold([[5, 20_000]], [[2, 10_000]], [[5, 16_000]]), [2, 3]);
  // All goods invoiced too cheap, then the difference: no more goods.
  assert.deepEqual(sold([[5, 10_000]], [[3, 8_000]], [[2, 8_000]], [[5, 2_000]]), [3, 2, 0]);
});

test("two order lines of one item: the price says which, and all parts together are what was ordered", () => {
  const two: [number, number][] = [[1, 90_000], [1, 10_000]];
  assert.deepEqual(sold(two, [[1, 10_000]]), [1]);
  assert.deepEqual(sold(two, [[1, 90_000]]), [1]);
  assert.deepEqual(sold(two, [[1, 10_000], [1, 90_000]]), [1, 1]);
  assert.deepEqual(sold(two, [[1, 45_000], [1, 5_000]]), [0.5, 0.5], "half of the order");
  const total = (...invoices: Lines[]) => Number(sold(two, ...invoices).reduce((sum, quantity) => sum + quantity, 0).toFixed(4));
  assert.equal(total([[1, 10_000]], [[1, 80_000], [1, 10_000]]), 2, "the cheap one, then the rest as the app shares it");
  assert.equal(total([[1, 45_000], [1, 5_000]], [[1, 40_000], [1, 10_000]]), 2);
  assert.deepEqual(sold([[10, 1_000], [1, 90_000]], [[5, 1_000], [1, 45_000]]), [5, 0.5]);
});

test("parts of the amount, one unit above the ordered price too, and goods after an advance", () => {
  // 3 at 99.99: 30% and 70% can't be 3 pieces at one price, so each is one unit.
  assert.deepEqual(sold([[3, 9_999]], [[1, 8_999]], [[1, 20_998]]), [0.9, 2.1]);
  // 30% in advance, 2 delivered at the full price, the last 3 without the advance.
  assert.deepEqual(sold([[5, 10_000]], [[5, 3_000]], [[2, 10_000]], [[3, 5_000]]), [1.5, 2, 1.5]);
  // An advance of whole pieces: 5 of 10, 4 delivered, the last 6 at what is left of the price.
  assert.deepEqual(sold([[10, 10_000]], [[5, 10_000]], [[4, 10_000]], [[6, 1_667]]), [5, 4, 1]);
  // Cheaper goods after an advance are goods while there are that many left.
  assert.deepEqual(sold([[10, 10_000]], [[10, 3_000]], [[2, 9_000]]), [3, 2]);
  // A part that was voided leaves its goods for the next one.
  assert.deepEqual(sold([[5, 10_000]], [[5, 3_000], "void"], [[5, 5_000]], [[5, 5_000]]), [1.5, 2.5, 2.5]);
});

test("a line that says it is a part sold that share, whatever its quantity is", () => {
  const says = (quantity: number, unitPriceMinor: number, agreedPriceMinor: number | null, invoiceId: string): InvoicedGoods => ({ ...goods(quantity, unitPriceMinor), id: invoiceId, invoiceId, counts: true, saysPart: true, agreedPriceMinor });
  // 30% of 5 at 100 as one unit; 2 delivered; the last 3 with the advance taken off their amount (not their price).
  const rows = [says(1, 15_000, 10_000, "a"), { ...goods(2, 10_000), id: "b", invoiceId: "b", counts: true }, { ...says(3, 10_000, null, "c"), netMinor: 15_000 }];
  assert.deepEqual(rows.map((row) => soldQuantities([goods(5, 10_000)], rows).get(row.id)! / 10_000), [1.5, 2, 1.5]);
});

test("orders invoiced in parts by the app come to the ordered quantity", () => {
  let seed = 7, checked = 0;
  const random = (max: number) => { seed = (seed * 48_271) % 2_147_483_647; return seed % max; };
  for (let round = 0; round < 400; round += 1) {
    const lines = Array.from({ length: 1 + random(3) }, (_, index) => ({
      id: String(index), quantityMicros: random(4) ? (1 + random(20)) * 10_000 : 1 + random(90_000), unitPriceMinor: 1 + random(400_000),
      discountType: "none" as const, discountValue: "0", rateBasisPoints: 500, matchKey: String(index), vatGroupKey: "vat",
    }));
    const base = (line: { quantityMicros: number; unitPriceMinor: number }) => lineBaseMinor(line.quantityMicros, line.unitPriceMinor, "none", "0", 2);
    const subtotalMinor = lines.reduce((sum, line) => sum + base(line), 0);
    if (subtotalMinor < 1_000) continue;
    const order = { subtotalMinor, totalMinor: Math.round(subtotalMinor * 1.05) };
    const invoiced: (InvoicedGoods & { key: string })[] = [];
    const steps = 1 + random(3);
    for (let step = 0; step <= steps; step += 1) {
      const doneMinor = invoiced.reduce((sum, line) => sum + line.netMinor, 0);
      const invoicing = computeOrderInvoicing({ subtotalMinor, taxMinor: order.totalMinor - subtotalMinor }, step ? [{ id: "all", posted: true, subtotalMinor: doneMinor, taxMinor: Math.round(doneMinor * 0.05) }] : []);
      const leftPerLine = orderLinesLeft(lines.map((line) => ({ key: line.id, baseMinor: base(line) })), invoiced.map((line) => ({ key: line.key, baseMinor: line.netMinor })));
      const plan = planOrderInvoice(lines, order, invoicing, step === steps ? { mode: "remaining" } : { mode: "percentage", percentage: 5 + random(25) },
        { minorUnit: 2, amountsIncludeTax: false, documentDiscount: { type: "none", value: "0" }, leftPerLine, inParts: step > 0 });
      plan.lines.forEach(({ part, ...line }, index) => invoiced.push({ ...line, saysPart: Boolean(part), agreedPriceMinor: part?.unitPriceMinor, key: line.orderLineId, netMinor: base(line), id: `${step}-${index}`, invoiceId: String(step), counts: true }));
    }
    for (const line of lines) {
      const own = invoiced.filter((entry) => entry.key === line.id);
      if (own.reduce((sum, entry) => sum + entry.netMinor, 0) !== base(line)) continue;
      const quantities = soldQuantities([{ ...line, netMinor: base(line) }], own);
      const off = Math.abs(own.reduce((sum, entry) => sum + quantities.get(entry.id)!, 0) - line.quantityMicros);
      checked += 1;
      // Of 0.3102 kg a part can be a fraction rounded to four places.
      assert.ok(off <= (line.quantityMicros % 10_000 ? steps : 0), `off ${off}, round ${round}: ${JSON.stringify({ line, own })}`);
    }
  }
  assert.ok(checked > 400, `${checked} order lines were invoiced in full`);
});
