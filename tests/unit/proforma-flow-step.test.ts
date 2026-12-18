import test from "node:test";
import assert from "node:assert/strict";
import { proformaFlowStep, withStepBefore } from "../../src/components/documents/flow-steps";
import type { FlowStep } from "../../src/components/documents/document-flow-stepper";

const money = (minor: number, currency: string) => `${currency} ${(minor / 100).toFixed(2)}`;
const steps: FlowStep[] = [
  { key: "quote", label: "Sales quote", state: "completed" },
  { key: "order", label: "Sales order", state: "current" },
  { key: "invoice", label: "Sales invoice", state: "pending" },
];

test("no pro formas: the flow is unchanged", () => {
  assert.equal(proformaFlowStep([], "sales", "b1", money), null);
  assert.deepEqual(withStepBefore(steps, "invoice", null), steps);
});

test("one pro forma sits between the order and the invoice, linked to it", () => {
  const step = proformaFlowStep([{ id: "p1", proforma_number: "PI-1", document_status: "sent", request_total_minor: 50_000, currency_code: "AED" }], "sales", "b1", money);
  assert.ok(step);
  assert.deepEqual(withStepBefore(steps, "invoice", step).map((s) => s.key), ["quote", "order", "proforma", "invoice"]);
  assert.equal(step.href, "/b/b1/sales/proformas/p1");
  assert.equal(step.documentNumber, "PI-1");
  assert.equal(step.state, "completed");
});

test("several pro formas list in a menu; drafts alone stay pending; purchases use their own path", () => {
  const step = proformaFlowStep(
    [
      { id: "p1", proforma_number: "SPI-1", document_status: "draft", request_total_minor: 100, currency_code: "AED" },
      { id: "p2", proforma_number: "SPI-2", document_status: "draft", request_total_minor: 200, currency_code: "USD" },
    ],
    "purchases",
    "b1",
    money,
  )!;
  assert.equal(step.state, "pending");
  assert.equal(step.documentNumber, "2 Pro formas");
  assert.deepEqual(step.documents?.map((d) => [d.href, d.amount]), [["/b/b1/purchases/proformas/p1", "AED 1.00"], ["/b/b1/purchases/proformas/p2", "USD 2.00"]]);
  assert.equal(step.label, "Supplier pro forma");
});

test("no invoice step: the pro forma goes last", () => {
  const step = proformaFlowStep([{ id: "p1", proforma_number: "PI-1", document_status: "sent", request_total_minor: 1, currency_code: "AED" }], "sales", "b1", money);
  assert.deepEqual(withStepBefore(steps.slice(0, 2), "invoice", step).map((s) => s.key), ["quote", "order", "proforma"]);
});
