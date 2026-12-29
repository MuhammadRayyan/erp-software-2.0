import assert from "node:assert/strict";
import test from "node:test";
import { priceDocumentLines, type DocumentDiscount } from "../../src/modules/accounting/calculations/document-pricing";
import { calculateDiscount, multiplyMoneyByQuantity } from "../../src/modules/accounting/calculations/money";
import { amountsKey, applyKnownAmounts, restOfInvoice, type RestSource, type RestSourceLine } from "../../src/modules/accounting/calculations/note-rest";

// What is left of an invoice after its notes. A note for the rest is worked out
// for each VAT rate as the invoice less the earlier notes, so together they
// come to exactly nothing, whatever each of them rounded.

const RATES = { "5%": ["standard", 500], zero: ["zero_rated", 0], exempt: ["exempt", 0], reverse: ["reverse_charge", 500] } as const;
type Rate = keyof typeof RATES;
type Typed = { quantity: number; price: number; rate?: Rate; description?: string; discount?: ["percentage" | "fixed", string]; account?: string };
const NONE: DocumentDiscount = { type: "none", value: "0" };

/** A document as it is stored: priced the way the server does it. */
function document(typed: Typed[], options: { inclusive?: boolean; discount?: DocumentDiscount; version?: number; settle?: ReturnType<typeof restOfInvoice> } = {}): RestSource & { totalMinor: number } {
  const { inclusive = false, discount = NONE, version = 2 } = options;
  const lines = typed.map((line, index) => {
    const [category, rateBasisPoints] = RATES[line.rate ?? "5%"];
    const selfAssessed = category === "reverse_charge";
    return {
      itemId: null, description: line.description ?? `Line ${index + 1}`, accountId: line.account ?? "sales", taxCodeId: category, projectId: null, rateBasisPoints, selfAssessed,
      groupKey: `${category}|${rateBasisPoints}|${selfAssessed ? "self" : "charged"}`, quantityMicros: line.quantity, unitPriceMinor: line.price,
      discountType: line.discount?.[0] ?? "none", discountValue: line.discount?.[1] ?? "0",
    };
  });
  const priced = priceDocumentLines(lines.map((line) => {
    const total = multiplyMoneyByQuantity(line.unitPriceMinor, line.quantityMicros);
    return { ...line, baseMinor: total - calculateDiscount(total, line.discountType as "none", line.discountValue, 2) };
  }), { amountsIncludeTax: inclusive, calculationVersion: version, discount, minorUnit: 2 }).lines.map((line) => ({ ...line }));
  if (options.settle) applyKnownAmounts(priced, (index) => lines[index], { key: amountsKey(lines, { amountsIncludeTax: inclusive, discount }), amountsIncludeTax: inclusive, discounted: discount.type !== "none" }, options.settle.known);
  for (const [index, line] of priced.entries()) assert.equal(line.grossAmountMinor, line.netAmountMinor + (lines[index].selfAssessed ? 0 : line.taxAmountMinor), "a line's own figures add up");
  return {
    amountsIncludeTax: inclusive, discount,
    discountMinor: priced.reduce((sum, line) => sum + (inclusive ? line.documentDiscountGrossMinor : line.documentDiscountNetMinor), 0),
    lines: lines.map((line, index) => ({ ...line, ...priced[index] })) as RestSourceLine[],
    totalMinor: priced.reduce((sum, line) => sum + line.grossAmountMinor, 0),
  };
}
const typedOf = (lines: RestSourceLine[]): Typed[] => lines.map((line) => ({
  quantity: line.quantityMicros, price: line.unitPriceMinor, description: line.description, account: line.accountId,
  rate: (Object.keys(RATES) as Rate[]).find((rate) => RATES[rate][0] === line.taxCodeId), ...(line.discountType === "none" ? {} : { discount: [line.discountType as "fixed", line.discountValue!] as ["fixed", string] }),
}));
const rest = (invoice: RestSource, ...notes: RestSource[]) => restOfInvoice(invoice, notes, { calculationVersion: 2, minorUnit: 2, name: "Rest of INV-1" });
/** Posts the note for the rest and checks that nothing is left, for any VAT rate. */
function closeWith(invoice: ReturnType<typeof document>, notes: ReturnType<typeof document>[], hint = "") {
  const left = rest(invoice, ...notes);
  assert.ok(left, `something is left ${hint}`);
  const last = document(typedOf(left.lines), { inclusive: invoice.amountsIncludeTax, discount: left.discount, settle: left });
  assert.equal(rest(invoice, ...notes, last), null, `nothing is left ${hint}`);
  const sums = new Map<string, number>();
  for (const [sign, source] of [[1, invoice], ...[...notes, last].map((note) => [-1, note] as const)] as [number, RestSource][]) {
    for (const line of source.lines) for (const [key, amount] of [["net", line.netAmountMinor], ["tax", line.taxAmountMinor]] as const) sums.set(`${line.groupKey} ${key}`, (sums.get(`${line.groupKey} ${key}`) ?? 0) + sign * amount);
  }
  assert.deepEqual([...sums.values()].filter(Boolean), [], `every VAT rate ends at zero ${hint}`);
  assert.equal(last.totalMinor, invoice.totalMinor - notes.reduce((sum, note) => sum + note.totalMinor, 0));
  return { left, last };
}

const INV_61: Typed[] = [{ quantity: 30_000, price: 33_333, description: "A" }, { quantity: 10_000, price: 9_999, rate: "zero", description: "B" }, { quantity: 70_000, price: 1_429, rate: "exempt", description: "C" }];
const TERMS = { inclusive: true, discount: { type: "percentage", value: "7.5" } } as const;

test("two halves of an invoice with three kinds of VAT and a discount: 555.02 and then 554.99", () => {
  const invoice = document(INV_61, TERMS);
  assert.equal(invoice.totalMinor, 111_001);
  const half = document(INV_61.map((line) => ({ ...line, quantity: line.quantity / 2 })), TERMS);
  assert.equal(half.totalMinor, 55_502);
  const { left, last } = closeWith(invoice, [half]);
  assert.deepEqual(left.lines.map((line) => [line.description, line.quantityMicros]), [["A", 15_000], ["B", 5_000], ["C", 35_000]], "the same goods, the other half");
  assert.equal(last.totalMinor, 55_499);
  const discount = last.lines.reduce((sum, line) => sum + multiplyMoneyByQuantity(line.unitPriceMinor, line.quantityMicros), 0) - last.totalMinor;
  assert.equal(last.discountMinor, discount, "the lines less the discount are the total, also on the paper");
});

test("nothing credited yet: the invoice's own lines and total", () => {
  const invoice = document(INV_61, TERMS);
  const { left, last } = closeWith(invoice, []);
  assert.deepEqual(typedOf(left.lines), INV_61.map((line) => ({ ...line, account: "sales", rate: line.rate ?? "5%" })));
  assert.equal(last.totalMinor, invoice.totalMinor);
});

test("a price taken down, a line of its own, and a note that names nothing of the invoice", () => {
  const invoice = document([{ quantity: 100_000, price: 10_000, description: "Fans" }, { quantity: 10_000, price: 50_000, description: "Fitting" }]);
  const lower = document([{ quantity: 10_000, price: 15_000, description: "fans" }]);
  assert.deepEqual(typedOf(closeWith(invoice, [lower]).left.lines).map((line) => [line.description, line.quantity, line.price]), [["Fans", 10_000, 85_000], ["Fitting", 10_000, 50_000]]);
  const whole = document([{ quantity: 10_000, price: 50_000, description: "Fitting" }]);
  assert.deepEqual(closeWith(invoice, [whole]).left.lines.map((line) => line.description), ["Fans"]);
  const goodwill = document([{ quantity: 10_000, price: 20_000, description: "Goodwill" }]);
  assert.deepEqual(typedOf(closeWith(invoice, [goodwill]).left.lines).map((line) => [line.description, line.quantity, line.price]), [["Rest of INV-1", 10_000, 130_000]]);
});

test("a note with another VAT rate than the invoice: the rest can't be told", () => {
  const invoice = document([{ quantity: 10_000, price: 100_000 }]);
  assert.equal(rest(invoice, document([{ quantity: 10_000, price: 10_000, rate: "zero" }])), null);
});

test("a discount in money: what earlier notes left of it", () => {
  const invoice = document([{ quantity: 40_000, price: 10_000, description: "Fans" }], { discount: { type: "fixed", value: "50.00" } });
  const first = document([{ quantity: 10_000, price: 10_000, description: "Fans" }], { discount: { type: "fixed", value: "12.50" } });
  assert.deepEqual(closeWith(invoice, [first]).left.discount, { type: "fixed", value: "37.50" });
  const without = document([{ quantity: 10_000, price: 10_000, description: "Fans" }]);
  closeWith(invoice, [without]);
  // The whole discount went with a small note: the rest has none.
  closeWith(invoice, [document([{ quantity: 10_000, price: 10_000, description: "Fans" }], { discount: { type: "fixed", value: "50.00" } })]);
});

test("a note that goes over by rounding alone is the rest; one that credits a fil less stays a fil less", () => {
  const invoice = document(INV_61, TERMS);
  const half = document(INV_61.map((line) => ({ ...line, quantity: line.quantity / 2 })), TERMS);
  const left = rest(invoice, half)!;
  const reworded = [...typedOf(left.lines).slice(0, 2), { quantity: 10_000, price: 5_002, rate: "exempt" as const, description: "C, half" }];
  assert.equal(document(reworded, { ...TERMS, settle: left }).totalMinor, 55_499);
  const lines = document([{ quantity: 10_000, price: 10_000 }]);
  const all = rest(lines)!;
  assert.equal(document([{ quantity: 10_000, price: 9_999 }], { settle: all }).totalMinor, 10_499);
});

test("any invoice, credited in any parts, ends at zero", () => {
  let seed = 20261229;
  const random = (limit: number) => (seed = (seed * 1_103_515_245 + 12_345) % 2_147_483_648) % limit;
  const rates = Object.keys(RATES) as Rate[];
  for (let round = 0; round < 400; round += 1) {
    const inclusive = random(2) === 1;
    const discount: DocumentDiscount = [NONE, { type: "percentage" as const, value: `${1 + random(30)}.${random(10)}` }, { type: "fixed" as const, value: `${random(5)}.${10 + random(89)}` }][random(3)];
    const typed: Typed[] = Array.from({ length: 1 + random(5) }, (_, index) => ({
      quantity: 2_500 * (1 + random(30)), price: 500 + random(90_000), rate: rates[random(4)], description: `Line ${index}`,
      ...(random(4) === 0 ? { discount: random(2) ? ["percentage", `${random(50)}.5`] as ["percentage", string] : ["fixed", "1.07"] as ["fixed", string] } : {}),
    }));
    const invoice = document(typed, { inclusive, discount });
    const notes: ReturnType<typeof document>[] = [];
    for (let part = random(4); part > 0; part -= 1) {
      const left = rest(invoice, ...notes);
      if (!left) break;
      const lines = typedOf(left.lines).map((line) => ({ ...line, quantity: Math.max(1, Math.floor(line.quantity / (2 + random(4)))) }));
      const note = document(lines, { inclusive, discount: left.discount.type === "percentage" ? left.discount : NONE });
      if (note.totalMinor <= invoice.totalMinor - notes.reduce((sum, entry) => sum + entry.totalMinor, 0) && rest(invoice, ...notes, note)) notes.push(note);
    }
    closeWith(invoice, notes, `in round ${round}`);
  }
});
