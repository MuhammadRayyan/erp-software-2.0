import assert from "node:assert/strict";
import test from "node:test";

const { fulfillmentFlowStep, settlementFlowStep } = await import("../../src/components/documents/flow-steps");

const opts = { key: "fulfillment", label: "Fulfillment", kind: "delivery" as const };
const service = { itemId: null, receivedMicros: 0, remainingMicros: 0 };
const item = (received: number, remaining: number) => ({ itemId: "item-1", receivedMicros: received, remainingMicros: remaining });

test("an order with only description lines has nothing to deliver, not 'Delivered'", () => {
  const step = fulfillmentFlowStep([service], opts);
  assert.equal(step.state, "skipped");
  assert.equal(step.documentNumber, "Not required");
});

test("an order of description lines follows its delivery notes", () => {
  const note = (status: string) => ({ id: "d", number: "DN-1", href: "/dn", status });
  assert.equal(fulfillmentFlowStep([service], { ...opts, documents: [note("draft")] }).state, "pending");
  const done = fulfillmentFlowStep([service], { ...opts, documents: [note("posted")] });
  assert.deepEqual([done.documentNumber, done.state, done.href], ["DN-1", "completed", "/dn"]);
});

test("item lines drive awaiting, partial and complete", () => {
  assert.equal(fulfillmentFlowStep([item(0, 1_000_000), service], opts).documentNumber, "Awaiting delivery");
  const partial = fulfillmentFlowStep([item(500_000, 500_000)], opts);
  assert.deepEqual([partial.documentNumber, partial.state], ["Partially delivered", "pending"]);
  const done = fulfillmentFlowStep([item(1_000_000, 0), service], opts);
  assert.deepEqual([done.documentNumber, done.state], ["Delivered", "completed"]);
  assert.equal(fulfillmentFlowStep([item(1_000_000, 0)], { ...opts, kind: "receipt" }).documentNumber, "Received");
});

test("more than ordered is marked over-delivered / over-received, whether or not everything has arrived", () => {
  const over = fulfillmentFlowStep([item(1_000_000, 0)], { ...opts, surplusMicros: 200_000 });
  assert.deepEqual([over.documentNumber, over.statusLabel, over.state], ["Delivered", "Over-delivered", "completed"]);
  const partlyOver = fulfillmentFlowStep([item(0, 1_000_000)], { ...opts, kind: "receipt", surplusMicros: 1 });
  assert.deepEqual([partlyOver.documentNumber, partlyOver.statusLabel, partlyOver.state], ["Partially received", "Over-received", "pending"]);
  // Goods for an item no longer on the order (only description lines left) still show.
  assert.equal(fulfillmentFlowStep([service], { ...opts, surplusMicros: 10_000 }).statusLabel, "Over-delivered");
});

test("the delivery notes / goods receipts: one opens directly, several open a list", () => {
  const doc = (n: number) => ({ id: `d${n}`, number: `DN-${n}`, href: `/dn/${n}`, status: n === 2 ? "draft" : "posted" });
  const none = fulfillmentFlowStep([item(0, 1_000_000)], opts);
  assert.deepEqual([none.href, none.documents], [undefined, undefined]);
  const one = fulfillmentFlowStep([item(500_000, 500_000)], { ...opts, documents: [doc(1)] });
  assert.deepEqual([one.href, one.documents], ["/dn/1", undefined]);
  const several = fulfillmentFlowStep([item(0, 1_000_000)], { ...opts, documents: [doc(1), doc(2)] });
  assert.deepEqual([several.documentNumber, several.href, several.documents?.map((d) => d.number)], ["Awaiting delivery", undefined, ["DN-1", "DN-2"]]);
});

test("the last step of an invoice says its payment once, and delivery only when there are goods", () => {
  const step = (over: object = {}) => settlementFlowStep({ key: "s", label: "Payment & delivery", documentStatus: "posted", paymentStatus: "paid", goods: null, ...over });
  assert.deepEqual(step(), { key: "s", label: "Payment", documentNumber: "Paid", state: "completed" });
  // The word of the badge, whatever it is; a draft is unpaid.
  assert.deepEqual((["partially_paid", "overdue", "unpaid", null] as const).map((paymentStatus) => step({ paymentStatus })).map((s) => [s.documentNumber, s.statusLabel, s.state]),
    [["Partially paid", undefined, "pending"], ["Overdue", undefined, "pending"], ["Unpaid", undefined, "pending"], ["Unpaid", undefined, "pending"]]);
  const goods = step({ goods: { done: false, doneLabel: "Delivered" } });
  assert.deepEqual([goods.label, goods.documentNumber, goods.state], ["Payment & delivery", "Paid", "pending"]);
  assert.equal(step({ goods: { done: true, doneLabel: "Delivered" } }).documentNumber, "Paid & Delivered");
  assert.deepEqual([step({ documentStatus: "void", paymentStatus: null }).state], ["skipped"]);
});
