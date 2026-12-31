import assert from "node:assert/strict";
import test from "node:test";

// Without a bank file: the balance from the paper, a tick on what the bank
// shows, complete at 0.00. Undo gives the ticks back; what is ticked is held.

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createCustomer } = await import("../../src/modules/customers/customer-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const receipts = await import("../../src/modules/receipts/receipt-service");
const { createBankTransfer } = await import("../../src/modules/banking/bank-transfer-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { confirmStatementMatch, getBankMatch, reconciliationOfSource, suggestMatches, findReconciliationOfRecord } = await import("../../src/modules/banking/matching-service");
const { getSourceBankingStatus, getBankTransactionHistory } = await import("../../src/modules/banking/banking-report-service");
const r = await import("../../src/modules/banking/reconciliation-service");

const seeded = await seedDemoData();
const b = seeded.business.id;
const u = seeded.admin.id;
const { sqlite } = getBusinessDb(b, u);
const pluck = <T>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as T;
const customerId = createCustomer(b, u, { name: "Paper Client", isActive: true } as never) as string;
const newAccount = (name: string) => {
  const id = saveBankAccount(b, u, { name, bankName: "Test", accountNumberMasked: "", currencyCode: "AED", ledgerAccountId: "", isCashAccount: false, isActive: true } as never);
  return { id, ledger: pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id) };
};
const paper = newAccount("Paper Bank");
const other = newAccount("Second Bank");
const terms = (date: string, amount: string, extra: object = {}) => ({ customerId, date, bankAccountId: paper.ledger, currencyCode: "AED", amount, ...extra }) as never;
const money = (date: string, amount: string) => receipts.createReceipt(b, u, terms(date, amount)).id;
const entryOf = (id: string) => pluck<string>("SELECT id FROM journal_entries WHERE source_id = ?", id);
const start = (date: string, balance: string, account = paper.id) => r.startReconciliation(b, u, account, { statementDate: date, statementEndingBalance: balance });
const snap = (id: string) => r.getReconciliationSnapshot(b, u, id)!;

const january = Array.from({ length: 12 }, (_, month) => money(`2035-01-${String(month + 1).padStart(2, "0")}`, "100.00"));
const uncashed = money("2035-01-30", "77.00");

let first = "";
test("a month is ticked to 0.00 and completed, without any file", () => {
  first = start("2035-01-31", "1200.00");
  assert.equal(snap(first).differenceMinor, 120_000);
  assert.throws(() => r.completeReconciliation(b, u, paper.id, first), /difference is zero/);
  r.tickEntries(b, u, paper.id, first, january.map(entryOf), true);
  let now = snap(first);
  assert.deepEqual([now.differenceMinor, now.ticked.length, now.outstanding.length, now.outstandingNetMinor], [0, 12, 1, 7_700]);
  r.tickEntries(b, u, paper.id, first, [entryOf(january[0]!)], false);
  assert.equal(snap(first).differenceMinor, 10_000);
  r.tickEntries(b, u, paper.id, first, [entryOf(january[0]!), entryOf(january[0]!)], true);
  r.completeReconciliation(b, u, paper.id, first);
  now = snap(first);
  assert.deepEqual([now.reconciliation.status, now.differenceMinor, now.ticked.length, now.outstanding.map((entry) => entry.doc_id)], ["completed", 0, 12, [uncashed]]);
  assert.equal(r.listReconciliations(b, u, paper.id)[0]!.item_count, 12);
});

test("what is ticked in a completed one is held, says so everywhere, and its words stay free", () => {
  const id = january[3]!;
  assert.throws(() => receipts.updateReceipt(b, u, id, terms("2035-01-04", "101.00")), /reconciliation of 31 Jan 2035/);
  assert.throws(() => receipts.voidReceipt(b, u, id), /reconciliation of 31 Jan 2035/);
  receipts.updateReceipt(b, u, id, terms("2035-01-04", "100.00", { reference: "TRF 9" }));
  assert.equal(reconciliationOfSource(sqlite, "receipt", id)?.id, first);
  assert.equal(getBankMatch(b, u, "receipt", id)?.reconciliation?.id, first);
  assert.equal(findReconciliationOfRecord(b, u, id)?.id, first);
  const status = getSourceBankingStatus(b, u, "receipt", id)!;
  assert.deepEqual([status.reconciliation_id, status.state], [first, "reconciled"]);
  assert.equal(getSourceBankingStatus(b, u, "receipt", uncashed)!.reconciliation_id, null);
  const listed = getBankTransactionHistory(b, u, paper.id, { reconciled: "yes" }) as unknown;
  const rows = (Array.isArray(listed) ? listed : (listed as { rows: unknown[] }).rows) as { source_id: string }[];
  assert.equal(rows.length, 12);
  assert.throws(() => r.tickEntries(b, u, paper.id, first, [entryOf(id)], false), /completed/);
  assert.deepEqual([snap(first).differenceMinor, snap(first).ticked.length, snap(first).outstanding.length], [0, 12, 1], "still as it was completed");
});

test("the customer of a ticked receipt may change; the completed one stays as it was", () => {
  const someone = createCustomer(b, u, { name: "Someone Else", isActive: true } as never) as string;
  receipts.updateReceipt(b, u, january[4]!, { ...(terms("2035-01-05", "100.00") as object), customerId: someone } as never);
  const now = snap(first);
  assert.deepEqual([now.bookBalanceMinor, now.outstandingNetMinor, now.ticked.length, now.outstanding.length], [127_700, 7_700, 12, 1]);
});

test("the next month begins where it ended, and the old cheque is ticked when the bank paid it", () => {
  const february = money("2035-02-10", "50.00");
  const second = start("2035-02-28", "1327.00");
  let now = snap(second);
  assert.deepEqual([now.previous?.id, now.differenceMinor, now.outstanding.map((entry) => entry.doc_id)], [first, 12_700, [uncashed, february]]);
  r.tickEntries(b, u, paper.id, second, [entryOf(uncashed), entryOf(february)], true);
  now = snap(second);
  assert.equal(now.differenceMinor, 0);
  // An open tick goes when the entry changes, and nothing is left behind when it is deleted.
  receipts.updateReceipt(b, u, february, terms("2035-02-10", "60.00"));
  assert.deepEqual([snap(second).ticked.map((entry) => entry.doc_id), snap(second).differenceMinor], [[uncashed], 5_000]);
  r.tickEntries(b, u, paper.id, second, [entryOf(february)], true);
  receipts.voidReceipt(b, u, february);
  assert.equal(snap(second).ticked.length, 1);
  // An earlier date leaves out what was ticked after it; starting again leaves nothing.
  r.tickEntries(b, u, paper.id, second, [entryOf(uncashed)], false);
  r.deleteOpenReconciliations(b, u, paper.id);
});

test("undo gives the ticks back", () => {
  r.undoReconciliation(b, u, paper.id, first);
  const now = snap(first);
  assert.deepEqual([now.reconciliation.status, now.ticked.length, now.differenceMinor], ["draft", 12, 0]);
  receipts.updateReceipt(b, u, january[3]!, terms("2035-01-04", "100.00", { reference: "free again" }));
  r.completeReconciliation(b, u, paper.id, first);
});

test("one side of a transfer is ticked, the other account doesn't notice", () => {
  const transfer = createBankTransfer(b, u, { fromBankAccountId: paper.id, toBankAccountId: other.id, date: "2035-03-02", amount: "20.00", toAmount: "" } as never);
  const id = start("2035-03-31", "1180.00");
  r.tickEntries(b, u, paper.id, id, [entryOf(transfer)], true);
  assert.equal(snap(id).differenceMinor, 0);
  const there = start("2035-03-31", "20.00", other.id);
  assert.deepEqual([snap(there).ticked.length, snap(there).outstanding.length], [0, 1]);
  assert.throws(() => r.tickEntries(b, u, other.id, there, [entryOf(january[0]!)], true), /changed/);
});

test("with a file, an entry can be ticked beside the matched lines; matching it takes the tick off", () => {
  const mixed = newAccount("Mixed Bank");
  const into = (date: string, amount: string) => receipts.createReceipt(b, u, { ...(terms(date, amount) as object), bankAccountId: mixed.ledger } as never).id;
  const [one, two] = [into("2035-04-05", "30.00"), into("2035-04-06", "40.00")];
  importBankStatement(b, u, mixed.id, "april.csv", "Date,Description,Amount\n2035-04-05,Card one,30.00\n2035-04-06,Card two,40.00\n", { date: "Date", description: "Description", amount: "Amount", dateFormat: "yyyy-mm-dd" } as never);
  const lineOf = (text: string) => pluck<string>("SELECT id FROM bank_statement_lines WHERE description = ?", text);
  confirmStatementMatch(b, u, lineOf("Card one"), "receipt", one);
  const id = start("2035-04-30", "70.00", mixed.id);
  r.tickEntries(b, u, mixed.id, id, [entryOf(two)], true);
  assert.equal(snap(id).differenceMinor, 0);
  confirmStatementMatch(b, u, lineOf("Card two"), "receipt", two);
  assert.deepEqual([snap(id).ticked.length, snap(id).cleared.length, snap(id).differenceMinor], [0, 2, 0], "counted once");
  r.completeReconciliation(b, u, mixed.id, id);
});

test("a file that comes after a ticked month doesn't offer its entries a second time", () => {
  importBankStatement(b, u, paper.id, "late.csv", "Date,Description,Amount\n2035-01-01,Late line,100.00\n", { date: "Date", description: "Description", amount: "Amount", dateFormat: "yyyy-mm-dd" } as never);
  assert.deepEqual(suggestMatches(b, u, pluck<string>("SELECT id FROM bank_statement_lines WHERE description = 'Late line'")), []);
  assert.deepEqual([snap(first).differenceMinor, snap(first).ticked.length], [0, 12]);
});
