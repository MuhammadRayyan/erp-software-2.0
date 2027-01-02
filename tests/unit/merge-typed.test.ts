import assert from "node:assert/strict";
import test from "node:test";
import { clashName, mergeTyped, type Keep } from "../../src/lib/merge-typed";

type Values = Record<string, unknown>;
/** The form after what was typed is put back, and the names of what both sides changed. */
const back = (base: Values, typed: Values, now: Values, keep?: Keep) => {
  const { values, clashes } = mergeTyped({ base, typed }, now, keep);
  return [values, clashes.map((clash) => clashName(clash))];
};
const line = (description: string, more: Values = {}) => ({ itemId: "", description, quantity: "1", unitPrice: "100.00", salesAccountId: "sales", taxCodeId: "tax", projectId: "", discountType: "none", discountValue: "0", customFields: {}, ...more });
const lines = (...rows: Values[]) => ({ lines: rows });

test("what only one side changed is kept from that side", () => {
  const base = { version: "1", phone: "04", city: "Dubai", lines: [line("A")] };
  assert.deepEqual(back(base, { ...base, phone: "05" }, { version: "2", phone: "04", city: "Sharjah", lines: [line("A", { unitPrice: "9" })] }), [{ version: "2", phone: "05", city: "Sharjah", lines: [line("A", { unitPrice: "9" })] }, []]);
  // An emptied field is a change too, and so is one the form has only now.
  assert.deepEqual(back({ phone: "04" }, { phone: "" }, { phone: "04" }), [{ phone: "" }, []]);
  assert.deepEqual(back({}, { phone: "" }, { phone: "04" }), [{ phone: "04" }, []]);
});

test("a field changed on both sides is named, and shows the new value until mine is asked for", () => {
  const [base, typed, now] = [{ phone: "04", city: "Dubai" }, { phone: "05", city: "Ajman" }, { phone: "06", city: "Ajman" }];
  assert.deepEqual(back(base, typed, now), [{ phone: "06", city: "Ajman" }, ["Phone"]]);
  assert.deepEqual(back(base, typed, now, "typed"), [{ phone: "05", city: "Ajman" }, ["Phone"]]);
  // The same amount, written differently, is no difference; a number with a nought in front is another text.
  assert.deepEqual(back({ amount: "1.00" }, { amount: "9.5" }, { amount: "9.50" }), [{ amount: "9.50" }, []]);
  assert.deepEqual(back({ code: "1" }, { code: "007" }, { code: "7" })[1], ["Code"]);
});

test("one changes the quantity of a line, the other its price: both stay", () => {
  const [base, typed, now] = [lines(line("Work", { unitPrice: "21400.00" })), lines(line("Work", { unitPrice: "21400.00", quantity: "9" })), lines(line("Work", { unitPrice: "777.00" }))];
  assert.deepEqual(back(base, typed, now), [lines(line("Work", { unitPrice: "777.00", quantity: "9" })), []]);
});

test("the same cell of a line changed on both sides is named with its line", () => {
  const typed = lines(line("A"), line("B", { unitPrice: "5", quantity: "2" }));
  const now = lines(line("A"), line("B", { unitPrice: "6" }));
  assert.deepEqual(back(lines(line("A"), line("B")), typed, now), [lines(line("A"), line("B", { unitPrice: "6", quantity: "2" })), ["Line 2 unit price"]]);
  assert.deepEqual(back(lines(line("A"), line("B")), typed, now, "typed")[0], typed);
});

test("lines added or taken out on one side, while the other changed another line", () => {
  const base = lines(line("A"), line("B"), line("C"));
  const priced = (row: Values) => ({ ...row, unitPrice: "7" });
  // Added here, changed there, and the other way round.
  assert.deepEqual(back(base, lines(line("A"), line("New"), line("B"), line("C")), lines(line("A"), line("B"), priced(line("C")))), [lines(line("A"), line("New"), line("B"), priced(line("C"))), []]);
  assert.deepEqual(back(base, lines(line("A"), line("B"), priced(line("C"))), lines(line("A"), line("New"), line("B"), line("C"))), [lines(line("A"), line("New"), line("B"), priced(line("C"))), []]);
  // Taken out here, changed there: another line.
  assert.deepEqual(back(base, lines(line("B"), line("C")), lines(line("A"), line("B"), priced(line("C")))), [lines(line("B"), priced(line("C"))), []]);
  assert.deepEqual(back(base, lines(line("A"), line("B"), priced(line("C"))), lines(line("B"), line("C"))), [lines(line("B"), priced(line("C"))), []]);
  // Both added one, both took out the same one.
  assert.deepEqual(back(base, lines(line("A"), line("B"), line("C"), line("Mine")), lines(line("A"), line("B"), line("C"), line("Theirs")))[0], lines(line("A"), line("B"), line("C"), line("Mine"), line("Theirs")));
  assert.deepEqual(back(base, lines(line("A"), line("C")), lines(line("A"), line("C"))), [lines(line("A"), line("C")), []]);
  // The same new line on both sides (two tabs of one person) is there once.
  assert.deepEqual(back(lines(line("A")), lines(line("A"), line("X"), line("Y")), lines(line("A"), line("X"))), [lines(line("A"), line("X"), line("Y")), []]);
});

test("a line taken out on one side and changed on the other is named", () => {
  const base = lines(line("A"), line("B"));
  const changed = line("B", { quantity: "4" });
  assert.deepEqual(back(base, lines(line("A")), lines(line("A"), changed)), [lines(line("A"), changed), ["Line 2"]]);
  assert.deepEqual(back(base, lines(line("A")), lines(line("A"), changed), "typed")[0], lines(line("A")));
  assert.deepEqual(back(base, lines(line("A"), changed), lines(line("A"))), [lines(line("A")), ["Line 2 (removed)"]]);
  assert.deepEqual(back(base, lines(line("A"), changed), lines(line("A")), "typed")[0], lines(line("A"), changed));
});

test("lines moved while typing keep the order typed and the other side's changes", () => {
  const base = lines(line("A"), line("B"), line("C"));
  assert.deepEqual(back(base, lines(line("C"), line("A"), line("B")), lines(line("A", { unitPrice: "7" }), line("B"), line("C"), line("D"))), [lines(line("C"), line("D"), line("A", { unitPrice: "7" }), line("B")), []]);
});

test("a line that is about something else now is never mixed", () => {
  const base = { payItems: [{ itemId: "basic", amount: "5000" }, { itemId: "housing", amount: "2000" }] };
  const typed = { payItems: [{ itemId: "transport", amount: "5000" }, { itemId: "housing", amount: "2500" }] };
  const now = { payItems: [{ itemId: "basic", amount: "6000" }, { itemId: "housing", amount: "2000" }] };
  assert.deepEqual(back(base, typed, now), [{ payItems: [{ itemId: "basic", amount: "6000" }, { itemId: "housing", amount: "2500" }] }, ["Pay item 1"]]);
});

test("values that belong together change together", () => {
  const discount = (discountType: string, discountValue: string) => lines(line("A", { discountType, discountValue }));
  assert.deepEqual(back(discount("percent", "10"), discount("amount", "10"), discount("percent", "15")), [discount("percent", "15"), ["Line 1 discount"]]);
  const journal = (debit: string, credit: string) => ({ lines: [{ accountId: "a", description: "", debit, credit, projectId: "" }] });
  assert.deepEqual(back(journal("5", ""), journal("", "5"), journal("8", "")), [journal("8", ""), ["Line 1 amount"]]);
  // "Find & recode" moved the line to another account meanwhile: the amount typed goes on top of it.
  assert.deepEqual(back(journal("5", ""), journal("6", ""), { lines: [{ ...journal("5", "").lines[0], accountId: "b" }] }), [{ lines: [{ ...journal("6", "").lines[0], accountId: "b" }] }, []]);
});

test("sections, ticks and amounts per document", () => {
  const text = (value: string) => ({ type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: value }] }] });
  const section = (id: string, title: string, body: string) => ({ id, kind: "text", title, body: text(body) });
  const sections = (...contentSections: Values[]) => ({ contentSections });
  assert.deepEqual(back(sections(section("1", "Scope", "a")), sections(section("1", "Scope", "mine")), sections(section("1", "Scope of work", "a"), section("2", "More", "b"))), [sections(section("1", "Scope of work", "mine"), section("2", "More", "b")), []]);
  assert.deepEqual(back(sections(section("1", "Scope", "a")), sections(section("1", "Scope", "mine")), sections(section("1", "Scope", "theirs"))), [sections(section("1", "Scope", "theirs")), ["Section 1 text"]]);
  assert.deepEqual(back({ ticked: ["a", "b"] }, { ticked: ["b", "c"] }, { ticked: ["a", "b", "d"] }), [{ ticked: ["b", "d", "c"] }, []]);
  const id = (digit: string) => `${digit.repeat(8)}-1111-4111-8111-111111111111`;
  assert.deepEqual(back({ allocations: { [id("1")]: "5", [id("2")]: "5" } }, { allocations: { [id("1")]: "6", [id("2")]: "7" } }, { allocations: { [id("1")]: "5", [id("2")]: "8" } }), [{ allocations: { [id("1")]: "6", [id("2")]: "8" } }, ["Amounts per document"]]);
  assert.deepEqual(back({ [`beside:${id("1")}`]: "" }, { [`beside:${id("1")}`]: "a" }, { [`beside:${id("1")}`]: "b" })[1], ["Custom field"]);
});

test("another currency takes the rate there is now; the business's own has none", () => {
  const rate = (currencyCode: string, exchangeRateToBase: string, exchangeRateSource: string) => ({ currencyCode, exchangeRateToBase, exchangeRateSource });
  assert.deepEqual(back(rate("AED", "1", "Base"), rate("USD", "3.6", "Manual"), rate("AED", "1", "Base")), [rate("USD", "", ""), []]);
  assert.deepEqual(back(rate("USD", "3.6", "Manual"), rate("AED", "1", "Base"), rate("USD", "3.7", "CBUAE")), [rate("AED", "1", "Base"), []]);
  assert.deepEqual(back(rate("AED", "1", "Base"), rate("USD", "3.6", "Manual"), rate("EUR", "4", "Manual")), [rate("EUR", "4", "Manual"), ["Currency"]]);
  assert.deepEqual(back(rate("AED", "1", "Base"), rate("USD", "3.6", "Manual"), rate("EUR", "4", "Manual"), "typed")[0], rate("USD", "", ""));
});

test("a rate somebody typed is kept like any other field", () => {
  const usd = (exchangeRateToBase: string, exchangeRateSource: string) => ({ currencyCode: "USD", exchangeRateToBase, exchangeRateSource });
  const [bank, typed] = [usd("3.6725", "CBUAE"), usd("3.7", "Typed")];
  assert.deepEqual(back(bank, typed, bank), [typed, []]);
  assert.deepEqual(back({ currencyCode: "AED", exchangeRateToBase: "1", exchangeRateSource: "Base" }, typed, { currencyCode: "AED", exchangeRateToBase: "1", exchangeRateSource: "Base" }), [typed, []]);
  // Somebody else typed another one meanwhile: named, not dropped.
  assert.deepEqual(back(bank, typed, usd("3.8", "Typed")), [usd("3.8", "Typed"), ["Rate"]]);
  assert.deepEqual(back(bank, typed, usd("3.8", "Typed"), "typed"), [typed, ["Rate"]]);
  assert.deepEqual(back(bank, typed, usd("3.7", "Typed")), [usd("3.7", "Typed"), []]);
});

test("a new form keeps what was typed when it opens with other values the next day", () => {
  assert.deepEqual(back({ date: "2026-12-28", number: "INV-1" }, { date: "2026-12-01", number: "INV-1" }, { date: "2026-12-29", number: "INV-2" }, "typed")[0], { date: "2026-12-01", number: "INV-2" });
});
