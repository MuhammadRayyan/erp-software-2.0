import assert from "node:assert/strict";
import test from "node:test";

const { fulfillmentFlowStep } = await import("../../src/components/documents/flow-steps");

const opts = { key: "fulfillment", label: "Fulfillment", kind: "delivery" as const, inventoryEnabled: true };
const service = { itemId: null, receivedMicros: 0, remainingMicros: 0 };
const item = (received: number, remaining: number) => ({ itemId: "item-1", receivedMicros: received, remainingMicros: remaining });

test("an order with only description lines has nothing to deliver, not 'Delivered'", () => {
  const step = fulfillmentFlowStep([service], opts);
  assert.equal(step.state, "skipped");
  assert.equal(step.documentNumber, "Not required");
});

test("with inventory off the step is skipped", () => {
  assert.equal(fulfillmentFlowStep([item(0, 1_000_000)], { ...opts, inventoryEnabled: false }).state, "skipped");
});

test("item lines drive awaiting, partial and complete", () => {
  assert.equal(fulfillmentFlowStep([item(0, 1_000_000), service], opts).documentNumber, "Awaiting delivery");
  const partial = fulfillmentFlowStep([item(500_000, 500_000)], opts);
  assert.deepEqual([partial.documentNumber, partial.state], ["Partially delivered", "pending"]);
  const done = fulfillmentFlowStep([item(1_000_000, 0), service], opts);
  assert.deepEqual([done.documentNumber, done.state], ["Delivered", "completed"]);
  assert.equal(fulfillmentFlowStep([item(1_000_000, 0)], { ...opts, kind: "receipt" }).documentNumber, "Received");
});
