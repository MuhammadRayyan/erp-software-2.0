import assert from "node:assert/strict";
import test from "node:test";
import { filterComboboxOptions, showsClearRow } from "../../src/components/ui/combobox";
import { formatMoney } from "../../src/core/format";
import { pdfTitle } from "../../src/modules/document-templates/layout/layout-html";

const options = (...labels: string[]) => labels.map((label) => ({ value: label, label }));
const labels = (list: { label: string }[]) => list.map(({ label }) => label);

test("a dropdown finds only what contains the typed words, names that begin with them first", () => {
  const customers = options("Oasis Logistics", "Bluewater Bay Property", "Coral Bay Hotels", "Al Safa Medical Centre", "Bay Towers", "Saffron Kitchens");
  assert.deepEqual(labels(filterComboboxOptions(customers, "safa")), ["Al Safa Medical Centre"]);
  assert.deepEqual(labels(filterComboboxOptions(customers, "bay")), ["Bay Towers", "Bluewater Bay Property", "Coral Bay Hotels"]);
  assert.deepEqual(filterComboboxOptions(options("Villa 15"), "villa 14"), []);
  // A description counts, after the names.
  assert.deepEqual(labels(filterComboboxOptions([{ value: "1", label: "Fees", description: "bank" }, ...options("Main bank")], "bank")), ["Main bank", "Fees"]);
});

test("the row that chooses nothing is found by its words, a request to choose never", () => {
  assert.ok(showsClearRow("No project", ""));
  assert.ok(showsClearRow("Select customer…", " "));
  assert.ok(showsClearRow("No project", "no pro"));
  assert.ok(showsClearRow("Service / free text", "free"));
  assert.ok(!showsClearRow("No project", "north"));
  for (const typed of ["se", "cu", "customer"]) assert.ok(!showsClearRow("Select customer…", typed), typed);
  assert.ok(!showsClearRow("Choose emirate", "em"));
});

test("a search keeps the headings of a grouped list together", () => {
  const grouped = [{ value: "a", label: "Rent received", group: "Income" }, { value: "b", label: "Office rent", group: "Costs" }, { value: "c", label: "Current rent", group: "Income" }];
  assert.deepEqual(filterComboboxOptions(grouped, "rent").map((option) => option.group), ["Income", "Income", "Costs"]);
});

test("zero has no sign, and a PDF has the name and number of its document", () => {
  assert.equal(formatMoney(-0, "AED"), formatMoney(0, "AED"));
  assert.equal(pdfTitle({ invoiceNumber: "INV-0049", customerName: "Palm Court" }, "TAX INVOICE"), "Tax invoice INV-0049");
  assert.equal(pdfTitle({ customerName: "Palm Court" }, "Statement of account"), "Statement of account Palm Court");
  assert.equal(pdfTitle({}, "VAT RETURN"), "VAT return");
});
