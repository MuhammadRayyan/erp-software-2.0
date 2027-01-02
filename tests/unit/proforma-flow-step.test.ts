import test from "node:test";
import assert from "node:assert/strict";
import { proformaFlowStep } from "../../src/components/documents/flow-steps";

const money = (minor: number, currency: string) => `${currency} ${(minor / 100).toFixed(2)}`;
test("no pro formas: no step", () => {
  assert.equal(proformaFlowStep([], "sales", "b1", money), null);
});

test("one pro forma is linked", () => {
  const step = proformaFlowStep([{ id: "p1", proforma_number: "PI-1", document_status: "sent", request_total_minor: 50_000, currency_code: "AED" }], "sales", "b1", money);
  assert.ok(step);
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
  assert.equal(step.documentNumber, "2 pro formas");
  assert.deepEqual(step.documents?.map((d) => [d.href, d.amount]), [["/b/b1/purchases/proformas/p1", "AED 1.00"], ["/b/b1/purchases/proformas/p2", "USD 2.00"]]);
  assert.equal(step.label, "Supplier pro forma");
});
