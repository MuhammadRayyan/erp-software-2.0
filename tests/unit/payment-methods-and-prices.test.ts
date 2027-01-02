import assert from "node:assert/strict";
import test from "node:test";
import { PAYMENT_MEANS_CODES } from "../../src/modules/einvoicing/domain/codelists";
import { PAYMENT_METHODS, paymentMethodOptions } from "../../src/modules/documents/payment-methods";
import { unitPriceSchema } from "../../src/core/validation/document-schemas";
import { someoneElseCan } from "../../src/core/permissions/module-access";
import { keepWord } from "../../src/lib/undo-words";

test("payment methods have everyday names over the codes the e-invoice sends, none lost", () => {
  assert.deepEqual(PAYMENT_METHODS.map((method) => method.name), ["Cash", "Bank transfer", "Cheque", "Bank draft", "Direct debit", "Credit card", "Debit card", "Online"]);
  const official = new Map(PAYMENT_MEANS_CODES.map((means) => [means.code as string, means.name as string]));
  assert.deepEqual(PAYMENT_METHODS.map(({ code }) => official.get(code)), ["In cash", "Credit transfer", "Cheque", "Banker's draft", "Direct debit", "Credit card", "Debit card", "Online payment service"]);
  assert.deepEqual([...official.keys()].filter((code) => !PAYMENT_METHODS.some((method) => method.code === code)), ["1"]);
});

test("'Not defined' is only offered where it was chosen", () => {
  assert.equal(paymentMethodOptions("30").some((option) => option.value === "1"), false);
  assert.equal(paymentMethodOptions("").length, 8);
  assert.deepEqual(paymentMethodOptions("1").at(-1), { value: "1", label: "Not defined" });
});

test("a price below zero says what to use instead", () => {
  const said = (value: string) => unitPriceSchema.safeParse(value).error?.issues[0].message;
  assert.equal(said("-500"), "For a deduction use Discount on total.");
  assert.equal(said("-0.50"), "For a deduction use Discount on total.");
  assert.equal(said("abc"), "Enter a valid amount");
  assert.equal(said(""), "Enter a valid amount");
  for (const fine of ["0", "0.00", "10.5", "1.2345"]) assert.equal(said(fine), undefined, fine);
});

test("who can finish a draft, and the button that keeps it", () => {
  assert.equal(someoneElseCan("sales", "Post invoice"), "Someone with the right to post in Sales & invoicing can post this.");
  assert.match(someoneElseCan("sales", "Issue quote"), /can issue this\.$/);
  assert.match(someoneElseCan("delivery-notes", "Post delivery note"), /^Someone with the right to post in .+ can post this\.$/);
  assert.deepEqual([keepWord("Cancel quote"), keepWord("Void"), keepWord("Delete draft")], ["Keep quote", "Keep it", "Keep it"]);
});
