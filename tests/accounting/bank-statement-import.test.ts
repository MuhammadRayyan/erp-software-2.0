import assert from "node:assert/strict";
import { createHash, randomUUID } from "node:crypto";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-statement-import-")),
  BETTER_AUTH_SECRET: "statement-import-regression-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const statements = await import("../../src/modules/banking/statement-service");
const matching = await import("../../src/modules/banking/matching-service");
const rules = await import("../../src/modules/banking/bank-rule-service");
const { ruleRunMessage } = await import("../../src/modules/banking/bank-rule-message");
const { completeReconciliation, getReconciliationSnapshot, startReconciliation } = await import("../../src/modules/banking/reconciliation-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { deleteUnusedRecords } = await import("../../src/modules/shared/delete-unused-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 ORDER BY name LIMIT 1");
const noVat = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' AND direction = 'both' LIMIT 1");

const newBank = (name: string, currencyCode = "AED") => saveBankAccount(b, u, { name, currencyCode } as never) as unknown as string;
const HEAD = "Date,Description,Amount";
const columns = { date: "Date", description: "Description", amount: "Amount" };
const importRows = (bank: string, rows: string[], name = "statement.csv") => statements.importBankStatement(b, u, bank, name, [HEAD, ...rows].join("\n"), columns);
const linesOf = (bank: string) => statements.listStatementLines(b, u, bank);
const lineOf = (bank: string, description: string) => linesOf(bank).find((line) => line.description === description)!;
const journals = () => pluck<number>("SELECT COUNT(*) FROM journal_entries");
function pay(bank: string, date: string, amount: string, description: string, statementLineId = "", type: "money_in" | "money_out" = "money_out", intent: "post" | "draft" = "post") {
  return saveBankTransaction(b, u, {
    bankAccountId: bank, date, type, reference: "", description, statementLineId,
    lines: [{ accountId: expense, taxCodeId: noVat, projectId: "", description, amount }],
  }, intent);
}
const numberOf = (id: string) => pluck<string>("SELECT transaction_number FROM bank_transactions WHERE id = ?", id);

test("equal payments of one day are lines of their own, and the same file twice adds nothing", () => {
  const bank = newBank("Equal payments");
  const toll = "2026-12-07,DARB TOLL,-4.00";
  const cash = "2026-12-07,CASH WDL ATM,-500.00";
  const rows = [toll, cash, toll, "2026-12-08,SALE,1000.00", toll, cash];
  assert.deepEqual([importRows(bank, rows).importedCount, importRows(bank, rows).importedCount], [6, 0]);
  assert.equal(pluck("SELECT SUM(amount_minor) FROM bank_statement_lines WHERE bank_account_id = ?", bank), 100000 - 3 * 400 - 2 * 50000);
  // A longer file of the same days brings only what is new; sorted the other way too.
  const longer = importRows(bank, [...rows, toll, "2026-12-09,FEE,-1.00"].reverse());
  assert.deepEqual([longer.importedCount, longer.duplicateCount], [2, 6]);
  assert.match(pluck("SELECT summary FROM activity_logs WHERE entity_type = 'bank_statement' ORDER BY rowid DESC LIMIT 1"), /2 lines, 6 already there$/);
});

test("a file imported before this rule, imported again, adds nothing", () => {
  const bank = newBank("Imported long ago");
  const importId = randomUUID();
  const now = "2026-11-30T08:00:00.000Z";
  // Exactly what the first version stored: its mapping and its fingerprint, with the second equal line dropped.
  sqlite.prepare("INSERT INTO bank_statement_imports VALUES (?, ?, 'november.csv', 4, 3, 1, ?, 'completed', ?, ?)").run(importId, bank,
    JSON.stringify({ date: "Date", valueDate: "", description: "Remarks", reference: "Cheque", amount: "Amount", debit: "", credit: "", externalId: "" }), u, now);
  const insert = sqlite.prepare("INSERT INTO bank_statement_lines VALUES (?, ?, ?, ?, NULL, ?, ?, ?, NULL, ?, 'unmatched', NULL, NULL, ?)");
  for (const [date, description, reference, amount] of [["2026-11-02", "Rent  Office", "000123", -450000], ["2026-11-03", "SALE", null, 105000], ["2026-11-04", "TOLL", null, -400]] as const) {
    const fingerprint = createHash("sha256").update([bank, date, String(amount), description.toLowerCase().replace(/\s+/g, " ").trim(), reference?.toLowerCase() ?? ""].join("\u001f")).digest("hex");
    insert.run(randomUUID(), importId, bank, date, description, reference, amount, fingerprint, now);
  }
  const file = (...more: string[]) => ["Date,Description,Remarks,Cheque,Amount", "02/11/2026,DR,Rent  Office,000123,\"-4,500.00\"", "03/11/2026,CR,SALE,,1050", "04/11/2026,DR,TOLL,,-4", ...more].join("\n");
  const preview = statements.previewBankStatement(b, u, bank, "november.csv", file());
  assert.equal(preview.mapping.description, "Remarks", "the columns chosen by hand then");
  assert.deepEqual([preview.newCount, preview.leftOutCount, preview.leftOut[0].reason], [0, 3, "Already imported"]);
  assert.equal(statements.importBankStatement(b, u, bank, "november.csv", file(), preview.mapping).importedCount, 0);
  // The equal line that was lost then comes in now.
  const again = statements.importBankStatement(b, u, bank, "november.csv", file("04/11/2026,DR,TOLL,,-4"), preview.mapping);
  assert.deepEqual([again.importedCount, again.duplicateCount], [1, 3]);
});

test("the preview says what goes in and what doesn't, and writes nothing; the sum is the difference of the balances", () => {
  const bank = newBank("Preview");
  const file = [
    "EXAMPLE BANK", "Account,1015", "Transaction Date,Narration,Amount,Dr/Cr,Balance",
    "01-Dec-2026,OPENING BALANCE,0.00,CR,1000.00", "03-Dec-2026,POS CARREFOUR,212.35,DR,787.65", "04-Dec-2026,POS CARREFOUR,212.35,DR,575.30",
    "05-Dec-2026,TT IN,\"1,000.00\",CR,\"1,575.30\"", "Closing balance,,,,\"1,575.30\"",
  ].join("\n");
  const before = [journals(), pluck<number>("SELECT COUNT(*) FROM bank_statement_lines"), pluck<number>("SELECT COUNT(*) FROM activity_logs")];
  const preview = statements.previewBankStatement(b, u, bank, "december.csv", file);
  assert.deepEqual([journals(), pluck<number>("SELECT COUNT(*) FROM bank_statement_lines"), pluck<number>("SELECT COUNT(*) FROM activity_logs")], before);
  assert.deepEqual([preview.newCount, preview.moneyInMinor, preview.moneyOutMinor, preview.problem], [3, 100000, 42470, null]);
  assert.deepEqual(preview.leftOut.map((row) => row.reason), ["A balance, not a payment", "No date"]);
  assert.deepEqual(preview.balance, { openingMinor: 100000, closingMinor: 157530 });
  const result = statements.importBankStatement(b, u, bank, "december.csv", file, preview.mapping);
  assert.deepEqual([result.importedCount, result.duplicateCount, result.leftOutCount], [3, 0, 2]);
  assert.equal(pluck("SELECT SUM(amount_minor) FROM bank_statement_lines WHERE bank_account_id = ?", bank), 157530 - 100000);
  assert.equal(journals(), before[0], "a statement is what the bank says, not an entry");
});

test("an import that contradicts its balance is refused whole", () => {
  const bank = newBank("Contradiction");
  const file = "Date,Description,Amount,Balance\n2026-12-03,A,212.35,787.65\n2026-12-04,B,10.00,777.65\n";
  assert.throws(() => statements.importBankStatement(b, u, bank, "x.csv", file, { ...columns, balance: "Balance" }), /^Error: Row 3 doesn’t fit the balance: AED.787\.65 and AED.10\.00 don’t make AED.777\.65\. Check the columns\./);
  assert.match(statements.previewBankStatement(b, u, bank, "x.csv", file).problem ?? "", /Row 3 doesn’t fit/);
  assert.deepEqual([linesOf(bank).length, statements.listStatementImports(b, u, bank).length], [0, 0]);
  assert.throws(() => importRows(bank, ["Total,,5"]), /There are no payments in this file\./);
  assert.throws(() => importRows(bank, ["2026-12-03,A,0.00"]), /no payments/);
  assert.throws(() => statements.importBankStatement(b, u, bank, "x.xlsx", file, columns), /Save the file as CSV in Excel first\./);
});

test("a match is proposed only close in date, with who and when; the rest can still be found", () => {
  const bank = newBank("Dates");
  const old = pay(bank, "2026-01-18", "4410.00", "Rent January", "", "money_in");
  importRows(bank, ["2026-12-29,TT FROM NEW CUSTOMER,4410.00"]);
  const [far, ...none] = matching.suggestMatches(b, u, lineOf(bank, "TT FROM NEW CUSTOMER").id);
  assert.deepEqual([far.sourceId, far.near, far.date, far.description, none.length], [old, false, "2026-01-18", "Rent January", 0]);
  // Ten days before to five after, both included.
  for (const [day, near] of [["2026-12-18", false], ["2026-12-19", true], ["2027-01-03", true], ["2027-01-04", false]] as const) {
    const id = pay(bank, day, "4410.00", day, "", "money_in");
    assert.equal(matching.suggestMatches(b, u, lineOf(bank, "TT FROM NEW CUSTOMER").id).find((entry) => entry.sourceId === id)?.near, near, day);
  }
  assert.deepEqual(matching.suggestMatches(b, u, lineOf(bank, "TT FROM NEW CUSTOMER").id).map((entry) => entry.date), ["2027-01-03", "2026-12-19", "2027-01-04", "2026-12-18", "2026-01-18"], "the nearest first");
});

test("lines of equal amounts get entries of their own, all from one query", () => {
  const bank = newBank("Many lines");
  const days = Array.from({ length: 30 }, (_, index) => `2026-10-${String(index + 1).padStart(2, "0")}`);
  const entries = days.slice(0, 3).map((day) => pay(bank, day, "500.00", `Cash ${day}`));
  importRows(bank, [...days.flatMap((day) => Array.from({ length: 50 }, (_, index) => `${day},ATM ${index},-${500 + index}.00`))]);
  const page = statements.listStatementLinesPaginated(b, u, bank, { sort: "transaction_date", dir: "asc" });
  assert.deepEqual([page.rows.length, page.total, page.totalPages], [50, 1500, 30]);
  const prepare = sqlite.prepare.bind(sqlite);
  let queries = 0;
  sqlite.prepare = ((sql: string) => { queries += 1; return prepare(sql); }) as typeof sqlite.prepare;
  let found: ReturnType<typeof matching.suggestMatchesForLines>;
  try { found = matching.suggestMatchesForLines(b, u, bank, linesOf(bank)); } finally { sqlite.prepare = prepare; }
  assert.equal(queries, 2, "the lines and their entries");
  const proposed = linesOf(bank).flatMap((line) => { const first = found.get(line.id)?.[0]; return first?.near && line.transaction_date <= "2026-10-03" ? [[line.transaction_date, first.sourceId]] : []; }).sort();
  assert.deepEqual(proposed, days.slice(0, 3).map((day, index) => [day, entries[index]]));
  const last = statements.listStatementLinesPaginated(b, u, bank, { page: 99, status: "unmatched", q: "atm 7", from: "2026-10-02", to: "2026-10-03" });
  assert.deepEqual([last.total, last.page, last.moneyOutMinor], [2, 1, 2 * 50700]);
  assert.equal(statements.listStatementLinesPaginated(b, u, bank, { q: "100%" }).total, 0, "a % is a character");
});

test("rules leave alone what is probably in the books, and say why a line was refused", () => {
  const bank = newBank("Rules");
  const typed = numberOf(pay(bank, "2026-12-21", "367.50", "Etisalat"));
  pay(bank, "2026-08-21", "105.00", "Etisalat in August");
  const rule = rules.createBankRule(b, u, { name: "Internet", direction: "money_out", matchField: "description", matchType: "contains", matchText: "ETISALAT", bankAccountId: bank, targetAccountId: expense, targetTaxCodeId: null } as never);
  importRows(bank, ["2026-12-21,ETISALAT INTERNET DEC,-367.50", "2026-12-21,ETISALAT MOBILE,-105.00", "2026-12-22,ETISALAT MOBILE,-105.00", "2026-11-22,ETISALAT MOBILE NOV,-105.00", "2026-12-23,SHOP,-105.00"]);
  setFinancialLockDate(b, u, "2026-11-30");
  try {
    assert.equal(rules.getRuleMatchesCount(b, u, bank).ruleMatchesCount, 3, "without the one that is there already");
    const run = rules.batchApplyBankRules(b, u, bank);
    assert.deepEqual([run.appliedCount, run.leftAlone, run.refused.map((entry) => [entry.count, entry.ruleNames])],
      [2, [{ lineId: lineOf(bank, "ETISALAT INTERNET DEC").id, entryNumber: typed }], [[1, ["Internet"]]]]);
    const { title, reasons, complete } = ruleRunMessage(run);
    assert.equal(title, "2 lines recorded, 1 left alone, 1 refused");
    assert.equal(reasons[0], `It is probably ${typed}.`);
    assert.match(reasons[1], /^1 by Internet: The financial period on or before 30 Nov 2026 is closed/);
    assert.equal(complete, false);
    assert.equal(pluck("SELECT COUNT(*) FROM bank_transactions WHERE bank_account_id = ? AND total_minor = 36750", bank), 1, "booked once");
    assert.equal(lineOf(bank, "ETISALAT INTERNET DEC").match_status, "unmatched");
    // Matched by hand, the rest is refused again and again without doing harm.
    const [entry] = matching.suggestMatches(b, u, lineOf(bank, "ETISALAT INTERNET DEC").id);
    matching.confirmStatementMatch(b, u, lineOf(bank, "ETISALAT INTERNET DEC").id, entry.sourceType, entry.sourceId);
    assert.equal(rules.batchApplyBankRules(b, u, bank).appliedCount, 0);
  } finally {
    setFinancialLockDate(b, u, null as never);
  }
  assert.equal(rules.batchApplyBankRules(b, u, bank).appliedCount, 1, "November is open again");
  assert.deepEqual(ruleRunMessage({ appliedCount: 1, leftAlone: [], refused: [] }), { complete: true, title: "1 line recorded", reasons: [] });
  rules.deleteBankRule(b, u, rule);
});

test("a rule takes no bank, receivable or payable account, and no self-assessed tax; an old one with it is shown", () => {
  const input = { name: "DEWA", direction: "money_out", matchField: "description", matchType: "contains", matchText: "DEWA", targetTaxCodeId: null } as const;
  const accountOf = (subtype: string) => pluck<string>("SELECT id FROM accounts WHERE subtype = ? AND is_active = 1 LIMIT 1", subtype);
  assert.throws(() => rules.createBankRule(b, u, { ...input, targetAccountId: "" } as never), /Choose an account/);
  for (const subtype of ["bank", "cash"]) assert.throws(() => rules.createBankRule(b, u, { ...input, targetAccountId: accountOf(subtype) } as never), /Choose another account\. Use a transfer/, subtype);
  for (const subtype of ["accounts_receivable", "accounts_payable"]) assert.throws(() => rules.createBankRule(b, u, { ...input, targetAccountId: accountOf(subtype) } as never), /Choose another account\. Use a receipt/, subtype);
  const reverse = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'reverse_charge' AND is_active = 1 LIMIT 1");
  assert.throws(() => rules.createBankRule(b, u, { ...input, targetAccountId: expense, targetTaxCodeId: reverse } as never), /belongs on a purchase invoice/);
  const id = rules.createBankRule(b, u, { ...input, targetAccountId: expense } as never);
  assert.equal(rules.listBankRules(b, u).find((rule) => rule.id === id)?.account_refusal, null);
  sqlite.prepare("UPDATE bank_rules SET target_account_id = ? WHERE id = ?").run(accountOf("bank"), id);
  assert.match(rules.listBankRules(b, u).find((rule) => rule.id === id)?.account_refusal ?? "", /Use a transfer/);
  assert.throws(() => rules.updateBankRule(b, u, id, { ...input, targetAccountId: accountOf("bank") } as never), /Choose another account/);
  rules.updateBankRule(b, u, id, { ...input, targetAccountId: expense } as never);
  rules.toggleBankRuleActive(b, u, id, false);
  assert.match(pluck("SELECT summary FROM activity_logs WHERE entity_type = 'bank_rule' ORDER BY rowid DESC LIMIT 1"), /^Deactivated bank rule "DEWA"/);
  rules.deleteBankRule(b, u, id);
});

test("ignored lines of the period are named in the reconciliation; those of a completed one are not", () => {
  const bank = newBank("Ignored lines");
  const entry = pay(bank, "2026-01-10", "77.00", "Fuel");
  importRows(bank, ["2026-01-10,FUEL,-77.00", "2026-01-31,FEE,-5.25"]);
  matching.confirmStatementMatch(b, u, lineOf(bank, "FUEL").id, "bank_transaction", entry);
  matching.ignoreStatementLine(b, u, lineOf(bank, "FEE").id);
  const january = startReconciliation(b, u, bank, { statementDate: "2026-01-31", statementEndingBalance: "-82.25" } as never) as unknown as string;
  const snapshot = getReconciliationSnapshot(b, u, january, bank)!;
  assert.deepEqual([snapshot.differenceMinor, snapshot.ignoredNetMinor, snapshot.ignored.map((line) => line.description), snapshot.unmatched.length], [-525, -525, ["FEE"], 0]);
  // Taken back and recorded, it is done.
  matching.resetStatementLine(b, u, lineOf(bank, "FEE").id);
  pay(bank, "2026-01-31", "5.25", "Bank fee", lineOf(bank, "FEE").id);
  importRows(bank, ["2026-01-31,TWICE,-9.00"]);
  matching.ignoreStatementLine(b, u, lineOf(bank, "TWICE").id);
  assert.deepEqual([getReconciliationSnapshot(b, u, january, bank)!.differenceMinor, getReconciliationSnapshot(b, u, january, bank)!.ignored.length], [0, 1]);
  completeReconciliation(b, u, bank, january);
  const february = startReconciliation(b, u, bank, { statementDate: "2026-02-28", statementEndingBalance: "-82.25" } as never) as unknown as string;
  assert.deepEqual(getReconciliationSnapshot(b, u, february, bank)!.ignored, [], "January is done");
  sqlite.prepare("UPDATE bank_reconciliations SET completed_at = '2020-01-01T00:00:00.000Z' WHERE id = ?").run(january);
  assert.equal(getReconciliationSnapshot(b, u, february, bank)!.ignored.length, 1, "a line of January that came after it was completed");
});

test("Delete import takes the free lines and leaves the books, what is matched and what is reconciled", () => {
  const bank = newBank("Take back");
  const entry = pay(bank, "2026-03-02", "20.00", "Matched");
  importRows(bank, ["2026-03-01,FREE,-10.00", "2026-03-02,MATCHED,-20.00", "2026-03-03,IGNORED,-30.00", "2026-03-04,DRAFT,-40.00", "2026-03-05,FREE,-10.00"], "march.csv");
  matching.confirmStatementMatch(b, u, lineOf(bank, "MATCHED").id, "bank_transaction", entry);
  matching.ignoreStatementLine(b, u, lineOf(bank, "IGNORED").id);
  pay(bank, "2026-03-04", "40.00", "Draft of a line", lineOf(bank, "DRAFT").id, "money_out", "draft");
  const [march] = statements.listStatementImports(b, u, bank);
  assert.deepEqual([march.line_count, march.free_count], [5, 3]);
  const before = journals();
  assert.throws(() => statements.deleteStatementImport(b, seeded.standard.id, bank, march.id), /permission|allowed|PERMISSION/i);
  assert.throws(() => statements.deleteStatementImport(b, u, newBank("Not this one"), march.id), /already deleted/);
  assert.deepEqual(statements.deleteStatementImport(b, u, bank, march.id), { deletedCount: 3, keptCount: 2 });
  assert.deepEqual([linesOf(bank).map((line) => line.description).sort(), statements.listStatementImports(b, u, bank)[0].imported_count, journals()], [["DRAFT", "MATCHED"], 2, before]);
  assert.match(pluck("SELECT summary FROM activity_logs WHERE entity_type = 'bank_statement' ORDER BY rowid DESC LIMIT 1"), /^Deleted the imported statement "march\.csv" of Take back: 3 lines, 2 kept$/);
  assert.throws(() => statements.deleteStatementImport(b, u, bank, march.id), /All lines of this import are matched\. Unmatch them first\./);
  // The file can come again, and brings just what was deleted.
  assert.deepEqual([importRows(bank, ["2026-03-01,FREE,-10.00", "2026-03-02,MATCHED,-20.00", "2026-03-04,DRAFT,-40.00"]).importedCount], [1]);

  // Reconciled lines stay, whatever their status says.
  const reconciled = startReconciliation(b, u, bank, { statementDate: "2026-03-02", statementEndingBalance: "-20.00" } as never) as unknown as string;
  completeReconciliation(b, u, bank, reconciled);
  sqlite.prepare("UPDATE bank_statement_lines SET match_status = 'unmatched', matched_source_type = NULL, matched_source_id = NULL WHERE id = ?").run(lineOf(bank, "MATCHED").id);
  sqlite.prepare("DELETE FROM bank_statement_match_items WHERE statement_line_id = ?").run(lineOf(bank, "MATCHED").id);
  assert.throws(() => statements.deleteStatementImport(b, u, bank, march.id), /Unmatch them first/);
});

test("an account that held nothing but a wrong file can be deleted once the file is taken back", () => {
  const bank = newBank("Wrong file");
  importRows(bank, ["2026-03-01,ONE,-10.00"]);
  importRows(bank, ["2026-03-01,ONE,-10.00"]);
  assert.match(deleteUnusedRecords(b, u, "bank_account", [bank]).errors[0].error, /used by bank statements/);
  for (const item of statements.listStatementImports(b, u, bank)) statements.deleteStatementImport(b, u, bank, item.id);
  assert.equal(deleteUnusedRecords(b, u, "bank_account", [bank]).successCount, 1);
});

test("a dollar account reads dollars", () => {
  const bank = newBank("Dollars", "USD");
  const preview = statements.previewBankStatement(b, u, bank, "usd.csv", `${HEAD}\n2026-12-03,WIRE,USD 100.50\n2026-12-03,IN DIRHAM,AED 5\n`);
  assert.deepEqual([preview.newCount, preview.moneyInMinor, preview.leftOut.map((row) => row.reason)], [1, 10050, ["Amount not understood: AED 5"]]);
});
