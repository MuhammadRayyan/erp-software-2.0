import assert from "node:assert/strict";
import test from "node:test";
import { decodeCsv, formatCsv, parseCsvAmount, parseCsvDate, parseCsvRecords } from "../../src/lib/csv-utils";
import { memoLookup, withLookupMemo } from "../../src/core/db/lookup-memo";
import { matchHeadings } from "../../src/modules/csv-import/import-definitions";
import { mapCsvRows, parseCsv } from "../../src/modules/banking/csv-import";

const cells = (text: string) => parseCsvRecords(text).map((record) => record.cells);

test("records: delimiters, quotes, line breaks inside values and empty lines", () => {
  assert.deepEqual(cells("a,b\n1,2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(cells("a;b\r\n1,5;2\r\n"), [["a", "b"], ["1,5", "2"]]);
  assert.deepEqual(cells("a\tb\r1\t2"), [["a", "b"], ["1", "2"]]);
  assert.deepEqual(cells('"Name, full";Email\nAli;a@b.ae'), [["Name, full", "Email"], ["Ali", "a@b.ae"]], "commas inside quotes don't choose the delimiter");
  assert.deepEqual(cells('a,b\n"x ""y""\nz", 2 \n'), [["a", "b"], ['x "y"\nz', "2"]]);
  assert.deepEqual(cells('name,size\nPipe 5",10'), [["name", "size"], ['Pipe 5"', "10"]], "an inch mark is text");
  assert.deepEqual(cells("\uFEFFa,b\n1"), [["a", "b"], ["1"]]);
  assert.throws(() => cells('a,b\n"x,1\ny,2'), /never closed/);
  assert.deepEqual(cells(""), []);
  // Row numbers are the spreadsheet's: empty lines count, a line break in a value doesn't.
  assert.deepEqual(parseCsvRecords('a,b\n\n"x\ny",1\n,,\nz,2').map((record) => record.row), [1, 3, 5]);
});

test("what the app exports reads back the same", () => {
  const rows = [["=1+1", "O'Neil", "+971 4"], ['say "hi"', "a,b", "x\ny"]];
  assert.deepEqual(cells(formatCsv(rows)).map((row) => row.map((cell) => cell.replace(/^'/, ""))), rows);
});

test("file encodings: UTF-8, with BOM, Windows-1252 and Excel's Unicode text", () => {
  assert.equal(decodeCsv(new TextEncoder().encode("Café شركة")), "Café شركة");
  assert.equal(decodeCsv(new Uint8Array([0xef, 0xbb, 0xbf, 0x61])), "a");
  assert.equal(decodeCsv(new Uint8Array([0x43, 0x61, 0x66, 0xe9, 0x20, 0x80])), "Café €");
  assert.equal(decodeCsv(new Uint8Array([0xff, 0xfe, 0x61, 0x00, 0x09, 0x00])), "a\t");
});

test("amounts", () => {
  const read: Record<string, string | null> = {
    "1,234.50": "1234.5", "AED 1,234.50": "1234.5", "1234.50 AED": "1234.5", "Dhs. 20": "20", "(500)": "-500", "(AED 1,000.25)": "-1000.25", "AED -5": "-5", "-AED 5": "-5",
    "500-": "-500", "\u2212 7": "-7", "12,34,567.89": "1234567.89", "1\u00a0000": "1000", "0.00": "0", "(0)": "0", "007": "7", ".5": "0.5", "100.0000": "100", "+3": "3", "د.إ 9": "9",
    "1.234,50": null, "1234,50": null, "12,5": null, "1,23": null, "USD 5": null, "abc": null, "": null, "-": null, "1.2.3": null, "(-5)": null, "-5-": null, "1.5E+3": null, "5.": null,
  };
  for (const [text, value] of Object.entries(read)) assert.equal(parseCsvAmount(text, "AED"), value, text);
  assert.equal(parseCsvAmount("KWD 1.250", "KWD"), "1.25");
  assert.equal(parseCsvAmount("AED 5"), null, "no currency expected");
});

test("dates are day first or ISO", () => {
  assert.equal(parseCsvDate("31/12/2026"), "2026-12-31");
  assert.equal(parseCsvDate("1.2.2026"), "2026-02-01");
  assert.equal(parseCsvDate("2026-02-28"), "2026-02-28");
  assert.equal(parseCsvDate("2026/2/8"), "2026-02-08");
  for (const month of ["03-Dec-2026", "3 Dec 2026", "03 December 2026", "Dec 3, 2026", "03DEC2026", "3-dec-2026"]) assert.equal(parseCsvDate(month), "2026-12-03", month);
  // "26" may be a year of birth: only who knows that it can't be reads it.
  for (const wrong of ["12/31/2026", "30/02/2026", "2026-02-30", "31/12/26", "03-Dec-26", "30-Feb-2026", "3 Foo 2026", "46000", "", "Total"]) assert.equal(parseCsvDate(wrong), null, wrong);
  for (const [text, date] of [["31/12/26", "2026-12-31"], ["03-Dec-26", "2026-12-03"], ["03DEC26", "2026-12-03"]]) assert.equal(parseCsvDate(text, { shortYear: true }), date, text);
  assert.equal(parseCsvDate("12/31/2026", { monthFirst: true }), "2026-12-31");
});

test("headings match whatever their case and punctuation, each column once", () => {
  const named = (type: Parameters<typeof matchHeadings>[0], headings: string[]) => Object.fromEntries(Object.entries(matchHeadings(type, headings)).map(([key, index]) => [key, headings[index]]));
  assert.deepEqual(named("customers", ["Display Name", "Company Name", "EmailID", "Billing Address", "Billing Street2", "Billing State", "Billing Country", "Billing Code", "Payment Terms", "Colour"]), {
    name: "Display Name", email: "EmailID", addressLine1: "Billing Address", addressLine2: "Billing Street2", countrySubdivision: "Billing State", countryCode: "Billing Country", postalCode: "Billing Code", paymentTermsDays: "Payment Terms",
  });
  assert.deepEqual(named("inventory_items", ["ITEM_CODE", "Item Name", "UnitName", "Rate", "Purchase Rate", "Qty on hand", "Average cost"]), {
    sku: "ITEM_CODE", name: "Item Name", unitId: "UnitName", salesPrice: "Rate", purchasePrice: "Purchase Rate", openingQuantity: "Qty on hand", openingUnitCost: "Average cost",
  });
  assert.deepEqual(named("suppliers", ["Vendor Name", "Colour"]), { name: "Vendor Name" });
  assert.deepEqual(named("opening_balances", ["Account Name", "Debit", "Credit", "Balance"]), { account: "Account Name", debit: "Debit", credit: "Credit" }, "the balance repeats them");
  assert.deepEqual(named("opening_balances", ["Account", "Balance"]), { account: "Account", amount: "Balance" });
});

test("bank statements read through the same parser", () => {
  const table = parseCsv('\uFEFFDate;Details;Amount\n01/12/2026;"Rent; December";(1,500.00)\n\n2026-12-02;Sale;20\n30/02/2026;x;1\n');
  const { rows, leftOut } = mapCsvRows(table, { date: "Date", description: "Details", amount: "Amount" });
  assert.deepEqual(rows.map((row) => [row.row, row.transactionDate, row.description, row.amountMinor]), [[2, "2026-12-01", "Rent; December", -150000], [4, "2026-12-02", "Sale", 2000]]);
  assert.deepEqual(leftOut, [{ row: 5, text: "30/02/2026 · x · 1", reason: "Date not understood: 30/02/2026", wrong: true }]);
});

test("lookups are remembered only inside withLookupMemo, and never a refusal", () => {
  let calls = 0;
  let allowed = true;
  const access = memoLookup("test", (user: string) => { calls += 1; if (!allowed) throw new Error("DENIED"); return user; });
  access("a"); access("a");
  assert.equal(calls, 2);
  withLookupMemo(() => { access("a"); access("a"); withLookupMemo(() => access("a")); access("b"); });
  assert.equal(calls, 4, "once for each user");
  allowed = false;
  assert.throws(() => access("a"), /DENIED/);
  assert.throws(() => withLookupMemo(() => access("a")), /DENIED/);
  allowed = true;
  assert.equal(withLookupMemo(() => access("a")), "a", "a throw ends the memo");
});
