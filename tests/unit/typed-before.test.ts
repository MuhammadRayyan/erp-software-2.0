import assert from "node:assert/strict";
import test from "node:test";
import { pricedByHand, typedSince, withTyped } from "../../src/lib/typed-before";

// Choosing an order in a new form fills it in; nothing that was typed before may be lost.

const terms = (id: string, sourceId: string | null, body = "Standard") => ({ id, sourceId, title: id, body });
const started = {
  customerId: "", salesOrderId: "", invoiceDate: "2026-01-01", reference: "", subject: "", notes: "", known: undefined, amountsIncludeTax: false, documentDiscountValue: "",
  currencyCode: "AED", exchangeRateToBase: "1", exchangeRateSource: "Base", contentSections: [], termsSections: [terms("t1", "payment")],
  lines: [{ itemId: "", description: "", quantity: "1", unitPrice: "0.00", salesAccountId: "a", taxCodeId: "t", projectId: "" }],
};

test("every field that was typed comes along, whatever it is called; links, party and prices are the order's", () => {
  const values = { ...started, customerId: "c", salesOrderId: "o", invoiceDate: "2026-01-05", notes: "Gate 4", supplyEmirate: "Sharjah", amountsIncludeTax: true, known: { o: 1 } };
  assert.deepEqual(typedSince(values, started), { invoiceDate: "2026-01-05", notes: "Gate 4", supplyEmirate: "Sharjah" });
  assert.deepEqual(typedSince(started, started), {});
});

test("sections and terms are added to the order's; one that was reworded stands for the order's own", () => {
  const scope = { id: "s1", kind: "text", title: "Scope" };
  const typed = typedSince({ ...started, contentSections: [scope], termsSections: [terms("t1", "payment", "Reworded"), terms("t2", null, "Mine")] }, started);
  const filled = { contentSections: [{ id: "s9", kind: "text", title: "Of the order" }], termsSections: [terms("t7", "payment"), terms("t8", "delivery")] };
  const merged = withTyped(typed, filled) as Record<string, { id: string }[]>;
  assert.deepEqual(merged.contentSections.map((section) => section.id), ["s9", "s1"]);
  assert.deepEqual(merged.termsSections.map((section) => section.id), ["t8", "t1", "t2"]);
  assert.deepEqual(typedSince({ ...started, termsSections: [] }, started), {}, "left out terms are not typed text");
  assert.deepEqual(typedSince({ ...started, termsSections: [...started.termsSections, terms("t3", null)] }, started).termsSections, [terms("t3", null)], "the usual ones are not doubled");
});

test("a rate typed by hand goes with its currency only", () => {
  const typed = typedSince({ ...started, currencyCode: "USD", exchangeRateToBase: "3.68", exchangeRateSource: "Manual" }, started);
  assert.equal(withTyped(typed, { currencyCode: "USD" }).exchangeRateToBase, "3.68");
  assert.deepEqual(withTyped(typed, { currencyCode: "EUR" }), {});
});

test("custom fields: typed ones only", () => {
  assert.deepEqual(typedSince({ a: "Tower 3", b: "false", c: "" }, { a: "", b: "false", c: "" }), { a: "Tower 3" });
});

test("work in the lines makes the order a link only: text, a price, a quantity, a custom field, a project, a discount", () => {
  const [line] = started.lines;
  const by = (change: object) => pricedByHand({ ...started, lines: [{ ...line, ...change }] }, started);
  assert.equal(pricedByHand(started, started), false);
  assert.equal(by({ taxCodeId: "other", salesAccountId: "b" }), false, "these follow by themselves");
  assert.equal(by({ customFields: { x: "", y: "false" } }), false);
  for (const change of [{ description: "Work" }, { unitPrice: "5" }, { quantity: "3" }, { customFields: { x: "A" } }, { projectId: "p" }]) assert.equal(by(change), true, JSON.stringify(change));
  assert.equal(pricedByHand({ ...started, documentDiscountValue: "5" }, started), true);
  const filled = { ...started, lines: [{ ...line, description: "Generator", unitPrice: "100.00" }], documentDiscountValue: "10" };
  assert.equal(pricedByHand(filled, filled), false, "filled in from another order and left alone");
});
