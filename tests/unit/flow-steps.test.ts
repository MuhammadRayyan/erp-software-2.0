import assert from "node:assert/strict";
import test from "node:test";

const { fulfillmentFlowStep, goodsFlowStep, linkedDocumentsFlowStep, madeFromStep, paymentFlowStep, proformaFlowStep } = await import("../../src/components/documents/flow-steps");

const service = { itemId: null, receivedMicros: 0, remainingMicros: 0 };
const item = (received: number, remaining: number) => ({ itemId: "item-1", receivedMicros: received, remainingMicros: remaining });
const note = (n: number, status = "posted") => ({ id: `d${n}`, number: `DN-${n}`, href: `/dn/${n}`, status });
const goods = (lines: Parameters<typeof fulfillmentFlowStep>[0], documents = [note(1)], more: object = {}) => fulfillmentFlowStep(lines, { kind: "delivery", documents, ...more });

test("goods are a step once there is a delivery note, not while they only wait", () => {
  assert.equal(goods([item(0, 1_000_000)], []), null);
  assert.equal(goods([service], []), null);
  assert.equal(goods([item(0, 1_000_000)], [note(1, "void")]), null, "a void note delivers nothing");
});

test("one word says how far the goods are", () => {
  const said = (...args: Parameters<typeof goods>) => { const step = goods(...args)!; return [step.documentNumber, step.statusLabel, step.state]; };
  assert.deepEqual(said([item(0, 1_000_000)], [note(1, "draft")]), ["DN-1", "Draft", "pending"]);
  assert.deepEqual(said([item(500_000, 500_000)]), ["DN-1", "Partially delivered", "pending"]);
  assert.deepEqual(said([item(1_000_000, 0), service]), ["DN-1", "Delivered", "completed"]);
  assert.deepEqual(said([service]), ["DN-1", "Delivered", "completed"], "free text follows its documents");
  assert.deepEqual(said([item(1_000_000, 0)], [note(1)], { surplusMicros: 200_000 }), ["DN-1", "Over-delivered", "completed"]);
  assert.deepEqual(said([item(0, 1_000_000)], [note(1)], { kind: "receipt", surplusMicros: 1 }), ["DN-1", "Over-received", "pending"]);
  assert.deepEqual(said([item(1_000_000, 0)], [note(1)], { kind: "receipt" }), ["DN-1", "Received", "completed"]);
});

test("a quote doesn't claim that everything is delivered", () => {
  assert.equal(goodsFlowStep([note(1)], { kind: "delivery", complete: null })!.statusLabel, undefined);
  assert.equal(goodsFlowStep([note(1, "draft")], { kind: "delivery", complete: null })!.statusLabel, "Draft");
});

test("one document opens directly, several open a list", () => {
  const one = goods([item(500_000, 500_000)])!;
  assert.deepEqual([one.href, one.documents], ["/dn/1", undefined]);
  const several = goods([item(500_000, 500_000)], [note(1), note(2, "draft")])!;
  assert.deepEqual([several.documentNumber, several.href, several.documents?.map((d) => d.number)], ["2 delivery notes", undefined, ["DN-1", "DN-2"]]);
});

test("several documents show the status they share, else how many are drafts", () => {
  const said = (...statuses: string[]) => {
    const step = linkedDocumentsFlowStep(statuses.map((status, n) => ({ id: `${n}`, number: `INV-${n}`, href: `/${n}`, status })), { key: "invoice", label: "Sales invoice", many: "invoices" });
    return step && [step.documentNumber, step.statusLabel, step.state];
  };
  assert.equal(said(), null);
  assert.deepEqual(said("unpaid"), ["INV-0", "unpaid", "completed"]);
  assert.deepEqual(said("draft"), ["INV-0", "draft", "pending"]);
  assert.deepEqual(said("paid", "paid"), ["2 invoices", "paid", "completed"]);
  assert.deepEqual(said("unpaid", "draft"), ["2 invoices", "1 draft", "pending"]);
  assert.deepEqual(said("paid", "draft", "draft"), ["3 invoices", "2 drafts", "pending"]);
  assert.deepEqual(said("paid", "unpaid"), ["2 invoices", undefined, "completed"]);
  assert.deepEqual(said("credited", "unpaid"), ["2 invoices", "unpaid", "completed"], "the corrected copy stands for the cancelled one");
  assert.deepEqual(said("void"), ["INV-0", "void", "completed"]);
});

test("payment is a step once money came, with the word of the badge", () => {
  const words = { label: "Receipt", many: "receipts" };
  assert.equal(paymentFlowStep([], { ...words, paymentStatus: "unpaid" }), null);
  const step = paymentFlowStep([{ id: "r", number: "REC-1", href: "/r" }], { ...words, paymentStatus: "partially_paid" })!;
  assert.deepEqual([step.documentNumber, step.href, step.statusLabel, step.state], ["REC-1", "/r", "partially_paid", "pending"]);
  assert.equal(paymentFlowStep([{ id: "r", number: "REC-1", href: "/r" }], { ...words, paymentStatus: "paid" })!.state, "completed");
});

test("a supplier's pro forma is Recorded on the strip as in the table; what a document isn't made from is no step", () => {
  const row = { id: "p", proforma_number: "PPF-1", document_status: "sent", request_total_minor: 100, currency_code: "AED" };
  const label = (side: "sales" | "purchases") => proformaFlowStep([row], side, "b", String)!.statusLabel;
  assert.deepEqual([label("purchases"), label("sales")], ["Recorded", "sent"]);
  assert.equal(madeFromStep("quote", "Sales quote", null), null);
});
