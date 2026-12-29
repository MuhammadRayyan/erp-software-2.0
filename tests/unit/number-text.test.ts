import assert from "node:assert/strict";
import test from "node:test";
import { z } from "zod";
import { cleanNumberText, ungroupNumber, wholeNumberText } from "../../src/lib/number-text";
import { configureZod } from "../../src/lib/plain-zod-messages";
import { parseMoneyToMinor } from "../../src/modules/accounting/calculations/money";
import { parsePositiveNumber } from "../../src/modules/documents/engine/order-invoicing-math";
import { parseCurrencyAmountToMinor } from "../../src/modules/currency/conversion";

test("a number is read the way people write and copy it", () => {
  const cases: [string, string][] = [
    ["8,665.25", "8665.25"], ["AED 8,665.25", "8665.25"], ["8 665.25", "8665.25"], ["8\u00a0665.25", "8665.25"], [" 1,234,567 ", "1234567"],
    ["-2,415.00", "-2415.00"], ["1,00,000.50", "100000.50"], ["\u0668\u0666\u0666\u0665\u066b\u0662\u0665", "8665.25"], ["\u22125", "-5"], ["12.5%", "12.5%"],
    // Not thousands: left alone, so the form refuses it.
    ["1,50", "1,50"], ["0,500", "0,500"], ["8,6", "8,6"], ["1.234,50", "1.234,50"], ["(50)", "(50)"], ["", ""], ["abc", ""],
  ];
  for (const [typed, read] of cases) assert.equal(cleanNumberText(typed), read, typed);
});

test("a whole number loses only a fraction of zeros; the rest stays for the form to refuse", () => {
  const cases: [string, string][] = [
    ["30", "30"], ["30 days", "30"], ["30.00", "30"], ["30.", "30"], ["1,500", "1500"], ["1,500.00", "1500"], ["\u0663\u0660", "30"], ["0.0", "0"], ["", ""],
    ["30.5", "30.5"], ["30.05", "30.05"], ["-5", "-5"], ["-5.0", "-5"], ["3,0", "3,0"], ["1.2.0", "1.2.0"], [".0", ".0"],
  ];
  for (const [typed, read] of cases) assert.equal(wholeNumberText(cleanNumberText(typed)), read, typed);
  // Key by key nothing is lost on the way.
  let value = "";
  for (const key of "30.00") value = cleanNumberText(value + key);
  assert.equal(value, "30.00");
  assert.equal(wholeNumberText(value), "30");
});

test("typing 1,500,000.75 key by key ends at the same number", () => {
  let value = "";
  for (const key of "1,500,000.75") value = cleanNumberText(value + key);
  assert.equal(value, "1500000.75");
});

test("the server reads thousands too, and never turns 1,50 into 150", () => {
  assert.equal(parseCurrencyAmountToMinor("8,665.25", 2), 866525);
  assert.equal(parseMoneyToMinor("60,000"), 6_000_000);
  assert.equal(parsePositiveNumber("5,000.00"), 5000);
  for (const text of ["1,50", "12 pcs", "1,2345", "0,500", ",500", "1500,000"]) {
    assert.throws(() => parseCurrencyAmountToMinor(text, 2), text);
    assert.equal(parsePositiveNumber(text), null, text);
  }
  assert.equal(ungroupNumber("1,500 pcs"), "1,500pcs");
});

test("a check without words of its own speaks plainly", () => {
  const before = { ...z.config() };
  configureZod();
  try {
    const say = (schema: z.ZodType, value: unknown) => schema.safeParse(value).error?.issues[0].message;
    assert.equal(say(z.string().max(100), "a".repeat(101)), "Use at most 100 characters");
    assert.equal(say(z.string().min(1), ""), "Fill in this field");
    assert.equal(say(z.coerce.number(), "x"), "Enter a number");
    assert.equal(say(z.coerce.number().int(), "30.5"), "Enter a whole number");
    assert.equal(say(z.coerce.number().int(), "1,50"), "Enter a number");
    assert.equal(say(z.number().max(365), 400), "Use 365 or less");
    assert.equal(say(z.number().min(0), -1), "Use 0 or more");
    assert.equal(say(z.email(), "a@"), "Enter a valid email address");
    assert.equal(say(z.enum(["a"]), "b"), "Choose one of the options");
    assert.equal(say(z.object({ name: z.string() }), {}), "Fill in this field");
    assert.equal(say(z.string().max(3, "Three at most"), "abcd"), "Three at most", "its own words win");
  } finally {
    z.config({ ...before, customError: before.customError });
  }
});
