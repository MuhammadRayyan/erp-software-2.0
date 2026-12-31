import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import { setOtherCurrencies } from "../support/other-currencies";

// Other money and transfers: only sales and purchases reach the VAT records, a
// posted one is changed under its number (the old entry reversed on its own
// day, the new one posted), copies start clean, and drafts leave no hole.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-other-money-")), BETTER_AUTH_SECRET: "other-money-test-secret-0123456789", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { migrateWalkthroughRepairs } = await import("../../src/core/db/business-migrations");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createAccount, updateAccount } = await import("../../src/modules/accounting/services/account-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { saveBankAccount, setBankAccountsActive } = await import("../../src/modules/banking/bank-account-service");
const T = await import("../../src/modules/banking/bank-transaction-service");
const { copiedBankTransactionInput, getBankTransactionFormData, offeredInput } = await import("../../src/modules/banking/bank-transaction-form-data");
const X = await import("../../src/modules/banking/bank-transfer-service");
const { confirmStatementMatch, getBankMatch } = await import("../../src/modules/banking/matching-service");
const { completeReconciliation, startReconciliation } = await import("../../src/modules/banking/reconciliation-service");
const { getBankTransactionHistory } = await import("../../src/modules/banking/banking-report-service");
const { importBankStatement } = await import("../../src/modules/banking/statement-service");
const { saveExchangeRate } = await import("../../src/modules/currency/exchange-rate");
const { createProject } = await import("../../src/modules/projects/project-service");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");
const { getVatWorkingPaper } = await import("../../src/modules/tax/vat-report-service");
const { createVatPeriod, finalizeVatPeriod } = await import("../../src/modules/tax/vat-period-service");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);

const [COSTS, OPERATING, SALES, EQUITY, VAT_OUT, VAT_IN] = ["acct-purchases-6100", "acct-operating-expenses-6000", "acct-sales-4000", "acct-equity-3000", "acct-vat-payable-2100", "acct-input-vat-2110"];
const [VAT, NO_VAT, EXEMPT] = ["tax-uae-vat-5", "tax-out-of-scope", "tax-exempt-sales"];
const DAY = "2026-03-10";
type Line = { accountId: string; amount: string; taxCodeId?: string; projectId?: string; description?: string };

let made = 0;
function books() {
  const b = createBusiness({ name: `Other money ${++made} LLC`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  setOtherCurrencies(sqlite);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
  const pluck = <V>(sql: string, ...params: unknown[]) => sqlite.prepare(sql).pluck().get(...params) as V;
  const all = (sql: string, ...params: unknown[]) => sqlite.prepare(sql).all(...params) as Record<string, any>[];
  const bankOf = (name: string, currencyCode = "AED") => {
    const id = saveBankAccount(b, u, { name, currencyCode, isActive: true } as never) as unknown as string;
    return { id, ledger: pluck<string>("SELECT ledger_account_id FROM bank_accounts WHERE id = ?", id) };
  };
  const bank = bankOf("Main Bank");
  const input = (type: "money_in" | "money_out", lines: Line[], extra: object = {}) =>
    ({ bankAccountId: bank.id, date: DAY, type, description: "Money", lines: lines.map((line) => ({ taxCodeId: NO_VAT, projectId: "", ...line })), ...extra }) as never;
  const save = (type: "money_in" | "money_out", lines: Line[], extra: object = {}, intent: "draft" | "post" = "post") => T.saveBankTransaction(b, u, input(type, lines, extra), intent);
  const read = (id: string) => T.getBankTransaction(b, u, id)!;
  const edit = (id: string, change: object | ((now: ReturnType<typeof T.bankTransactionToInput>) => object), user = u) => {
    const now = T.bankTransactionToInput(read(id));
    return T.saveBankTransaction(b, user, { ...now, ...(typeof change === "function" ? change(now) : change) } as never, "post", id);
  };
  /** Debit less credit, on a day or in all. */
  const balance = (accountId: string, date?: string) => pluck<number>(`SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE jl.account_id = ? AND (? IS NULL OR je.date = ?)`, accountId, date ?? null, date ?? null);
  /** What the VAT records hold of a document: its rows now, and the sum with everything an edit left behind. */
  const vat = (id: string) => ({
    rows: all("SELECT tax_date, vat_category, net_amount_minor AS net, vat_amount_minor AS vat FROM tax_entries WHERE source_type = 'bank_transaction' AND source_id = ? ORDER BY net", id).map(Object.values),
    sum: all("SELECT COALESCE(SUM(net_amount_minor), 0) AS net, COALESCE(SUM(vat_amount_minor), 0) AS vat FROM tax_entries WHERE source_id = ? OR source_id GLOB ?", id, `${id}:*`).map(Object.values)[0],
  });
  const entries = (id: string) => all("SELECT source_type, date FROM journal_entries WHERE source_id = ? OR source_id GLOB ? ORDER BY rowid", id, `${id}:*`).map(Object.values);
  const bankLine = (date: string, amount: string, account = bank) => {
    importBankStatement(b, u, account.id, `${date}${amount}${Math.random()}.csv`, `Date,Description,Amount\n${date},Line ${amount},${amount}\n`, { date: "Date", description: "Description", amount: "Amount", dateFormat: "yyyy-mm-dd" } as never);
    return pluck<string>("SELECT id FROM bank_statement_lines ORDER BY rowid DESC LIMIT 1");
  };
  const lineStatus = (id: string) => pluck<string>("SELECT match_status FROM bank_statement_lines WHERE id = ?", id);
  const agrees = () => {
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
    assert.equal(pluck("SELECT COALESCE(SUM(debit_minor) - SUM(credit_minor), 0) FROM journal_lines"), 0);
  };
  return { b, sqlite, pluck, all, bankOf, bank, input, save, read, edit, balance, vat, entries, bankLine, lineStatus, agrees };
}

test("owner's money, a loan and paying the VAT are in no VAT record; costs, income and real VAT codes are", () => {
  const { b, save, vat, edit, agrees } = books();
  const owner = save("money_in", [{ accountId: EQUITY, amount: "37500" }]);
  const rent = save("money_out", [{ accountId: OPERATING, amount: "100" }]);
  save("money_in", [{ accountId: SALES, amount: "1050", taxCodeId: VAT }]);
  const fine = save("money_out", [{ accountId: VAT_OUT, amount: "50" }, { accountId: OPERATING, amount: "2.10", taxCodeId: VAT }, { accountId: OPERATING, amount: "10" }], { contactName: "Tax authority" });
  assert.deepEqual([vat(owner).rows.length, vat(rent).rows, vat(fine).rows.map((row) => row[2])], [0, [[DAY, "out_of_scope", 10_000, 0]], [200, 1_000]]);
  assert.equal(vat(save("money_in", [{ accountId: EQUITY, amount: "5", taxCodeId: EXEMPT }])).rows.length, 1, "a real VAT code is reported, whatever the account");

  const periodId = createVatPeriod(b, u, { periodReference: "Q1", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28", notes: "" } as never);
  const report = () => getVatWorkingPaper(b, u, periodId);
  assert.deepEqual([report().reconciliation.outputDifferenceMinor, report().reconciliation.inputDifferenceMinor], [0, 0], "also with a fee beside the VAT that was paid");
  assert.deepEqual([report().vat201.box14PayableMinor], [5_000 - 10]);
  // The same after an edit, a void and the VAT coming back.
  edit(fine, (now) => ({ lines: [{ ...now.lines[0]!, amount: "60" }, ...now.lines.slice(1)] }));
  save("money_in", [{ accountId: VAT_IN, amount: "7" }, { accountId: SALES, amount: "10.50", taxCodeId: VAT }]);
  assert.deepEqual([report().reconciliation.outputDifferenceMinor, report().reconciliation.inputDifferenceMinor], [0, 0]);
  const file = generateFtaAuditFile(b, u, { dateFrom: "2026-01-01", dateTo: "2026-03-31" }).csvContent;
  const supplies = file.slice(file.indexOf("SupDataStart"), file.indexOf("SupDataEnd"));
  assert.ok(!supplies.includes("37500.00") && supplies.includes("1000.00"));
  agrees();
});

test("migration 96 takes only those rows out: every VAT total stays, the audit file is shorter by them", () => {
  const { b, sqlite, save, all } = books();
  const owner = save("money_in", [{ accountId: EQUITY, amount: "375" }]);
  const mixed = save("money_out", [{ accountId: VAT_OUT, amount: "50" }, { accountId: OPERATING, amount: "10" }, { accountId: OPERATING, amount: "21", taxCodeId: VAT }]);
  const gone = save("money_in", [{ accountId: EQUITY, amount: "99" }]);
  save("money_in", [{ accountId: EQUITY, amount: "5", taxCodeId: EXEMPT }]);
  // As they were written before: a row for every line, and the pair of a void one.
  const old = sqlite.prepare(`INSERT INTO tax_entries (id, tax_date, source_type, source_id, source_line_id, source_number, party_name, tax_code_id, tax_code_name, rate_basis_points, vat_category, direction, net_amount_minor, vat_amount_minor, base_net_minor, created_at)
    SELECT lower(hex(randomblob(16))), ?, ?, l.bank_transaction_id, l.id, 'BT', 'Owner', l.tax_code_id, 'Out of Scope', 0, 'out_of_scope', 'sales', ? * l.net_amount_minor, 0, ? * l.net_amount_minor, '2026' FROM bank_transaction_lines l
    INNER JOIN accounts a ON a.id = l.account_id WHERE l.bank_transaction_id = ? AND a.type NOT IN ('income', 'expense')`);
  for (const id of [owner, mixed, gone]) old.run(DAY, "bank_transaction", 1, 1, id);
  old.run(DAY, "bank_transaction_void", -1, -1, gone);
  const periodId = createVatPeriod(b, u, { periodReference: "Q1", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28", notes: "" } as never);
  const totals = () => { const { vat201, buckets, emirateBreakdown, netVatMinor } = getVatWorkingPaper(b, u, periodId); return { vat201, buckets, emirateBreakdown, netVatMinor }; };
  const fileRows = () => generateFtaAuditFile(b, u, { dateFrom: "2026-01-01", dateTo: "2026-03-31" }).csvContent.split("\n").filter((row) => row.includes(",BT")).length;
  const [before, rowsBefore, keptBefore] = [totals(), fileRows(), all("SELECT id FROM tax_entries WHERE source_number <> 'BT' ORDER BY id")];
  migrateWalkthroughRepairs(sqlite);
  assert.deepEqual(totals(), before);
  assert.equal(rowsBefore - fileRows(), 4);
  assert.deepEqual(all("SELECT id FROM tax_entries ORDER BY id"), keptBefore);
  migrateWalkthroughRepairs(sqlite);
  assert.equal(all("SELECT id FROM tax_entries").length, keptBefore.length, "twice is once");
});

test("a posted expense is changed under its number: ledger, VAT, project and bank line follow, one change after the other", () => {
  const { b, save, read, edit, balance, vat, entries, bankLine, lineStatus, bank, bankOf, pluck, agrees } = books();
  const project = createProject(b, u, { name: "Site", code: "S", customerId: "", status: "active" } as never) as unknown as string | { id: string };
  const projectId = typeof project === "string" ? project : project.id;
  const id = save("money_out", [{ accountId: OPERATING, amount: "105", taxCodeId: VAT }], { contactName: "Fuel station" });
  const number = read(id).transaction.transaction_number;
  const match = () => { const line = bankLine(String(read(id).transaction.date), `-${Number(read(id).transaction.total_minor) / 100}`); confirmStatementMatch(b, u, line, "bank_transaction", id); return line; };
  let line = match();
  const costs = (account: string) => balance(account);
  const oneLine = (change: object) => edit(id, (now) => ({ lines: [{ ...now.lines[0]!, ...change }] }));

  // Words alone: no entry, no new VAT row, the bank line stays; the VAT row takes the name.
  edit(id, (now) => ({ contactName: "Petrol station", reference: "R-1", description: "Diesel", lines: [{ ...now.lines[0]!, description: "Van" }] }));
  assert.deepEqual([entries(id).length, lineStatus(line), read(id).lines[0]!.description, pluck("SELECT party_name FROM tax_entries WHERE source_id = ?", id)], [1, "matched", "Van", "Petrol station"]);

  // Amount: the bank line is free again.
  oneLine({ amount: "210" });
  assert.deepEqual([costs(OPERATING), balance(VAT_IN), balance(bank.ledger), vat(id).rows, vat(id).sum], [20_000, 1_000, -21_000, [[DAY, "standard", 20_000, 1_000]], [20_000, 1_000]]);
  assert.deepEqual(entries(id), [["bank_transaction", DAY]], "one entry, however often it is edited");
  assert.equal(lineStatus(line), "unmatched");

  // Day: earlier keeps the bank line, past its line frees it.
  line = match();
  edit(id, { date: "2026-03-05" });
  assert.deepEqual([lineStatus(line), balance(OPERATING, DAY), balance(OPERATING, "2026-03-05"), vat(id).rows[0]![0]], ["matched", 0, 20_000, "2026-03-05"]);
  edit(id, { date: "2026-04-02" });
  assert.deepEqual([lineStatus(line), balance(OPERATING), vat(id).sum], ["unmatched", 20_000, [20_000, 1_000]]);

  // What it was for, the VAT and the project: the money is the same, so the bank line stays.
  line = match();
  oneLine({ accountId: COSTS });
  assert.deepEqual([costs(OPERATING), costs(COSTS)], [0, 20_000]);
  oneLine({ taxCodeId: NO_VAT });
  assert.deepEqual([costs(COSTS), balance(VAT_IN), vat(id).rows, vat(id).sum], [21_000, 0, [["2026-04-02", "out_of_scope", 21_000, 0]], [21_000, 0]]);
  oneLine({ projectId });
  assert.equal(pluck("SELECT SUM(debit_minor - credit_minor) FROM journal_lines WHERE project_id = ?", projectId), 21_000);
  oneLine({ accountId: EQUITY });
  assert.deepEqual([vat(id).rows, vat(id).sum], [[], [0, 0]], "no longer a purchase");
  assert.equal(lineStatus(line), "matched");

  // Another account of ours, and in instead of out.
  const second = bankOf("Second");
  edit(id, { bankAccountId: second.id });
  assert.deepEqual([balance(bank.ledger), balance(second.ledger), lineStatus(line)], [0, -21_000, "unmatched"]);
  edit(id, { type: "money_in" });
  assert.deepEqual([balance(second.ledger), read(id).transaction.transaction_number, read(id).transaction.document_status], [21_000, number, "posted"]);
  assert.equal(getBankTransactionHistory(b, u, second.id).length, 1, "the account shows what stands now");
  assert.match(String(pluck("SELECT summary FROM activity_logs WHERE entity_id = ? ORDER BY rowid DESC LIMIT 1", id)), new RegExp(`^Updated receipt ${number}; journal entry JE-\\S+ updated$`));

  // Void takes back what stands, and nothing more.
  T.voidBankTransaction(b, u, id);
  assert.deepEqual([balance(second.ledger), balance(EQUITY), vat(id).sum], [0, 0, [0, 0]]);
  assert.throws(() => edit(id, { description: "x" }), /A cancelled receipt can’t be edited\. Duplicate it instead\./);
  agrees();
});

test("two tabs, a zero, and who may", async () => {
  const { b, save, read, edit, entries } = books();
  const id = save("money_out", [{ accountId: OPERATING, amount: "10" }]);
  const opened = String(read(id).transaction.updated_at);
  edit(id, { version: opened, reference: "First" });
  assert.throws(() => edit(id, { version: opened, reference: "Second" }), /changed this payment/);
  assert.throws(() => edit(id, (now) => ({ lines: [{ ...now.lines[0]!, amount: "0" }] })), /greater than zero/);
  assert.throws(() => edit(id, { lines: [] }));
  const member = async (banking: string[]) => (await createAndAddBusinessUser(b, u, { name: "Clerk", email: `${Math.random()}@other.test`, password: "password123", role: "standard", capabilities: { banking } } as never)).userId;
  const clerk = await member(["view", "create", "edit"]);
  assert.throws(() => edit(id, { reference: "x" }, clerk), /PERMISSION_DENIED/, "posted money needs the right to post");
  assert.throws(() => T.saveBankTransaction(b, clerk, T.bankTransactionToInput(read(id)), "draft", id), /PERMISSION_DENIED/);
  assert.deepEqual([read(id).transaction.document_status, entries(id).length], ["posted", 1]);
});

test("a closed month, a finalized VAT return and a completed reconciliation hold the figures, never the words", () => {
  const { b, save, read, edit, vat, bank, bankLine, bankOf, pluck, agrees, balance } = books();
  const taxed = save("money_out", [{ accountId: OPERATING, amount: "2" }, { accountId: OPERATING, amount: "105", taxCodeId: VAT }]);
  const plain = save("money_out", [{ accountId: OPERATING, amount: "30" }]);
  const owner = save("money_in", [{ accountId: EQUITY, amount: "500" }]);
  const lockOf = (id: string) => T.bankTransactionEditLock(b, u, read(id).transaction);
  const first = (id: string, change: object) => edit(id, (now) => ({ lines: [{ ...now.lines[0]!, ...change }, ...now.lines.slice(1)] }));
  assert.equal(lockOf(taxed), null);

  const periodId = createVatPeriod(b, u, { periodReference: "Q1", startDate: "2026-01-01", endDate: "2026-03-31", filingDueDate: "2026-04-28", notes: "" } as never);
  finalizeVatPeriod(b, u, periodId);
  // The line without VAT stands first: the document is in the return all the same.
  assert.match(lockOf(taxed)!, /^This VAT period is finalized\. Only the name, reference and descriptions can be changed\. For the rest, reopen the VAT period, or record the difference as a new payment\.$/);
  assert.throws(() => first(taxed, { amount: "3" }), /This VAT period is finalized/);
  assert.throws(() => first(plain, { taxCodeId: VAT }), /finalized/, "nothing new goes into it");
  edit(taxed, { contactName: "Shop" });
  assert.equal(pluck("SELECT COUNT(*) FROM tax_entries WHERE source_id = ? AND party_name IS NOT NULL", taxed), 0, "the return keeps the rows it was made from");
  first(plain, { amount: "31" });
  first(owner, { amount: "510" });
  const before = vat(taxed);
  const recode = (id: string, action: object) => recodeSelectedLines(b, u, { action, lines: read(id).lines.map((line) => ({ lineId: String(line.id), sourceType: "bank_transaction", sourceId: id })) } as never);
  recode(taxed, { type: "account", targetAccountId: COSTS });
  assert.deepEqual([vat(taxed), balance(COSTS), balance(VAT_IN)], [before, 10_200, 500], "Find & recode moves the cost, the return's rows stay");

  const other = bankOf("Reconciled");
  const held = save("money_in", [{ accountId: SALES, amount: "70" }], { bankAccountId: other.id });
  confirmStatementMatch(b, u, bankLine(DAY, "70", other), "bank_transaction", held);
  const reconciliation = startReconciliation(b, u, other.id, { statementDate: "2026-03-31", statementEndingBalance: "70.00" } as never);
  completeReconciliation(b, u, other.id, reconciliation);
  assert.ok(getBankMatch(b, u, "bank_transaction", held)?.reconciliation, "its form says so (BankMatchNote)");
  for (const change of [{ date: "2026-03-09" }, { date: "2026-04-09" }, { bankAccountId: bank.id }, { type: "money_out", lines: [{ accountId: OPERATING, taxCodeId: NO_VAT, amount: "70" }] }]) assert.throws(() => edit(held, change), /Date, account and amount can't be changed\. It is in the reconciliation of 31 Mar 2026/);
  assert.throws(() => first(held, { amount: "71" }), /Date, account and amount can't be changed\. It is in the reconciliation of 31 Mar 2026/);
  first(held, { accountId: EQUITY });
  assert.equal(getBankTransactionHistory(b, u, other.id)[0]!.reconciled, 1, "what it was for is not the bank's business; the entry stays reconciled");
  assert.equal(pluck("SELECT je.source_type FROM bank_reconciliation_items i INNER JOIN journal_entries je ON je.id = i.journal_entry_id"), "bank_transaction");

  setFinancialLockDate(b, u, "2026-03-31");
  assert.match(lockOf(plain)!, /^Books are closed up to \d\d \w+ \d{4}\. Only the name, reference and descriptions can be changed\. For the rest, record the difference as a new payment on an open date\./);
  assert.throws(() => first(plain, { amount: "32" }), /Books are closed/);
  assert.throws(() => edit(plain, { date: "2026-04-05" }), /Books are closed/);
  edit(plain, { contactName: "Landlord", description: "Rent" });
  assert.equal(read(plain).transaction.contact_name, "Landlord");
  setFinancialLockDate(b, u, null);
  const late = save("money_out", [{ accountId: OPERATING, amount: "5" }], { date: "2026-04-05" }, "draft");
  setFinancialLockDate(b, u, "2026-04-30");
  edit(late, { date: "2026-05-02" });
  assert.equal(read(late).transaction.document_status, "posted", "a draft left in a closed month moves out of it");
  agrees();
});

test("the form offers what saving takes: active accounts, and on a posted one those it has", () => {
  const { b, save, read, edit, bankOf, sqlite, balance } = books();
  const [oldAccount, spare] = ["Old rent", "Spare"].map((name) => { const created = createAccount(b, u, { name, groupId: "grp-operating-expenses" } as never) as unknown as string | { id: string }; return typeof created === "string" ? created : created.id; });
  const second = bankOf("Old bank");
  const posted = save("money_out", [{ accountId: oldAccount!, amount: "10" }], { bankAccountId: second.id });
  const draft = save("money_out", [{ accountId: oldAccount!, amount: "10" }], { bankAccountId: second.id }, "draft");
  updateAccount(b, u, oldAccount!, { name: "Old rent", groupId: "grp-operating-expenses", isActive: false });
  setBankAccountsActive(b, u, [second.id], false);
  const form = getBankTransactionFormData(b, u);
  const ids = (data: typeof form) => data.counterAccounts.map((account) => account.id);
  assert.ok(ids(form).includes(spare!) && !ids(form).includes(oldAccount!));
  assert.equal(form.counterAccounts.filter(({ id }) => sqlite.prepare("SELECT 1 FROM accounts WHERE id = ? AND (is_active = 0 OR subtype IN ('bank', 'cash', 'accounts_receivable', 'accounts_payable'))").get(id)).length, 0);
  // Every one offered can be saved.
  for (const { id } of form.counterAccounts) save("money_out", [{ accountId: id, amount: "1" }], {}, "draft");
  const own = getBankTransactionFormData(b, u, read(posted));
  assert.ok(ids(own).includes(oldAccount!) && own.bankAccounts.some((account) => account.id === second.id));
  edit(posted, (now) => ({ lines: [{ ...now.lines[0]!, amount: "12" }] }));
  assert.equal(balance(oldAccount!), 1_200);
  const opened = offeredInput(T.bankTransactionToInput(read(draft)), form);
  assert.deepEqual([opened.bankAccountId, opened.lines[0]!.accountId, opened.lines[0]!.taxCodeId], ["", "", NO_VAT], "a draft asks for others");
  assert.throws(() => T.postDraftBankTransaction(b, u, draft), /Choose an active bank account/);
});

test("a copy is for today, also of a void one: without reference, bank line or typed rate", () => {
  const { b, save, bankOf, bankLine, bank } = books();
  const line = bankLine(DAY, "-105");
  const id = save("money_out", [{ accountId: OPERATING, amount: "100", description: "Rent" }, { accountId: COSTS, amount: "5" }], { reference: "TT-1", contactName: "Landlord", statementLineId: line });
  T.voidBankTransaction(b, u, id);
  const copy = (of: string, type: "money_in" | "money_out" = "money_out") => copiedBankTransactionInput(b, u, getBankTransactionFormData(b, u), of, type);
  const { lines, ...head } = copy(id)!;
  assert.deepEqual([head.date, head.reference, head.contactName, head.statementLineId, head.bankAccountId, lines.map((row) => [row.accountId, row.description, row.amount])],
    [getBusinessTodayIso(), "", "Landlord", "", bank.id, [[OPERATING, "Rent", "100.00"], [COSTS, "", "5.00"]]]);
  assert.equal(copy(id, "money_in"), null, "a payment is no receipt");
  assert.equal(copy("nothing"), null);
  const dollars = bankOf("Dollars", "USD");
  const typed = save("money_out", [{ accountId: OPERATING, amount: "10" }], { bankAccountId: dollars.id, exchangeRateToBase: "3.7", exchangeRateSource: "Typed" });
  assert.deepEqual([copy(typed)!.exchangeRateToBase, copy(typed)!.exchangeRateSource], ["", ""]);
});

test("a foreign account: the rate stays on an edit, another day or VAT brings its own", () => {
  const { b, save, read, edit, bankOf, balance, vat, bank, agrees } = books();
  const dollars = bankOf("Dollars", "USD");
  for (const [rateDate, rateToBase] of [["2026-03-01", "3.60"], ["2026-03-20", "3.70"]]) saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "Manual" });
  const id = save("money_out", [{ accountId: OPERATING, amount: "100" }], { bankAccountId: dollars.id });
  const rate = () => Number(read(id).transaction.exchange_rate_to_base);
  assert.deepEqual([rate(), balance(OPERATING)], [3.6, 36_000]);
  saveExchangeRate(b, u, { currencyCode: "USD", rateDate: "2026-03-05", rateToBase: "3.65", source: "Manual" });
  edit(id, (now) => ({ lines: [{ ...now.lines[0]!, amount: "200" }] }));
  assert.deepEqual([rate(), balance(OPERATING), balance(dollars.ledger)], [3.6, 72_000, -72_000], "a rate added since changes nothing");
  edit(id, { date: "2026-03-25", exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "" });
  assert.deepEqual([rate(), balance(OPERATING)], [3.7, 74_000]);
  edit(id, (now) => ({ exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "", lines: [{ ...now.lines[0]!, taxCodeId: VAT }] }));
  assert.equal(rate(), 3.6725, "with VAT the Central Bank's");
  assert.equal(vat(id).sum![0]! + vat(id).sum![1]!, 73_450);
  edit(id, { bankAccountId: bank.id, exchangeRateToBase: "", exchangeRateDate: "", exchangeRateSource: "" });
  assert.deepEqual([rate(), balance(dollars.ledger), balance(bank.ledger), balance(OPERATING) + balance(VAT_IN)], [1, 0, -20_000, 20_000]);
  T.voidBankTransaction(b, u, id);
  assert.deepEqual([balance(OPERATING), balance(VAT_IN), balance(bank.ledger)], [0, 0, 0]);
  agrees();
});

test("a transfer from euros to dirhams, edited and voided: the exchange result goes back exactly", () => {
  const { b, pluck, bankOf, bank, balance, bankLine, lineStatus, entries, agrees, all } = books();
  const euros = bankOf("Euros", "EUR");
  saveExchangeRate(b, u, { currencyCode: "EUR", rateDate: "2026-03-01", rateToBase: "4.30", source: "Manual" });
  const [gain, loss] = [pluck<string>("SELECT realized_fx_gain_account_id FROM business_accounting_settings"), pluck<string>("SELECT realized_fx_loss_account_id FROM business_accounting_settings")];
  const start = { fromBankAccountId: euros.id, toBankAccountId: bank.id, date: DAY, amount: "100", toAmount: "425", reference: "", description: "" };
  const id = X.createBankTransfer(b, u, start);
  const now = () => X.bankTransferToInput(X.getBankTransfer(b, u, id)!);
  const books4 = () => [balance(euros.ledger), balance(bank.ledger), balance(gain), balance(loss), pluck<number>("SELECT COALESCE(SUM(currency_amount_minor), 0) FROM journal_lines WHERE account_id = ?", euros.ledger)];
  assert.deepEqual(books4(), [-43_000, 42_500, 0, 500, -10_000]);
  const out = bankLine(DAY, "-100", euros), arrived = bankLine(DAY, "425");
  confirmStatementMatch(b, u, out, "bank_transfer", id);
  confirmStatementMatch(b, u, arrived, "bank_transfer", id);

  X.updateBankTransfer(b, u, id, { ...now(), description: "To dirhams", reference: "TT" });
  assert.deepEqual([entries(id).length, lineStatus(out), lineStatus(arrived)], [1, "matched", "matched"], "words alone");
  X.updateBankTransfer(b, u, id, { ...now(), toAmount: "435" });
  assert.deepEqual(books4(), [-43_000, 43_500, -500, 0, -10_000], "a gain now, and nothing left of the loss");
  assert.deepEqual([lineStatus(out), lineStatus(arrived)], ["matched", "unmatched"], "only the side that changed is free again");
  const stale = now();
  X.updateBankTransfer(b, u, id, { ...now(), amount: "200", toAmount: "850", date: "2026-03-12" });
  assert.deepEqual(books4(), [-86_000, 85_000, 0, 1_000, -20_000]);
  assert.equal(lineStatus(out), "unmatched");
  assert.throws(() => X.updateBankTransfer(b, u, id, { ...stale, reference: "x" }), /changed this transfer/);
  assert.throws(() => X.updateBankTransfer(b, u, id, { ...now(), toBankAccountId: euros.id }), /must differ/);
  assert.deepEqual(all("SELECT date, source_type FROM journal_entries WHERE source_id GLOB ? OR source_id = ? ORDER BY rowid", `${id}:*`, id).map((row) => row.date), ["2026-03-12"], "one entry, on the day it has now");
  // The other way round, then in one currency.
  X.updateBankTransfer(b, u, id, { ...now(), fromBankAccountId: bank.id, toBankAccountId: euros.id, amount: "430", toAmount: "100" });
  assert.deepEqual(books4(), [43_000, -43_000, 0, 0, 10_000]);
  const cash = bankOf("Third");
  setFinancialLockDate(b, u, "2026-03-31");
  assert.match(X.bankTransferEditLock(b, u, id)!, /^Books are closed up to \d\d \w+ \d{4}\. Only the reference and description can be changed/);
  assert.throws(() => X.updateBankTransfer(b, u, id, { ...now(), toBankAccountId: cash.id }), /Books are closed/);
  X.updateBankTransfer(b, u, id, { ...now(), reference: "TT-2" });
  setFinancialLockDate(b, u, null);
  X.voidBankTransfer(b, u, id);
  assert.deepEqual(books4(), [0, 0, 0, 0, 0]);
  assert.throws(() => X.updateBankTransfer(b, u, id, now()), /A cancelled transfer can’t be edited/);
  const copy = X.bankTransferToInput(X.getBankTransfer(b, u, id)!, { copy: true });
  assert.deepEqual([copy.version, copy.date, copy.amount, copy.toAmount, copy.reference, copy.description], [undefined, getBusinessTodayIso(), "430.00", "100.00", "", "To dirhams"]);
  agrees();
});

test("a draft of other money takes a draft number, so a deleted one leaves no hole", () => {
  const { b, sqlite, save, read, pluck } = books();
  const number = (id: string) => String(read(id).transaction.transaction_number);
  const receipts = sqlite.prepare("SELECT receipt_draft_next_number FROM business_accounting_settings").pluck();
  const out = save("money_out", [{ accountId: OPERATING, amount: "1" }], {}, "draft"), into = save("money_in", [{ accountId: SALES, amount: "1" }], {}, "draft");
  const [outPrefix, inPrefix, final] = ["supplier_payment_draft_prefix", "receipt_draft_prefix", "bank_transaction_prefix"].map((column) => pluck<string>(`SELECT ${column} FROM business_accounting_settings`));
  assert.ok(number(out).startsWith(outPrefix!) && number(into).startsWith(inPrefix!), `${number(out)} ${number(into)}`);
  T.deleteDraftBankTransaction(b, u, out);
  const posted = save("money_out", [{ accountId: OPERATING, amount: "1" }]);
  assert.ok(number(posted).endsWith("1") && number(posted).startsWith(final!), number(posted));
  // Numbers counted back in Settings: one a draft of other money has is passed over.
  sqlite.prepare("UPDATE business_accounting_settings SET receipt_draft_next_number = 1").run();
  const next = save("money_in", [{ accountId: SALES, amount: "1" }], {}, "draft");
  assert.notEqual(number(next), number(into));
  assert.equal(receipts.get(), 3);
  T.postDraftBankTransaction(b, u, into);
  assert.equal(Number(number(into).slice(final!.length)), Number(number(posted).slice(final!.length)) + 1, "the number comes with the posting, without a gap");
  assert.equal(pluck("SELECT source_number FROM tax_entries WHERE source_id = ?", into), number(into));
  // A draft from before has its final number already, and keeps it.
  sqlite.prepare("UPDATE bank_transactions SET transaction_number = ? WHERE id = ?").run(`${final}00077`, next);
  T.postDraftBankTransaction(b, u, next);
  assert.equal(number(next), `${final}00077`);
});

test("the VAT of a receipt is in the emirate its form shows: the one chosen, else the business's", () => {
  const { b, sqlite, save, read, edit, all, pluck, entries, agrees } = books();
  const [AJMAN, DUBAI] = ["ajman", "dubai"];
  /** Of each VAT row now, on the page, and what the return shows of every emirate. */
  const now = (id: string) => [all("SELECT supply_emirate FROM tax_entries WHERE source_type = 'bank_transaction' AND source_id = ? ORDER BY net_amount_minor", id).map((row) => row.supply_emirate), read(id).transaction.supply_emirate];
  const perEmirate = () => Object.fromEntries(all("SELECT supply_emirate, SUM(vat_amount_minor) AS vat FROM tax_entries GROUP BY 1 HAVING vat <> 0").map((row) => [row.supply_emirate, row.vat]));
  const id = save("money_in", [{ accountId: SALES, amount: "1050", taxCodeId: VAT }], { supplyEmirate: AJMAN });
  assert.deepEqual([now(id), perEmirate()], [[[AJMAN], AJMAN], { ajman: 5_000 }]);
  edit(id, { supplyEmirate: "" });
  assert.deepEqual([now(id), perEmirate()], [[[DUBAI], DUBAI], { dubai: 5_000 }], "back to the business's");
  assert.equal(entries(id).length, 1);
  edit(id, { supplyEmirate: "" });
  edit(id, { supplyEmirate: DUBAI, reference: "R" });
  assert.equal(read(id).edits, 2, "the same one said twice is no change; the reference is");

  // The business moves: what is posted stays where it was, whatever else is changed, until somebody chooses.
  sqlite.prepare("UPDATE business_tax_settings SET default_supply_emirate = 'sharjah'").run();
  edit(id, (input) => ({ lines: [{ ...input.lines[0]!, amount: "2100" }] }));
  assert.deepEqual([now(id), perEmirate()], [[[DUBAI], DUBAI], { dubai: 10_000 }]);
  // One posted before the emirate was written on it: only its VAT row says it.
  const forget = () => sqlite.prepare("UPDATE bank_transactions SET supply_emirate = NULL WHERE id = ?").run(id);
  forget();
  assert.equal(T.bankTransactionToInput(read(id)).supplyEmirate, DUBAI);
  edit(id, { reference: "words" });
  assert.deepEqual([now(id), entries(id).length], [[[DUBAI], DUBAI], 1]);
  forget();
  recodeSelectedLines(b, u, { action: { type: "account", targetAccountId: EQUITY }, lines: [{ lineId: String(read(id).lines[0]!.id), sourceType: "bank_transaction", sourceId: id }] });
  assert.deepEqual([now(id), perEmirate()], [[[DUBAI], DUBAI], { dubai: 10_000 }], "Find & recode asks nobody, so it keeps it");
  forget();
  edit(id, { supplyEmirate: "" });
  assert.deepEqual([now(id), perEmirate()], [[["sharjah"], "sharjah"], { sharjah: 10_000 }]);

  // Without the standard rate there is no emirate to say.
  edit(id, (input) => ({ supplyEmirate: AJMAN, lines: [{ ...input.lines[0]!, taxCodeId: NO_VAT }] }));
  assert.deepEqual([now(id), perEmirate()], [[[], null], {}]);
  edit(id, (input) => ({ lines: [{ ...input.lines[0]!, accountId: SALES, taxCodeId: VAT }] }));
  assert.deepEqual(now(id), [["sharjah"], "sharjah"]);
  // No default any more: it is asked for, not guessed from what it had.
  sqlite.prepare("UPDATE business_tax_settings SET default_supply_emirate = NULL").run();
  assert.throws(() => edit(id, { supplyEmirate: "" }), /Choose the supply Emirate/);
  const draft = save("money_in", [{ accountId: SALES, amount: "105", taxCodeId: VAT }], { supplyEmirate: AJMAN }, "draft");
  T.postDraftBankTransaction(b, u, draft);
  assert.deepEqual(now(draft), [[AJMAN], AJMAN]);
  // Posted without one while not registered: words stay words when the business has one later.
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 0").run();
  const none = save("money_in", [{ accountId: SALES, amount: "105", taxCodeId: VAT }]);
  sqlite.prepare("UPDATE business_tax_settings SET vat_registered = 1, default_supply_emirate = 'dubai'").run();
  setFinancialLockDate(b, u, "2026-03-31");
  edit(none, { reference: "words" });
  assert.deepEqual([now(none), entries(none).length], [[[null], null], 1]);
  setFinancialLockDate(b, u, null);
  edit(none, (input) => ({ lines: [{ ...input.lines[0]!, amount: "210" }] }));
  assert.deepEqual(now(none), [[DUBAI], DUBAI]);
  assert.equal(pluck("SELECT COUNT(*) FROM vat_data_review WHERE source_id = ?", none), 0);
  agrees();
});

test("a tax date left on money without VAT changes nothing until the day changes", () => {
  const { b, sqlite, save, read, edit, entries, balance, bankOf, agrees } = books();
  /** As the form sends it: without a taxed line the tax date is left out. */
  const FORM = { taxDate: "" };
  const id = save("money_out", [{ accountId: OPERATING, amount: "30" }], { taxDate: "2026-02-10" });
  const dates = () => [read(id).transaction.date, read(id).transaction.tax_date];
  setFinancialLockDate(b, u, "2026-03-31");
  edit(id, { ...FORM, description: "Rent" });
  assert.deepEqual([read(id).transaction.description, dates(), entries(id).length], ["Rent", [DAY, "2026-02-10"], 1]);
  assert.throws(() => edit(id, (now) => ({ ...FORM, lines: [{ ...now.lines[0]!, amount: "31" }] })), /Books are closed/);
  setFinancialLockDate(b, u, null);
  edit(id, { ...FORM, date: "2026-03-11" });
  assert.deepEqual([dates(), entries(id).length], [["2026-03-11", "2026-03-11"], 1]);
  // With VAT it is on the form, so emptied means the day itself.
  edit(id, (now) => ({ taxDate: "2026-02-10", lines: [{ ...now.lines[0]!, taxCodeId: VAT }] }));
  edit(id, { ...FORM });
  assert.deepEqual([dates(), sqlite.prepare("SELECT tax_date FROM tax_entries WHERE source_type = 'bank_transaction' AND source_id = ?").pluck().get(id)], [["2026-03-11", "2026-03-11"], "2026-03-11"]);

  // In a foreign currency the rate stays as well.
  const dollars = bankOf("Dollars", "USD");
  for (const [rateDate, rateToBase] of [["2026-02-01", "3.60"], ["2026-03-01", "3.70"]]) saveExchangeRate(b, u, { currencyCode: "USD", rateDate, rateToBase, source: "Manual" });
  const foreign = save("money_out", [{ accountId: COSTS, amount: "100" }], { bankAccountId: dollars.id, taxDate: "2026-02-10" });
  edit(foreign, { ...FORM, reference: "R" });
  assert.deepEqual([entries(foreign).length, balance(COSTS)], [1, 36_000]);
  edit(foreign, (now) => ({ ...FORM, lines: [{ ...now.lines[0]!, amount: "200" }] }));
  assert.equal(balance(COSTS), 72_000);
  agrees();
});

test("Find & recode writes the VAT rows a line needs on its new account", () => {
  const { b, save, read, vat, entries, balance, agrees } = books();
  const id = save("money_in", [{ accountId: EQUITY, amount: "100" }, { accountId: SALES, amount: "1" }]);
  const move = (targetAccountId: string) => recodeSelectedLines(b, u, { action: { type: "account", targetAccountId }, lines: [{ lineId: String(read(id).lines[0]!.id), sourceType: "bank_transaction", sourceId: id }] });
  assert.equal(vat(id).rows.length, 1);
  move(SALES);
  assert.deepEqual([vat(id).rows.length, vat(id).sum, balance(SALES), balance(EQUITY)], [2, [10_100, 0], -10_100, 0]);
  move(EQUITY);
  assert.deepEqual([vat(id).rows.length, vat(id).sum, entries(id).length], [1, [100, 0], 1]);
  agrees();
});
