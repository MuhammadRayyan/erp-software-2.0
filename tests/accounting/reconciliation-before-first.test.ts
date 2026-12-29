import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-reconciliation-")),
  BETTER_AUTH_SECRET: "reconciliation-regression-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { getBankAccount, saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction, voidBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { createBankTransfer } = await import("../../src/modules/banking/bank-transfer-service");
const { accountEntryFilters, listBankEntries, pageBankEntries } = await import("../../src/modules/banking/bank-entries");
const { getAllBankTransactionsReport, getBankTransactionHistory, getReconciliationSummary, getSourceBankingStatus } = await import("../../src/modules/banking/banking-report-service");
const matching = await import("../../src/modules/banking/matching-service");
const reconciliations = await import("../../src/modules/banking/reconciliation-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { bankLinesText, voidMatchText } = await import("../../src/modules/banking/words");
const receipts = await import("../../src/modules/receipts/receipt-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const expense = pluck<string>("SELECT id FROM accounts WHERE type = 'expense' AND is_active = 1 ORDER BY name LIMIT 1");
const noVat = pluck<string>("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' AND direction = 'both' LIMIT 1");
const [palm, noor] = sqlite.prepare("SELECT id, name FROM customers WHERE default_currency_code = 'AED' AND is_active = 1 ORDER BY name LIMIT 2").all() as { id: string; name: string }[];

function newBank(name: string, isCashAccount = false) {
  const id = saveBankAccount(b, u, { name, currencyCode: "AED", isCashAccount } as never) as unknown as string;
  return { id, ledger: pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id) };
}
type Bank = ReturnType<typeof newBank>;
const columns = { date: "Date", description: "Description", amount: "Amount" };
const importRows = (bank: Bank, ...rows: string[]) => importBankStatement(b, u, bank.id, "statement.csv", ["Date,Description,Amount", ...rows].join("\n"), columns);
const lineOf = (bank: Bank, description: string) => pluck<string>("SELECT id FROM bank_statement_lines WHERE bank_account_id = ? AND description = ?", bank.id, description);
const statusOf = (lineId: string) => pluck<string>("SELECT match_status FROM bank_statement_lines WHERE id = ?", lineId);
/** Money out (below zero) or in; matched with the bank line of that description when there is one. */
function book(bank: Bank, date: string, amount: number, description: string, line = "", contactName = "") {
  return saveBankTransaction(b, u, {
    bankAccountId: bank.id, date, type: amount < 0 ? "money_out" : "money_in", reference: "", description, contactName, statementLineId: line && lineOf(bank, line),
    lines: [{ accountId: expense, taxCodeId: noVat, projectId: "", description, amount: Math.abs(amount).toFixed(2) }],
  } as never, "post");
}
const receive = (bank: Bank, date: string, amount: string, more: object = {}) => receipts.createReceipt(b, u, { customerId: palm.id, date, bankAccountId: bank.ledger, amount, reference: "", description: "", allocations: [], ...more } as never);
const start = (bank: Bank, statementDate: string, statementEndingBalance: string) => reconciliations.startReconciliation(b, u, bank.id, { statementDate, statementEndingBalance });
const look = (id: string, notYet?: string[]) => reconciliations.getReconciliationSnapshot(b, u, id, undefined, notYet)!;
/** What comes after it carries a later time: a test is faster than a millisecond, a person isn't. */
function complete(bank: Bank, id: string, notYet?: string[]) {
  reconciliations.completeReconciliation(b, u, bank.id, id, notYet);
  for (const done = Date.now(); Date.now() <= done;);
}
/** Bank, books, not on the statement, difference: what the page shows on top. */
const figures = (id: string, notYet?: string[]) => { const s = look(id, notYet); return [s.reconciliation.statement_ending_balance_minor, s.bookBalanceMinor, s.outstandingNetMinor, s.differenceMinor]; };
const waiting = (id: string) => look(id).outstanding.map((row) => [row.description, row.amount_minor]);
const matchedSum = (bank: Bank, date: string) => pluck<number>("SELECT COALESCE(SUM(amount_minor), 0) FROM bank_statement_lines WHERE bank_account_id = ? AND transaction_date <= ? AND match_status IN ('matched', 'created')", bank.id, date);

test("an account with an opening balance can be reconciled, and a wrong one shows as the difference", () => {
  const bank = newBank("Opening");
  saveOpeningBalances(b, u, "2026-01-01", [{ accountId: bank.ledger, debitMinor: 742_135, creditMinor: 0 }]);
  importRows(bank, "2026-01-05,SMS FEE,-31.50", "2026-01-06,SALE,1275.40");
  book(bank, "2026-01-05", -31.5, "Monthly SMS fee", "SMS FEE");
  book(bank, "2026-01-06", 1275.4, "Card sales", "SALE");
  const id = start(bank, "2026-01-31", "8665.25");
  const snapshot = look(id);
  assert.deepEqual(figures(id), [866_525, 866_525, 0, 0]);
  assert.deepEqual([snapshot.beforeFirst.amountMinor, snapshot.beforeFirst.count, snapshot.outstanding.length], [742_135, 1, 0]);
  assert.equal(snapshot.reconciliation.statement_ending_balance_minor, snapshot.beforeFirst.amountMinor + matchedSum(bank, "2026-01-31"), "the bank's balance = before the first statement + the matched lines");
  complete(bank, id);
  assert.deepEqual(figures(id), [866_525, 866_525, 0, 0], "opened again it shows the same");
  assert.deepEqual([look(id).beforeFirst.amountMinor, look(id).cleared.length], [742_135, 2]);

  const [row] = getReconciliationSummary(b, u).filter((entry) => entry.id === bank.id);
  assert.deepEqual([row.last?.date, row.last?.statementMinor, row.last?.notOnStatementMinor, row.last?.bookMinor, row.last?.differenceMinor], ["2026-01-31", 866_525, 0, 866_525, 0]);
  assert.ok(!getReconciliationSummary(b, u).some((entry) => pluck("SELECT is_cash_account FROM bank_accounts WHERE id = ?", entry.id)), "no cash accounts");

  const wrong = newBank("Wrong opening");
  book(wrong, "2026-01-02", 100, "What was there before");
  importRows(wrong, "2026-01-05,FEE,-10.00");
  book(wrong, "2026-01-05", -10, "Fee", "FEE");
  const off = start(wrong, "2026-01-31", "190.00");
  assert.deepEqual(figures(off), [19_000, 9_000, 0, 10_000]);
  assert.throws(() => complete(wrong, off), /difference is zero/);
});

test("a cheque from before the first statement, cashed after it, is not on it; the next month it settles itself", () => {
  const bank = newBank("Late cheque");
  book(bank, "2026-01-01", 1000, "Start");
  book(bank, "2026-01-02", -77, "Cheque 12");
  importRows(bank, "2026-01-10,SALE,50.00");
  book(bank, "2026-01-10", 50, "Sale", "SALE");
  const id = start(bank, "2026-01-31", "1050.00");
  assert.deepEqual(figures(id), [105_000, 97_300, 0, 7_700]);
  const cheque = look(id).beforeFirst.entries.find((entry) => entry.description === "Cheque 12")!.doc_id;
  assert.deepEqual(figures(id, [cheque]), [105_000, 97_300, -7_700, 0]);
  complete(bank, id, [cheque]);
  assert.deepEqual([figures(id), waiting(id)], [[105_000, 97_300, -7_700, 0], [["Cheque 12", -7_700]]], "it is remembered by its amount");
  assert.deepEqual(reconciliations.undoReconciliation(b, u, bank.id, id), [cheque], "undone, it need not be named again");
  complete(bank, id, [cheque]);

  importRows(bank, "2026-02-03,CHQ 12,-77.00", "2026-02-10,SALE 2,20.00");
  matching.confirmStatementMatch(b, u, lineOf(bank, "CHQ 12"), "bank_transaction", cheque);
  book(bank, "2026-02-10", 20, "Sale 2", "SALE 2");
  const february = start(bank, "2026-02-28", "993.00");
  assert.deepEqual([figures(february), look(february).previous?.statement_date, look(february).cleared.length], [[99_300, 99_300, 0, 0], "2026-01-31", 2], "only the new lines are listed");
  assert.deepEqual([figures(id), waiting(id)], [[105_000, 97_300, -7_700, 0], [["Cheque 12", -7_700]]], "January stays as it was");
  complete(bank, february);
});

test("a payment from before the first statement that the bank paid later, or that was voided later, is not on it", () => {
  const bank = newBank("Paid later");
  saveOpeningBalances(b, u, "2026-04-01", [{ accountId: bank.ledger, debitMinor: 100_000, creditMinor: 0 }]);
  const cheque = book(bank, "2026-04-28", -300, "Late cheque");
  importRows(bank, "2026-05-01,SALE,100.00", "2026-05-10,LATECHQ,-300.00");
  book(bank, "2026-05-01", 100, "Sale", "SALE");
  matching.confirmStatementMatch(b, u, lineOf(bank, "LATECHQ"), "bank_transaction", cheque);
  const id = start(bank, "2026-05-05", "1100.00");
  assert.deepEqual([figures(id), waiting(id), look(id).beforeFirst.amountMinor], [[110_000, 80_000, -30_000, 0], [["Late cheque", -30_000]], 100_000]);
  assert.deepEqual(look(id).outstanding.map((row) => [row.is_before, row.matched_later]), [[1, 1]]);
  assert.equal(start(bank, "2026-05-10", "800.00"), id);
  assert.deepEqual([figures(id), waiting(id)], [[80_000, 80_000, 0, 0], []], "on the day the bank paid it, it is a matched line");
  start(bank, "2026-05-05", "1100.00");
  complete(bank, id);
  assert.deepEqual([figures(id), waiting(id)], [[110_000, 80_000, -30_000, 0], [["Late cheque", -30_000]]]);
  const may = start(bank, "2026-05-31", "800.00");
  assert.deepEqual([figures(may), waiting(may)], [[80_000, 80_000, 0, 0], []]);

  // Voided later it was never paid, unless somebody says that it was (sent back by the bank, say).
  const other = newBank("Voided later");
  book(other, "2026-04-01", 1000, "Start");
  const wrong = book(other, "2026-04-20", -300, "Never paid");
  importRows(other, "2026-05-01,SALE,100.00");
  book(other, "2026-05-01", 100, "Sale", "SALE");
  const first = start(other, "2026-05-05", "1100.00");
  assert.deepEqual(figures(first), [110_000, 80_000, 0, 30_000]);
  voidBankTransaction(b, u, wrong);
  assert.deepEqual([figures(first), waiting(first)], [[110_000, 110_000, 0, 0], []], "it is out of the books, and nothing waits for it");
  // Counted as paid in a completed reconciliation, it can't be taken out or changed behind its back.
  const third = newBank("Counted as paid");
  book(third, "2026-04-01", 1000, "Start");
  const paid = book(third, "2026-04-20", -300, "Paid, then sent back");
  importRows(third, "2026-05-01,SALE,100.00");
  book(third, "2026-05-01", 100, "Sale", "SALE");
  const done = start(third, "2026-05-05", "800.00");
  complete(third, done);
  assert.throws(() => voidBankTransaction(b, u, paid), /The reconciliation to 05 May 2026 counts this as paid\. If the money came back, record that on the day it did/);
  assert.deepEqual(figures(done), [80_000, 80_000, 0, 0]);
  reconciliations.undoReconciliation(b, u, third.id, done);
  voidBankTransaction(b, u, paid);
  assert.deepEqual(figures(done)[1], 110_000);
});

test("several old payments not paid yet keep their names: completed, undone, edited and in the next reconciliation", () => {
  const bank = newBank("Several");
  book(bank, "2026-01-01", 1000, "Start");
  const amounts = { A: -500, B: -30, C: -50, D: -80 };
  const ids = Object.entries(amounts).map(([name, amount]) => book(bank, "2026-01-02", amount, name));
  const receipt = receive(bank, "2026-01-03", "7.00", { description: "R" });
  importRows(bank, "2026-01-10,SALE,5.00");
  book(bank, "2026-01-10", 5, "Sale", "SALE");
  const id = start(bank, "2026-01-31", "425.00");
  // B and C are 80.00 together, as D is alone: the amounts can't tell.
  const late = [ids[1], ids[2], receipt.id];
  assert.deepEqual(figures(id, late), [42_500, 35_200, -7_300, 0]);
  receipts.updateReceipt(b, u, receipt.id, { customerId: noor.id, date: "2026-01-03", bankAccountId: bank.ledger, amount: "7.00", reference: "", description: "R", allocations: [] } as never);
  assert.equal(look(id, late).differenceMinor, 0, "edited meanwhile, it is still meant");
  complete(bank, id, late);
  const names = [["B", -3_000], ["C", -5_000], ["R", 700]];
  assert.deepEqual([figures(id), waiting(id), look(id).olderNetMinor], [[42_500, 35_200, -7_300, 0], names, 0]);
  const said = reconciliations.undoReconciliation(b, u, bank.id, id);
  assert.deepEqual([[...said].sort(), figures(id, said)], [[...late].sort(), [42_500, 35_200, -7_300, 0]]);
  complete(bank, id, said);

  importRows(bank, "2026-02-03,CHQ B,-30.00");
  matching.confirmStatementMatch(b, u, lineOf(bank, "CHQ B"), "bank_transaction", ids[1]);
  const next = start(bank, "2026-02-28", "395.00");
  assert.deepEqual([figures(next), waiting(next), look(next).olderNetMinor], [[39_500, 35_200, -4_300, 0], names.slice(1), 0]);
  assert.deepEqual(waiting(id), names, "January still has all three");

  // The log can be cleared: then only the sum is known.
  sqlite.prepare("DELETE FROM activity_logs WHERE entity_type = 'bank_reconciliation' AND entity_id = ?").run(bank.id);
  assert.deepEqual([figures(id), waiting(id), look(id).olderNetMinor], [[42_500, 35_200, -7_300, 0], [], -7_300]);
});

test("a completed reconciliation opens with the same figures, whatever is booked, matched, edited or voided later", () => {
  const bank = newBank("Stays as it was");
  importRows(bank, "2026-03-02,A,100.00");
  book(bank, "2026-03-02", 100, "A", "A");
  const late = book(bank, "2026-03-20", -30, "Rent");
  const wrong = book(bank, "2026-03-21", -5, "Typed twice");
  const receipt = receive(bank, "2026-03-22", "12.00", { description: "On its way" });
  const id = start(bank, "2026-03-31", "100.00");
  complete(bank, id);
  const was = [figures(id), waiting(id), look(id).cleared.length, look(id).unmatched.length];
  assert.deepEqual(was, [[10_000, 7_700, -2_300, 0], [["Rent", -3_000], ["Typed twice", -500], ["On its way", 1_200]], 1, 0]);
  importRows(bank, "2026-04-02,RENT,-30.00", "2026-04-03,CASH,13.00");
  matching.confirmStatementMatch(b, u, lineOf(bank, "RENT"), "bank_transaction", late);
  voidBankTransaction(b, u, wrong);
  book(bank, "2026-03-15", -1, "Forgotten");
  receipts.updateReceipt(b, u, receipt.id, { customerId: palm.id, date: "2026-03-22", bankAccountId: bank.ledger, amount: "13.00", reference: "", description: "On its way", allocations: [] } as never);
  assert.deepEqual([figures(id), waiting(id), look(id).cleared.length, look(id).unmatched.length], was);

  // The next one ends at zero too: the forgotten one is named, the void pair is gone, the receipt counts as it is now.
  matching.confirmStatementMatch(b, u, lineOf(bank, "CASH"), "receipt", receipt.id);
  const today = getBusinessTodayIso();
  const next = start(bank, today, "83.00");
  assert.deepEqual([figures(next), waiting(next)], [[8_300, 8_200, -100, 0], [["Forgotten", -100]]]);
  // What was voided is gone from every day.
  const between = start(bank, addDaysIso(today, -1), "83.00");
  assert.deepEqual([figures(between), waiting(between)], [[8_300, 8_200, -100, 0], [["Forgotten", -100]]]);
});

test("the first statement's own day may go on, an older file changes nothing, and a line booked later says so", () => {
  const bank = newBank("Corners");
  book(bank, "2026-02-01", 500, "Start");
  importRows(bank, "2026-02-10,MORNING,-1.00");
  book(bank, "2026-02-10", -1, "Morning", "MORNING");
  const first = start(bank, "2026-02-10", "499.00");
  complete(bank, first);
  importRows(bank, "2026-02-10,EVENING,-2.00", "2026-02-20,MID,-3.00", "2026-01-15,OLD FILE,500.00");
  book(bank, "2026-02-10", -2, "Evening", "EVENING");
  matching.confirmStatementMatch(b, u, lineOf(bank, "OLD FILE"), "bank_transaction", pluck("SELECT id FROM bank_transactions WHERE bank_account_id = ? AND description = 'Start'", bank.id));
  // The books have it five days after the bank.
  book(bank, "2026-03-03", -3, "Mid", "MID");
  const second = start(bank, "2026-02-28", "494.00");
  assert.deepEqual(figures(second), [49_400, 49_700, 300, 0]);
  assert.deepEqual(look(second).outstanding.map((row) => [row.description, row.amount_minor, row.booked_later]), [["Mid", 300, 1]]);
  assert.deepEqual(figures(first), [49_900, 49_900, 0, 0]);
  complete(bank, second);
  const march = start(bank, "2026-03-31", "494.00");
  assert.deepEqual([figures(march), waiting(march)], [[49_400, 49_400, 0, 0], []]);
  assert.throws(() => start(bank, "2026-02-27", "1"), /reconciled to 28 Feb 2026 already/);
});

test("an account has one open reconciliation, and only the newest completed one can be undone", () => {
  const bank = newBank("One at a time");
  importRows(bank, "2026-01-05,ONE,10.00", "2026-02-05,TWO,20.00");
  book(bank, "2026-01-05", 10, "One", "ONE");
  const two = receive(bank, "2026-02-05", "20.00");
  matching.confirmStatementMatch(b, u, lineOf(bank, "TWO"), "receipt", two.id);
  const january = start(bank, "2026-01-31", "99.00");
  assert.equal(start(bank, "2026-01-31", "10.00"), january, "started again in another tab it is the same one, with the new balance");
  assert.equal(reconciliations.getOpenReconciliationId(b, u, bank.id), january);
  assert.throws(() => reconciliations.deleteOpenReconciliations(b, seeded.standard.id, bank.id), /permission|PERMISSION/i);
  reconciliations.deleteOpenReconciliations(b, u, bank.id);
  assert.deepEqual([reconciliations.listReconciliations(b, u, bank.id).length, statusOf(lineOf(bank, "ONE"))], [0, "created"]);

  const first = start(bank, "2026-01-31", "10.00");
  complete(bank, first);
  assert.throws(() => complete(bank, first), /completed already/);
  const second = start(bank, "2026-02-28", "30.00");
  assert.throws(() => reconciliations.undoReconciliation(b, u, bank.id, second), /open already/);
  complete(bank, second);
  assert.throws(() => reconciliations.undoReconciliation(b, u, bank.id, first), /Undo the reconciliation of 28 Feb 2026 first/);
  assert.throws(() => reconciliations.undoReconciliation(b, seeded.standard.id, bank.id, second), /permission|PERMISSION/i);
  assert.deepEqual(reconciliations.listReconciliations(b, u, bank.id).map((row) => [row.id, row.can_undo, row.item_count]), [[second, 1, 1], [first, 0, 1]]);
  assert.equal(getSourceBankingStatus(b, u, "receipt", two.id)?.reconciliation_date, "2026-02-28");
  const refused = "It is in the reconciliation of 28 Feb 2026. Undo that first.";
  assert.throws(() => matching.resetStatementLine(b, u, lineOf(bank, "TWO")), { message: refused });
  assert.throws(() => receipts.voidReceipt(b, u, two.id), { message: refused });
  assert.equal(voidMatchText(matching.getBankMatch(b, u, "receipt", two.id)), "", "the refusal says it");
  assert.equal(matching.findReconciliationOfRecord(b, u, two.id)?.id, second);

  start(bank, "2026-03-31", "30.00");
  reconciliations.undoReconciliation(b, u, bank.id, second);
  assert.deepEqual(reconciliations.listReconciliations(b, u, bank.id).map((row) => [row.id, row.status, row.can_undo]), [[second, "draft", 0], [first, "completed", 1]], "the empty one of March gave way");
  assert.equal(voidMatchText(matching.getBankMatch(b, u, "receipt", two.id)), "The bank line of 05 Feb 2026, AED\u00a020.00, opens again.");
  assert.deepEqual([statusOf(lineOf(bank, "TWO")), look(second).cleared.length, figures(second)], ["matched", 1, [3_000, 3_000, 0, 0]]);
  assert.match(pluck("SELECT summary FROM activity_logs WHERE entity_type = 'bank_reconciliation' ORDER BY rowid DESC LIMIT 1"), /^Undid the reconciliation of One at a time to 2026-02-28$/);
  complete(bank, second);
  assert.equal(look(second).reconciliation.status, "completed");
});

test("in a reconciled receipt who it is from, what it settles and the words stay free; day, account and amount are held", () => {
  const bank = newBank("Held");
  const other = newBank("Other bank");
  importRows(bank, "2026-05-05,DEPOSIT,800.00");
  const [one, two] = [receive(bank, "2026-05-04", "300.00"), receive(bank, "2026-05-05", "500.00")];
  const sources = [one, two].map(({ id }) => ({ sourceType: "receipt" as const, sourceId: id }));
  matching.confirmStatementMatches(b, u, lineOf(bank, "DEPOSIT"), sources);
  assert.equal(bankLinesText(matching.getBankMatch(b, u, "receipt", one.id)!.lines), "bank line of 05 May 2026, AED\u00a0800.00");
  const id = start(bank, "2026-05-31", "800.00");
  complete(bank, id);
  const terms = (more: object = {}) => ({ customerId: palm.id, date: "2026-05-04", bankAccountId: bank.ledger, amount: "300.00", reference: "", description: "", allocations: [], ...more }) as never;
  receipts.updateReceipt(b, u, one.id, terms({ customerId: noor.id, description: "Was Noor", reference: "TRF-9" }));
  assert.equal(pluck("SELECT customer_id FROM receipts WHERE id = ?", one.id), noor.id);
  for (const change of [{ amount: "310.00" }, { date: "2026-05-03" }, { date: "2026-05-06" }, { bankAccountId: other.ledger }]) {
    assert.throws(() => receipts.updateReceipt(b, u, one.id, terms({ customerId: noor.id, ...change })), /^Error: Date, account and amount can't be changed\. It is in the reconciliation of 31 May 2026\. Undo that first\.$/);
  }
  assert.deepEqual([figures(id), look(id).cleared.map((row) => row.name).sort()], [[80_000, 80_000, 0, 0], [palm.name, noor.name].sort()]);
  assert.deepEqual(getBankTransactionHistory(b, u, bank.id).map((row) => [row.name, row.state]), [[noor.name, "reconciled"], [palm.name, "reconciled"]], "it stays reconciled with its new entry");

  // Undone, it changes, and says which bank line is open again; the other receipt of the deposit is free too.
  reconciliations.undoReconciliation(b, u, bank.id, id);
  const opened = matching.watchBankMatch(b, u, "receipt", one.id);
  receipts.updateReceipt(b, u, one.id, terms({ customerId: noor.id, description: "Words only" }));
  assert.equal(opened(), "");
  receipts.updateReceipt(b, u, one.id, terms({ customerId: noor.id, amount: "310.00" }));
  assert.equal(opened(), "The bank line of 05 May 2026, AED\u00a0800.00, is open again.");
  assert.deepEqual([statusOf(lineOf(bank, "DEPOSIT")), matching.getBankMatch(b, u, "receipt", two.id)], ["unmatched", null]);
});

test("the list says who and what for, is paged and searched by the server, and is the report's", () => {
  const bank = newBank("Named");
  const cash = newBank("Till", true);
  const invoiceless = receive(bank, "2026-06-01", "900.00", { reference: "TRF-555" });
  book(bank, "2026-06-02", -31.5, "Monthly SMS fee", "", "Etisalat");
  book(bank, "2026-06-03", -2, "Bank charge");
  createBankTransfer(b, u, { fromBankAccountId: bank.id, toBankAccountId: cash.id, date: "2026-06-04", amount: "100.00", reference: "", description: "" });
  const rows = listBankEntries(b, u, { bankAccountId: bank.id });
  assert.deepEqual(rows.map((row) => [row.source_type, row.name, row.description, row.reference, row.money_in_minor - row.money_out_minor, row.balance_minor]), [
    ["bank_transfer", "Till", null, null, -10_000, 76_650],
    ["bank_transaction", null, "Bank charge", null, -200, 86_650],
    ["bank_transaction", "Etisalat", "Monthly SMS fee", null, -3_150, 86_850],
    ["receipt", palm.name, null, "TRF-555", 90_000, 90_000],
  ]);
  assert.equal(rows.at(-1)!.number, invoiceless.paymentNumber);
  assert.deepEqual(listBankEntries(b, u, { bankAccountId: cash.id }).map((row) => [row.name, row.state]), [["Named", ""]]);
  const found = (q: string) => listBankEntries(b, u, { bankAccountId: bank.id, q }).map((row) => [row.number, row.balance_minor]);
  assert.deepEqual(found("trf-555"), [[invoiceless.paymentNumber, 90_000]]);
  assert.deepEqual([found(palm.name), found("etisal").length, found("sms fee").length, found("transfer").length, found("100%").length], [[[invoiceless.paymentNumber, 90_000]], 1, 1, 1, 0]);
  const page = pageBankEntries(b, u, accountEntryFilters(bank.id, { from: "2026-06-02" }), { pageSize: 25 });
  assert.deepEqual([page.total, page.moneyInMinor, page.moneyOutMinor, page.rows.map((row) => row.balance_minor)], [3, 0, 13_350, [76_650, 86_650, 86_850]]);
  assert.deepEqual(pageBankEntries(b, u, { bankAccountId: bank.id }, { sort: "money_out_minor", dir: "desc" }).rows.map((row) => row.money_out_minor), [10_000, 3_150, 200, 0]);
  assert.deepEqual(getAllBankTransactionsReport(b, u, { bankAccountId: bank.id }), rows);
  const all = getAllBankTransactionsReport(b, u, {});
  assert.deepEqual(all.filter((row) => row.bank_account_id === bank.id).map((row) => row.balance_minor), rows.map((row) => row.balance_minor), "each account keeps its own balance");
  // Without a statement nothing is said about one; with one, what it should show is waiting.
  assert.deepEqual(new Set(rows.map((row) => row.state)), new Set([""]));
  importRows(bank, "2026-06-02,ETISALAT,-31.50");
  matching.confirmStatementMatch(b, u, lineOf(bank, "ETISALAT"), "bank_transaction", rows[2].source_id);
  assert.deepEqual(listBankEntries(b, u, { bankAccountId: bank.id }).map((row) => row.state), ["open", "open", "matched", ""]);
  assert.equal(listBankEntries(b, u, { bankAccountId: bank.id, state: "open" }).length, 2);
  assert.deepEqual([listBankEntries(b, u, { bankAccountId: bank.id, reconciled: "no" }).length, listBankEntries(b, u, { bankAccountId: bank.id, reconciled: "yes" }).length], [4, 0]);
  // Its own page says the same as the list.
  const later = receive(bank, "2026-06-05", "1.00");
  assert.deepEqual([invoiceless.id, later.id].map((id) => getSourceBankingStatus(b, u, "receipt", id)?.state), ["", "open"]);
});

test("a balance counts up to today, and what is dated ahead stands beside it", () => {
  const cash = newBank("Petty box", true);
  const today = getBusinessTodayIso();
  book(cash, today, -940, "Paid from the empty box");
  book(cash, addDaysIso(today, 7), 1200, "Next week");
  const account = getBankAccount(b, u, cash.id)!;
  assert.deepEqual([account.book_balance_minor, account.later_balance_minor, account.base_balance_minor], [-94_000, 120_000, -94_000]);
});
