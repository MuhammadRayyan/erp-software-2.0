import assert from "node:assert/strict";
import test from "node:test";
import { guessMapping, mapCsvRows, mappingComplete, parseCsv, rememberedMapping, statementFingerprints } from "../../src/modules/banking/csv-import";
import { statementFileProblem } from "../../src/modules/banking/statement-file";

/** The file as the app reads it when nobody touches the columns. */
function read(text: string, currency = "AED", minorUnit = 2) {
  const table = parseCsv(text);
  const mapping = guessMapping(table);
  return { table, ...mapCsvRows(table, mapping, currency, minorUnit) };
}
const lines = (text: string) => read(text).rows.map((row) => [row.transactionDate, row.amountMinor]);

test("a bank's name, account and period above the table, in each separator", () => {
  for (const separator of [",", ";", "\t"]) {
    const file = [
      ["EXAMPLE BANK P.J.S.C."], ["Account number", "1015000000001"], ["Period", "01/12/2026", "31/12/2026"], [],
      ["Posting Date", "Value Date", "Narration", "Ref No", "Debit", "Credit", "Running Balance"],
      ["01/12/2026", "", "OPENING BALANCE", "", "", "", "1000.00"],
      ["03-Dec-2026", "04-Dec-2026", "POS CARREFOUR", "R1", "212.35", "", "787.65"],
      ["14/12/26", "14/12/26", "TT FROM CUSTOMER", "R2", "", "500.00", "1287.65"],
      ["", "", "Total", "", "212.35", "500.00", ""],
      ["This is a computer generated statement"],
    ].map((row) => row.join(separator)).join("\r\n");
    const { mapping, rows, leftOut, balance } = read(file);
    assert.deepEqual([mapping.date, mapping.valueDate, mapping.description, mapping.reference, mapping.amount, mapping.debit, mapping.credit, mapping.balance], ["Posting Date", "Value Date", "Narration", "Ref No", "", "Debit", "Credit", "Running Balance"]);
    assert.deepEqual(rows.map((row) => [row.transactionDate, row.valueDate, row.description, row.reference, row.amountMinor]), [
      ["2026-12-03", "2026-12-04", "POS CARREFOUR", "R1", -21235], ["2026-12-14", "2026-12-14", "TT FROM CUSTOMER", "R2", 50000],
    ]);
    assert.deepEqual(leftOut.map((row) => [row.row, row.reason, row.wrong]), [[6, "A balance, not a payment", false], [9, "No date", false], [10, "No date", false]]);
    assert.deepEqual(balance, { openingMinor: 100000, closingMinor: 128765 });
    assert.equal(rows.reduce((sum, row) => sum + row.amountMinor, 0), 128765 - 100000, "the lines are the last balance less the first");
  }
});

test("a column that says DR or CR gives the sign, whatever it is called", () => {
  const file = (direction: string, dr: string, cr: string) => `Transaction Date,Narration,Amount,${direction},Balance\n13/12/2026,POS CARREFOUR,212.35,${dr},787.65\n14/12/2026,SALARY REFUND,100.00,${cr},887.65\n`;
  for (const [direction, dr, cr] of [["Dr/Cr", "DR", "CR"], ["Type", "Debit", "Credit"], ["D/C", "D", "C"], ["Debit/Credit", "Dr.", "Cr."], ["Flag", "W", "D"]]) {
    assert.deepEqual(lines(file(direction, dr, cr)), [["2026-12-13", -21235], ["2026-12-14", 10000]], direction);
  }
  assert.deepEqual(lines("Date,Details,Amount\n13/12/2026,POS,212.35 DR\n14/12/2026,IN,AED 100.00CR\n"), [["2026-12-13", -21235], ["2026-12-14", 10000]]);
  // One word in every row says something only under a heading that means it.
  assert.equal(guessMapping(parseCsv("Date,Details,Amount,Status\n13/12/2026,POS,-5,C\n")).direction, "");
  assert.equal(guessMapping(parseCsv("Date,Details,Amount,Dr/Cr\n13/12/2026,POS,5,DR\n")).direction, "Dr/Cr");
  // A signed amount under "Debit/Credit" is just the amount.
  assert.deepEqual(lines("Date,Details,Debit/Credit\n13/12/2026,POS,-5\n14/12/2026,IN,7\n"), [["2026-12-13", -500], ["2026-12-14", 700]]);
  const { leftOut } = read("Date,Details,Amount,Dr/Cr\n13/12/2026,A,5,DR\n13/12/2026,B,5,CR\n13/12/2026,C,5,\n13/12/2026,D,-5,CR\n");
  assert.deepEqual(leftOut.map((row) => [row.row, row.wrong]), [[4, true], [5, true]]);
});

test("the balance column catches a wrong sign, in both orders of the file", () => {
  const rows = ["13/12/2026,Paid,212.35,787.65", "14/12/2026,Received,100.00,887.65", "15/12/2026,Paid,7.65,880.00"];
  for (const order of [rows, [...rows].reverse()]) {
    const { balance } = read(["Date,Description,Amount,Balance", ...order].join("\n"));
    assert.ok(balance && "row" in balance, "every amount is read as money in");
  }
  const signed = ["13/12/2026,Paid,-212.35,787.65", "14/12/2026,Received,100.00,887.65", "15/12/2026,Paid,-7.65,880.00"];
  for (const order of [signed, [...signed].reverse()]) {
    assert.deepEqual(read(["Date,Description,Amount,Balance", ...order].join("\n")).balance, { openingMinor: 100000, closingMinor: 88000 });
  }
  // All signs the wrong way round, a balance only at the end of a day, an overdrawn account, rows of one day in a strange order.
  const flipped = read("Date,Description,Amount,Balance\n13/12/2026,A,212.35,787.65\n14/12/2026,B,-100.00,887.65\n").balance;
  assert.deepEqual(flipped, { row: 3, fromMinor: 78765, amountMinor: -10000, toMinor: 88765 });
  assert.deepEqual(read("Date,Description,Amount,Balance\n13/12/2026,A,-10,90\n13/12/2026,B,-20,\n14/12/2026,C,5,75\n").balance, { openingMinor: 10000, closingMinor: 7500 });
  assert.deepEqual(read("Date,Description,Amount,Balance\n13/12/2026,A,-150,50.00 DR\n14/12/2026,B,20,30.00 DR\n").balance, { openingMinor: 10000, closingMinor: -3000 });
  assert.deepEqual(read("Date,Description,Amount,Balance\n13/12/2026,A,-10,90\n14/12/2026,B,-5,115\n14/12/2026,C,30,120\n15/12/2026,D,1,116\n").balance, { openingMinor: 10000, closingMinor: 11600 });
  // A row that can't be read is no reason to stop: it is shown. The sum isn't, for it would be wrong.
  const unreadable = read("Date,Description,Amount,Balance\n13/12/2026,A,-10,90\n14/12/2026,B,\"1.234,50\",1324.5\n15/12/2026,C,-4.50,1320\n");
  assert.equal(unreadable.balance, null);
  assert.deepEqual(unreadable.leftOut.map((row) => row.reason), ["Amount not understood: 1.234,50"]);
});

test("amounts and lines of nothing", () => {
  const { rows, leftOut } = read("Date,Description,Amount\n13/12/2026,A,AED -212.35\n13/12/2026,B,0.00\n13/12/2026,C,\n13/12/2026,D,\"(1,000.5)\"\n13/12/2026,E,USD 5\n13/12/2026,F,1.255\n13/12/2026,G,-\n13/12/2026,,3\n");
  assert.deepEqual(rows.map((row) => [row.description, row.amountMinor]), [["A", -21235], ["D", -100050], ["No description", 300]]);
  assert.deepEqual(leftOut.map((row) => [row.row, row.reason, row.wrong]), [
    [3, "Amount is 0", false], [4, "Amount is 0", false], [6, "Amount not understood: USD 5", true], [7, "Amount not understood: 1.255", true], [8, "Amount is 0", false],
  ]);
  assert.deepEqual(read("Date,Description,Amount\n13/12/2026,A,KWD 1.255\n", "KWD", 3).rows.map((row) => row.amountMinor), [1255], "in the account's own currency");
  assert.deepEqual(read("Date,Description,Amount\n13/12/2026,A,USD -5\n", "USD").rows.map((row) => row.amountMinor), [-500]);
  // Both columns hold 0.00, or a debit is written with a minus.
  assert.deepEqual(lines("Date,Description,Debit,Credit\n13/12/2026,A,5.00,0.00\n13/12/2026,B,-6.00,\n13/12/2026,C,0.00,7\n13/12/2026,D,1,1\n"), [["2026-12-13", -500], ["2026-12-13", -600], ["2026-12-13", 700]]);
});

test("day or month first: told from the dates, asked only when all could be both", () => {
  const file = (...dates: string[]) => ["Date,Description,Amount", ...dates.map((date) => `${date},x,1`)].join("\n");
  assert.deepEqual(lines(file("05/12/2026", "13/12/2026")).map(([date]) => date), ["2026-12-05", "2026-12-13"]);
  assert.deepEqual(lines(file("12/05/2026", "12/13/2026")).map(([date]) => date), ["2026-12-05", "2026-12-13"], "there is no month 13");
  assert.equal(read(file("05/12/2026", "13/12/2026")).dateQuestion, null);
  assert.equal(read(file("05/05/2026", "05-Dec-2026", "2026-12-05")).dateQuestion, null, "nothing to ask");
  const asked = parseCsv(file("05/12/2026", "06/12/2026"));
  assert.deepEqual(mapCsvRows(asked, guessMapping(asked)).dateQuestion, { text: "05/12/2026", dmy: "05 Dec 2026", mdy: "12 May 2026" });
  assert.deepEqual(mapCsvRows(asked, guessMapping(asked)).rows.map((row) => row.transactionDate), ["2026-12-05", "2026-12-06"], "the day first, as always, until somebody says otherwise");
  assert.deepEqual(mapCsvRows(asked, { ...guessMapping(asked), dateOrder: "mdy" }).rows.map((row) => row.transactionDate), ["2026-05-12", "2026-06-12"]);
  assert.deepEqual(lines(file("03/12/2026 14:22", "2026-12-14T09:00:00", "15/12/26 9:05 AM")).map(([date]) => date), ["2026-12-03", "2026-12-14", "2026-12-15"]);
});

test("headings nobody knows, no headings, two of a name, and files that are none", () => {
  const unknown = parseCsv("Tag,Wofür,Betrag\n13/12/2026,Miete,-5\n");
  assert.deepEqual(unknown.headers, ["Tag", "Wofür", "Betrag"]);
  assert.equal(mappingComplete(guessMapping(unknown)), false);
  assert.deepEqual(parseCsv("13/12/2026,Rent,-5\n14/12/2026,Sale,7\n").headers, ["Column 1", "Column 2", "Column 3"]);
  assert.equal(parseCsv("13/12/2026,Rent,-5\n14/12/2026,Sale,7\n").rows.length, 2, "the first row is a payment");
  assert.deepEqual(parseCsv("Date,Description,Amount,Date,,\n13/12/2026,Rent,-5,14/12/2026,,\n").headers, ["Date", "Description", "Amount", "Date (2)"]);
  assert.deepEqual(lines("التاريخ,البيان,مدين,دائن,الرصيد\n13/12/2026,إيجار,5,,95\n14/12/2026,بيع,,7,102\n"), [["2026-12-13", -500], ["2026-12-14", 700]]);
  assert.deepEqual(lines("Date,Description,Amount\n13/12/2026,A,1\nDate,Description,Amount\n14/12/2026,B,2\n"), [["2026-12-13", 100], ["2026-12-14", 200]], "a heading on every page");
  assert.throws(() => parseCsv(" \n"), /empty/);
  assert.throws(() => parseCsv("Date,Description,Amount\n"), /no payments/);
  for (const excel of ["PK\u0003\u0004\u0014\u0000", "\u00d0\u00cf\u0011\u00e0"]) assert.throws(() => parseCsv(excel), /Save the file as CSV in Excel first\./);
  assert.equal(statementFileProblem("December.XLSX", 5), "Save the file as CSV in Excel first.");
  assert.equal(statementFileProblem("statement.pdf", 5), "Choose a CSV file.");
  assert.equal(statementFileProblem("statement.csv", 5), undefined);
  assert.match(statementFileProblem("statement.csv", 3 * 1024 * 1024) ?? "", /2 MB/);
  assert.throws(() => mapCsvRows(unknown, { date: "Tag", description: "Wofür", amount: "Nope" }), /no column/);
  assert.throws(() => mapCsvRows(unknown, { date: "Tag", description: "Wofür" }), /money in and money out/);
});

test("equal lines are counted, and the same file gives the same fingerprints", () => {
  const { rows } = read("Date,Description,Amount\n13/12/2026,DARB TOLL,-4\n13/12/2026,DARB  toll,-4\n13/12/2026,DARB TOLL,-4\n13/12/2026,CASH,-500\n");
  const first = statementFingerprints("bank", rows, new Map());
  assert.equal(new Set(first).size, 4);
  assert.deepEqual(statementFingerprints("bank", rows, new Map(first.map((key, index) => [key, rows[index]]))), first);
  assert.notDeepEqual(statementFingerprints("other", rows, new Map()), first);
  // The bank gives a transfer and its fee one id. Whichever comes first, and also when only one was there before.
  const pair = read("Date,Description,Amount,Transaction ID\n13/12/2026,TRANSFER,-100,FT1\n13/12/2026,FEE,-1,FT1\n").rows;
  assert.ok(pair.every((row) => row.externalId === "FT1"));
  const keys = statementFingerprints("bank", pair, new Map());
  assert.equal(new Set(keys).size, 2);
  const stored = new Map(keys.map((key, index) => [key, pair[index]]));
  assert.deepEqual(statementFingerprints("bank", [...pair].reverse(), stored), [...keys].reverse());
  const [fee] = statementFingerprints("bank", [pair[1]], new Map());
  const both = statementFingerprints("bank", pair, new Map([[fee, pair[1]]]));
  assert.equal(both[1], fee, "the fee is known");
  assert.notEqual(both[0], fee, "the transfer is new");
});

test("a file with the columns of the last one is read as that was", () => {
  const table = parseCsv("Date,Description,Remarks,Amount,Dr/Cr\n05/12/2026,A,B,5,DR\n");
  const chosen = { ...guessMapping(table), description: "Remarks", direction: "", dateOrder: "mdy" as const };
  assert.deepEqual(rememberedMapping(table, [JSON.stringify({ ...chosen, headers: table.headers })]), chosen, "also what was set to Not used");
  assert.equal(rememberedMapping(table, [JSON.stringify({ ...chosen, headers: ["Date"] })]), null, "another file");
  // Imports from before the DR/CR column was known.
  const old = { date: "Date", valueDate: "", description: "Remarks", reference: "", amount: "Amount", debit: "", credit: "", externalId: "" };
  assert.deepEqual(rememberedMapping(table, [JSON.stringify(old)]), { ...guessMapping(table), description: "Remarks", direction: "Dr/Cr" });
  assert.equal(rememberedMapping(table, [JSON.stringify({ ...old, date: "Datum" })]), null);
});
