import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Who earns what is for people with payroll rights only. The ledger is read by
// everyone with reports or accounting, so an entry of payroll says which
// document and which pay item, never who (name or Employee ID) and never what
// was typed on a payslip line. Entries posted by earlier releases are cleaned
// by business migration 95.
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-ledger-privacy-")), BETTER_AUTH_SECRET: "ledger-privacy-secret-0123456789-012345", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { migrateBusinessDatabase, migrateRefundDocuments } = await import("../../src/core/db/business-migrations");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { capabilitiesForPreset } = await import("../../src/core/permissions/permission-presets");
const { createAndAddBusinessUser, updateMembership } = await import("../../src/core/permissions/membership-service");
const { moduleKeys } = await import("../../src/core/permissions/module-access");
const { getJournalEntry, listDocumentJournals } = await import("../../src/modules/accounting/services/journal-query-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { getReportDrilldown } = await import("../../src/modules/reports/drilldown-service");
const { getGeneralLedger, getLedgerByAccount } = await import("../../src/modules/reports/report-service");
const { listDocuments } = await import("../../src/modules/documents/lists/document-list-sources");
const { searchBusiness } = await import("../../src/modules/search/search-service");
const { listBankEntries, pageBankEntries } = await import("../../src/modules/banking/bank-entries");
const { getReconciliationSnapshot, startReconciliation, tickEntries } = await import("../../src/modules/banking/reconciliation-service");
const { listUnmatchedMovements } = await import("../../src/modules/banking/matching-service");
const { REPORT_PRINTS } = await import("../../src/modules/reports/report-prints");
const { reportCsv } = await import("../../src/modules/reports/report-export");
const { listActivityLogs, listActivityLogValues } = await import("../../src/modules/activity-log/activity-log-service");
const { getSystemSqlite } = await import("../../src/core/db/system");
const { generateFtaAuditFile } = await import("../../src/modules/tax/faf-service");
const { periodEnd } = await import("../../src/modules/payroll/payroll-periods");
const advances = await import("../../src/modules/payroll/services/advance-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const gratuity = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { getPayslipWithLines, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { savePayslipItem } = await import("../../src/modules/payroll/services/payslip-item-service");
const { paySalaries, saveSalaryPayment, voidSalaryPayment, getSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");

const u = (await seedDemoData()).admin.id;
test.after(closeAllBusinessConnections);
const [JAN, FEB] = ["2026-01", "2026-02"];
const BONUS = "item-bonus-commission";
/** Anything that says who: the names, the Employee IDs and the note typed on the bonus. */
const PRIVATE = /Zebedee|Smith|Yolanda|EMP|Z-|sales prize/;

/** A business where every kind of payroll entry is posted, changed and voided. */
function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const bankAccountId = saveBankAccount(b, u, { name: "Bank", currencyCode: "AED", isActive: true } as never) as string;
  const employee = (person: string, code: string | undefined, basicMinor: number) => saveEmployee(b, u, { name: person, code, joiningDate: "2020-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: basicMinor }] } as never);
  const zebedee = employee("Zebedee Smith (Sr)", "Z-1 (HQ)", 1_256_789);
  const yolanda = employee("Yolanda", undefined, 700_000);
  const month = (period: string) => savePayrollMonth(b, u, { period, date: periodEnd(period), post: true, rows: getPayrollMonth(b, u, period).rows.map((row) => ({ employeeId: row.employeeId, netMinor: row.netMinor })) } as never).payslipIds;
  const advance = (employeeId: string, deductFrom = JAN) => advances.saveAdvance(b, u, { employeeId, date: "2026-01-05", amountMinor: 50_000, monthlyDeductionMinor: 10_000, deductFrom, bankAccountId } as never, "post");

  const taken = advance(zebedee);
  advances.saveAdvance(b, u, { id: taken, employeeId: zebedee, date: "2026-01-06", amountMinor: 60_000, monthlyDeductionMinor: 10_000, deductFrom: JAN, bankAccountId } as never, "post");
  advances.voidAdvance(b, u, advance(yolanda, FEB));
  advances.recordAdvanceRepayment(b, u, taken, { date: "2026-01-20", amountMinor: 5_000, bankAccountId } as never);
  saveEntries(b, u, { period: JAN, rows: [{ employeeId: zebedee, items: { [BONUS]: { amountMinor: 33_333, note: "Zebedee sales prize" } } }] });
  gratuity.postGratuityAccrual(b, u, JAN);
  const january = month(JAN);
  const february = month(FEB);
  const net = (id: string) => getPayslipWithLines(b, u, id)!.payslip.netAmountMinor;
  const [payment] = paySalaries(b, u, { date: "2026-02-01", groups: [{ bankAccountId, lines: january.map((payslipId) => ({ payslipId, amountMinor: net(payslipId) })) }] } as never);
  // Changed after posting, with money that changes, and voided.
  const { payslip, lines } = getPayslipWithLines(b, u, january.find((id) => getPayslipWithLines(b, u, id)!.employee.id === zebedee)!)!;
  savePayslip(b, u, { id: payslip.id, employeeId: zebedee, period: JAN, date: payslip.date, lines: lines.map((line) => (line.itemId === BONUS ? { ...line, amountMinor: line.amountMinor + 100 } : line)) } as never);
  saveSalaryPayment(b, u, { id: payment, date: "2026-02-02", bankAccountId, lines: getSalaryPayment(b, u, payment)!.lines } as never, "post");
  voidSalaryPayment(b, u, payment);
  voidPayslip(b, u, february[0]);
  // A final settlement: gratuity out of what was set aside, the rest as an expense.
  const item = sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = 'item-eosb-gratuity'").pluck().get() as string;
  savePayslip(b, u, { employeeId: yolanda, period: "2026-03", date: "2026-03-10", leavingDate: "2026-03-10", autoPost: true, lines: [{ itemId: "item-eosb-gratuity", type: "earnings", description: "Yolanda leaves", accountId: item, amountMinor: 9_000_000 }] } as never);
  return { b, sqlite, zebedee, yolanda, january, bankAccountId };
}
type Sqlite = ReturnType<typeof books>["sqlite"];
const lineTexts = (sqlite: Sqlite) => sqlite.prepare("SELECT jl.description FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id ORDER BY je.entry_number, jl.position").pluck().all() as string[];
const entryTexts = (sqlite: Sqlite) => sqlite.prepare("SELECT description FROM journal_entries ORDER BY entry_number").pluck().all() as string[];
const figures = (sqlite: Sqlite) => sqlite.prepare("SELECT je.id, je.entry_number, je.date, je.source_type, je.source_id, je.posted_at, jl.id AS line, jl.account_id, jl.debit_minor, jl.credit_minor, jl.reference, jl.position FROM journal_entries je INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id ORDER BY jl.id").all();

test("no entry of payroll says whose it is", async () => {
  const { b, sqlite, zebedee } = books("Private LLC");
  // What was in the books before an edit or a void stands in the history, in the same words.
  const kept = (sqlite.prepare("SELECT snapshot_json FROM document_history").pluck().all() as string[]).flatMap((json) => (JSON.parse(json) as { entries: { description: string; lines: { description: string }[] }[] }).entries.flatMap((entry) => [entry.description, ...entry.lines.map((line) => line.description)]));
  const texts = [...lineTexts(sqlite), ...entryTexts(sqlite), ...kept];
  assert.deepEqual(texts.filter((text) => PRIVATE.test(text)), []);
  const number = sqlite.prepare("SELECT p.payslip_number FROM payslips p WHERE p.employee_id = ? AND p.period = ?").pluck().get(zebedee, JAN);
  for (const expected of [`Salaries to pay, ${number}`, `Bonus / Commission, ${number}`, `Salary paid, ${number}`, "Employee advance ADV-0001", "Employee advance ADV-0001 paid back", `Payslip ${number}, January 2026`]) assert.ok(texts.includes(expected), `${expected}\n${texts.join("\n")}`);
  assert.ok(texts.some((text) => /, from what was set aside$/.test(text)) && texts.some((text) => /, above what was set aside$/.test(text)));
  assert.deepEqual(texts.filter((text) => /EOSB|accrual|provision|payable|journal|[[\]]/i.test(text)), [], "no words of bookkeepers, no brackets");
  // Every line carries the document's own number, a repayment that of its advance, a month of gratuity its month.
  const references = sqlite.prepare("SELECT DISTINCT je.source_type || ' ' || COALESCE(jl.reference, '-') FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id").pluck().all() as string[];
  assert.deepEqual(references.filter((text) => !/^(payslip|salary_payment|employee_advance|gratuity)\S* (PS-\d+|SAL-\d+|ADV-\d+|January 2026)$/.test(text)), []);

  assert.doesNotMatch(JSON.stringify(generateFtaAuditFile(b, u, { dateFrom: "2026-01-01", dateTo: "2026-12-31" })), PRIVATE);
});

const reader = async (b: string, preset: "accountant" | "view_only" | "hr", email: string) =>
  (await createAndAddBusinessUser(b, u, { name: preset, email, password: "password123", role: "standard", capabilities: capabilitiesForPreset(preset, moduleKeys) } as never)).userId;

test("without the right to payroll, the books have one sum for each day, wherever they are read, and the totals tie out", async () => {
  const { b, sqlite, january, bankAccountId, zebedee, yolanda } = books("One sum a day");
  // Two people on one day at the bank.
  for (const [employeeId, amountMinor] of [[zebedee, 111_100], [yolanda, 222_200]] as const) advances.saveAdvance(b, u, { employeeId, date: "2026-03-05", amountMinor, monthlyDeductionMinor: 10_000, deductFrom: "2026-04", bankAccountId } as never, "post");
  const [bookkeeper, outside] = [await reader(b, "accountant", "keeper@privacy.test"), await reader(b, "view_only", "outside@privacy.test")];
  const all = { dateFrom: "2026-01-01", dateTo: "2026-12-31" };
  // Amounts one can tell a person by: each net pay, line, payment and advance.
  const sums = new Set(sqlite.prepare("SELECT SUM(l.debit_minor) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type GLOB 'payslip*' OR e.source_type GLOB 'salary*' OR e.source_type GLOB 'employee*' GROUP BY e.date, l.account_id UNION SELECT SUM(l.credit_minor) FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type GLOB 'payslip*' OR e.source_type GLOB 'salary*' OR e.source_type GLOB 'employee*' GROUP BY e.date, l.account_id").pluck().all() as number[]);
  const single = [1_256_789, 700_000, 111_100, 222_200, ...january.map((id) => getPayslipWithLines(b, u, id)!.payslip.netAmountMinor)].filter((minor) => !sums.has(minor));
  assert.ok(single.length >= 3, "the test's own amounts are apart from the sums");
  const documents = /PS-\d|SAL-\d|ADV-\d|payslip|salary_payment|employee_advance/i;
  const told = (what: unknown, text = JSON.stringify(what)) => {
    assert.doesNotMatch(text, documents);
    assert.doesNotMatch(text, PRIVATE);
    for (const minor of single) assert.ok(!text.includes(String(minor)) && !text.includes((minor / 100).toFixed(2)), `${minor} in ${text.slice(0, 80)}`);
  };

  const filters = { dateFrom: "2026-01-02", dateTo: "2026-12-31" };
  const [full, short] = [getLedgerByAccount(b, u, filters), getLedgerByAccount(b, bookkeeper, filters)];
  const totals = (accounts: typeof full) => accounts.map(({ id, openingMinor, debitMinor, creditMinor, closingMinor }) => [id, openingMinor, debitMinor, creditMinor, closingMinor]);
  assert.deepEqual(totals(short), totals(full), "each account opens, moves and closes the same");
  assert.ok(short.flatMap((account) => account.entries).length < full.flatMap((account) => account.entries).length);
  for (const account of short) {
    const days = account.entries.filter((row) => row.source_type === "payroll").map((row) => row.date);
    assert.equal(days.length, new Set(days).size, "one a day");
  }
  told(short);
  assert.throws(() => told(full), "the check itself finds single amounts");
  assert.deepEqual(getGeneralLedger(b, u, filters).filter((row) => /^(payslip|salary|employee)/.test(row.source_type)).length > 4, true, "with the right, each entry");

  // The window behind an amount, for every kind and account a payroll entry is on.
  const accounts = sqlite.prepare("SELECT DISTINCT l.account_id FROM journal_lines l JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type GLOB 'payslip*' OR e.source_type GLOB 'salary*' OR e.source_type GLOB 'employee*'").pluck().all() as string[];
  const asked = [...accounts.flatMap((accountId) => [{ kind: "account" as const, accountId, ...all }, { kind: "cash_pnl" as const, accountId, ...all }, { kind: "cash_flow" as const, lineKey: accountId, ...all }]), { kind: "profit" as const, ...all }];
  let merged = 0;
  for (const params of asked) {
    const [mine, theirs] = [getReportDrilldown(b, bookkeeper, params), getReportDrilldown(b, u, params)];
    assert.equal(mine.totalNetMinor, theirs.totalNetMinor);
    assert.equal(mine.rows.reduce((sum, row) => sum + row.netMinor, 0), theirs.rows.reduce((sum, row) => sum + row.netMinor, 0), JSON.stringify(params));
    assert.ok(mine.rows.every((row) => row.sourceType !== "payroll" || row.href === null));
    merged += theirs.rows.length - mine.rows.length;
    told(mine);
  }
  assert.ok(merged > 0);

  // Journal: the list, its search, filters and CSV; an entry by its address; what Ctrl+K finds.
  for (const user of [bookkeeper, outside]) {
    const [mine, theirs] = [listDocuments("journal", b, user, {}, { all: true }), listDocuments("journal", b, u, {}, { all: true })];
    assert.deepEqual(mine.currencies[0].amounts, theirs.currencies[0].amounts, "the totals are the same");
    told(mine.rows);
    told(listDocuments("journal", b, user, {}).options);
    assert.equal(listDocuments("journal", b, user, { q: "PS-0" }).total, 0);
    assert.equal(listDocuments("journal", b, user, { type: "payslip" }).total, 0);
    assert.ok(listDocuments("journal", b, user, { type: "payroll" }).total > 0);
  }
  const [entryId, entryNumber] = sqlite.prepare("SELECT id, entry_number FROM journal_entries WHERE source_type = 'payslip' LIMIT 1").raw().get() as [string, string];
  assert.ok(getJournalEntry(b, u, entryId));
  assert.throws(() => getJournalEntry(b, bookkeeper, entryId), /right to view HR & payroll/);
  assert.deepEqual(listDocumentJournals(b, bookkeeper, [{ type: "payslip", id: january[0] }]), []);
  assert.equal(searchBusiness(b, u, entryNumber).some((found) => found.kind === "Journal entry"), true);
  assert.deepEqual(searchBusiness(b, bookkeeper, entryNumber), []);
  for (const text of ["Zebedee", "PS-0", "SAL-", "ADV-", "Z-1"]) assert.deepEqual(searchBusiness(b, bookkeeper, text), []);

  // The bank account, page by page, and the report with its files.
  const [bank, bankFull] = [listBankEntries(b, bookkeeper, { bankAccountId }), listBankEntries(b, u, { bankAccountId })];
  told(bank);
  assert.ok(bank.length < bankFull.length);
  assert.equal(bank[0].balance_minor, bankFull[0].balance_minor, "the balance at the end is the bank's");
  const paged = pageBankEntries(b, bookkeeper, { bankAccountId, sourceType: "salary_payment" }, { page: 1, pageSize: 10 });
  assert.deepEqual([paged.rows.length > 0, paged.rows.every((row) => row.source_type === "payroll")], [true, true]);
  assert.equal(listBankEntries(b, bookkeeper, { bankAccountId, q: "SAL-" }).length, 0);
  const context = (userId: string) => ({ businessId: b, userId, currency: "AED", query: all, day: (iso: string) => iso, startMonth: 1 });
  for (const report of ["general-ledger", "bank-transactions", "cash-flow-forecast", "trial-balance", "cash-flow-statement", "profit-loss"] as const) {
    const print = REPORT_PRINTS[report].build(context(bookkeeper) as never);
    assert.doesNotMatch(reportCsv(print), documents, report);
    if (report === "general-ledger" || report === "bank-transactions") told(null, reportCsv(print).replaceAll(",", ""));
  }

  // Reconciling: the days, and no payment by itself.
  sqlite.prepare("UPDATE bank_accounts SET is_cash_account = 0 WHERE id = ?").run(bankAccountId);
  const reconciliation = startReconciliation(b, u, bankAccountId, { statementDate: "2026-12-31", statementEndingBalance: "0" } as never);
  const snapshots = [getReconciliationSnapshot(b, bookkeeper, reconciliation), getReconciliationSnapshot(b, u, reconciliation)].map((snapshot) => snapshot!);
  told(snapshots[0]);
  assert.equal(snapshots[0].differenceMinor, snapshots[1].differenceMinor);
  told(listUnmatchedMovements(b, bookkeeper, bankAccountId));
  // A paper statement: the payroll of a day is ticked as a whole, and shows as one sum there too.
  const day = snapshots[0].outstanding.find((entry) => entry.source_type === "payroll" && entry.date === "2026-03-05")!;
  assert.equal(day.amount_minor, -333_300);
  tickEntries(b, bookkeeper, bankAccountId, reconciliation, [day.journal_entry_id], true);
  const [after, afterFull] = [getReconciliationSnapshot(b, bookkeeper, reconciliation)!, getReconciliationSnapshot(b, u, reconciliation)!];
  assert.deepEqual([after.ticked.map((entry) => entry.amount_minor), afterFull.ticked.map((entry) => entry.amount_minor).sort()], [[-333_300], [-111_100, -222_200]]);
  assert.equal(after.differenceMinor, afterFull.differenceMinor);
  assert.equal(after.differenceMinor - snapshots[0].differenceMinor, 333_300);
  told(after);
  tickEntries(b, bookkeeper, bankAccountId, reconciliation, after.ticked.map((entry) => entry.journal_entry_id), false);
  assert.equal(getReconciliationSnapshot(b, u, reconciliation)!.ticked.length, 0);

  // The audit file: the same totals, a line a day.
  const [mine, theirs] = [generateFtaAuditFile(b, bookkeeper, all), generateFtaAuditFile(b, u, all)];
  assert.deepEqual([mine.totals.glDebitMinor, mine.totals.glCreditMinor], [theirs.totals.glDebitMinor, theirs.totals.glCreditMinor]);
  assert.ok(mine.totals.glLinesCount < theirs.totals.glLinesCount);
  told(null, mine.csvContent.replaceAll("Salaries to pay", ""));

  // Somebody who had the right and lost it: what they did in payroll is gone from their activity log.
  const former = await reader(b, "hr", "former@privacy.test");
  saveEmployee(b, former, { name: "Quentin", joiningDate: "2026-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 123_400 }] } as never);
  assert.ok(listActivityLogs(b, former).logs.some((row) => row.entityType === "employee"));
  const membership = getSystemSqlite().prepare("SELECT id FROM business_memberships WHERE user_id = ? AND business_id = ?").pluck().get(former, b) as string;
  updateMembership(b, u, membership, "standard", capabilitiesForPreset("accountant", moduleKeys));
  assert.deepEqual(listActivityLogs(b, former).logs.filter((row) => /Quentin|employee/i.test(JSON.stringify(row))), []);
  assert.ok(!listActivityLogValues(b, former).types.includes("employee"));
});

test("gratuity is one entry line for the month, whoever it is for", () => {
  const { b, sqlite, zebedee } = books("Gratuity LLC");
  const run = (period: string) => sqlite.prepare(`SELECT jl.description, jl.debit_minor AS debit, jl.credit_minor AS credit FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE je.source_type = 'gratuity_accrual' AND je.source_id = (SELECT id FROM gratuity_accruals WHERE period = ? AND status = 'posted') ORDER BY jl.position`).all(period) as { description: string; debit: number; credit: number }[];
  const preview = (period: string) => gratuity.previewGratuityAccrual(b, u, period).lines.map((line) => line.amountMinor);
  const january = run(JAN);
  assert.deepEqual(january.map((line) => line.description), ["Gratuity set aside for January 2026", "Gratuity set aside for January 2026"]);
  assert.equal(january[0].debit, preview(JAN).reduce((sum, amount) => sum + amount, 0));

  // One gets more and one gives back: both sides are in the entry, and per employee it still ties to the ledger.
  sqlite.prepare("UPDATE employees SET gratuity_eligible = 0 WHERE id = ?").run(zebedee);
  const amounts = preview("2026-02");
  assert.ok(amounts.some((amount) => amount > 0) && amounts.some((amount) => amount < 0), JSON.stringify(amounts));
  gratuity.postGratuityAccrual(b, u, "2026-02");
  assert.deepEqual(run("2026-02").map((line) => line.description), ["Gratuity set aside for February 2026", "Gratuity set aside for February 2026", "Gratuity set aside too much, February 2026", "Gratuity set aside too much, February 2026"]);
  const { subledgerMinor, glMinor } = gratuity.getGratuityProvisionBalances(b, u);
  assert.equal(subledgerMinor, glMinor);
});

test("typing a note on a posted payslip changes the payslip, not the ledger", () => {
  const { b, sqlite, zebedee, january } = books("Note LLC");
  const id = january.find((entry) => getPayslipWithLines(b, u, entry)!.employee.id === zebedee)!;
  const before = figures(sqlite);
  const { payslip, lines } = getPayslipWithLines(b, u, id)!;
  savePayslip(b, u, { id, employeeId: zebedee, period: JAN, date: payslip.date, lines: lines.map((line) => (line.itemId === BONUS ? { ...line, description: "Zebedee, for the big sale" } : line)) } as never);
  assert.ok(getPayslipWithLines(b, u, id)!.lines.some((line) => line.description === "Zebedee, for the big sale"));
  assert.deepEqual(figures(sqlite), before);
});

/** The clean texts of v95, before payroll said them in plain words. */
function writeAsV95(sqlite: Sqlite) {
  const setLine = sqlite.prepare("UPDATE journal_lines SET description = ? WHERE id = ?");
  for (const line of sqlite.prepare("SELECT jl.id, jl.description, jl.debit_minor > 0 AS isDebit, je.source_type AS type FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id").all() as { id: string; description: string; isDebit: number; type: string }[]) {
    const isReversal = line.description.startsWith("Reversal: ");
    const text = line.description.replace("Reversal: ", "");
    const first = Boolean(line.isDebit) !== isReversal;
    const [, item, number, rest] = /^(.*), (PS-\d+)(?:, (from|above) what was set aside)?$/.exec(text) ?? [];
    const old = !line.type.startsWith("payslip") ? text.replace(/^Salary paid, /, "Salary paid ").replace(/^Employee advance (\S+)( paid back)?$/, (_, advance, back) => (back ? `Repayment of ${first ? "employee advance " : ""}${advance}` : `${first ? "Advance" : "Employee advance"} ${advance}`)).replace(/^Gratuity set aside for January 2026$/, first ? `Gratuity accrual ${JAN}` : `EOSB provision ${JAN}`)
      : item === "Salaries to pay" ? `Net Salary Payable (${number})` : `[${first ? "Earnings" : "Deduction"}] ${item} (${number})${rest === "from" ? " - from EOSB provision" : rest ? " - in excess of provision" : ""}`;
    setLine.run(`${isReversal ? "Reversal: " : ""}${old}`, line.id);
  }
  const setEntry = sqlite.prepare("UPDATE journal_entries SET description = ? WHERE id = ?");
  for (const entry of sqlite.prepare("SELECT id, description FROM journal_entries WHERE source_type LIKE 'payslip%'").all() as { id: string; description: string }[]) {
    setEntry.run(entry.description.replace(/^Payslip (\S+), .*, cancelled$/, "Reverse Payslip $1").replace(/^Payslip /, "Payroll: "), entry.id);
  }
}

/** Texts as an earlier release wrote them: `who` is the full name until v92 (27fe8c88), then the Employee ID or, without one, the payslip number. */
function writeAsBefore(sqlite: Sqlite, release: "v92" | "v94") {
  const people = new Map((sqlite.prepare("SELECT p.id, e.name, COALESCE(e.code, p.payslip_number) AS code FROM payslips p INNER JOIN employees e ON e.id = p.employee_id").all() as { id: string; name: string; code: string }[]).map((row) => [row.id, row]));
  const who = (sourceId: string) => people.get(sourceId.replace(/:\d+$/, ""))![release === "v92" ? "name" : "code"];
  const setLine = sqlite.prepare("UPDATE journal_lines SET description = ? WHERE id = ?");
  for (const line of sqlite.prepare("SELECT jl.id, jl.description, je.source_type AS type, je.source_id AS sourceId FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type LIKE 'payslip%' OR je.source_type LIKE 'employee_advance%' OR je.source_type LIKE 'salary_payment%' OR je.source_type LIKE 'gratuity%'").all() as { id: string; description: string; type: string; sourceId: string }[]) {
    let text = line.description;
    if (line.type.startsWith("payslip")) text = text.replace(/\([^()]*\)( - (?:from|in)|$)/, (_, rest) => `(${who(line.sourceId)})${rest}`).replace("Bonus / Commission", "Bonus / Commission: Zebedee sales prize (2025)").replace("End of Service Gratuity", "Yolanda leaves");
    else if (line.type.startsWith("gratuity")) text = `${text}: ${release === "v92" ? "Zebedee Smith (Sr) (Z-1 (HQ))" : "Z-1 (HQ)"}`;
    else if (/^(Reversal: )?(Advance|Repayment of ADV|Salary paid)/.test(text)) text = `${text} (Z-1 (HQ))`;
    setLine.run(text, line.id);
  }
  const setEntry = sqlite.prepare("UPDATE journal_entries SET description = ? WHERE id = ?");
  for (const entry of sqlite.prepare("SELECT je.id, je.description, je.source_type AS type, je.source_id AS sourceId FROM journal_entries je WHERE je.source_type IN ('payslip', 'payslip_superseded', 'payslip_void')").all() as { id: string; description: string; type: string; sourceId: string }[]) {
    if (entry.type === "payslip_void") { if (release === "v92") setEntry.run(`${entry.description} (${who(entry.sourceId)})`, entry.id); continue; }
    const [, number, month, rest] = /^Payroll: (\S+?)(, \w+ \d{4})( \(superseded.*\))?$/.exec(entry.description)!;
    setEntry.run(`Payroll: ${number} - ${who(entry.sourceId)}${release === "v92" ? "" : month}${rest ?? ""}`, entry.id);
  }
}

for (const release of ["v92", "v94"] as const) {
  test(`entries posted by ${release} lose the names, and nothing else changes`, () => {
    const { b, sqlite } = books(`Upgraded ${release} LLC`);
    writeAsV95(sqlite);
    const [lines, entries, amounts] = [lineTexts(sqlite), entryTexts(sqlite), figures(sqlite)];
    writeAsBefore(sqlite, release);
    assert.ok([lineTexts(sqlite), entryTexts(sqlite)].every((texts) => texts.some((text) => PRIVATE.test(text))));

    sqlite.exec("DELETE FROM schema_migrations WHERE version >= 95");
    migrateBusinessDatabase(sqlite, `${release} copy`);
    assert.deepEqual(lineTexts(sqlite), lines);
    assert.deepEqual(entryTexts(sqlite), release === "v92" ? entries.map((text) => text.replace(/^(Payroll: \S+), \w+ \d{4}/, "$1")) : entries);
    assert.deepEqual(figures(sqlite), amounts);
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
    assert.equal(getBusinessDb(b, u).sqlite, sqlite);

    // Running it again changes nothing.
    const after = [lineTexts(sqlite), entryTexts(sqlite)];
    migrateRefundDocuments(sqlite);
    assert.deepEqual([lineTexts(sqlite), entryTexts(sqlite)], after);
  });
}

test("a payslip item renamed or a payslip changed since: the name still goes", () => {
  const { b, sqlite } = books("Renamed LLC");
  const entry = sqlite.prepare("SELECT jl.id, je.source_id AS payslip FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id WHERE je.source_type = 'payslip' AND jl.description LIKE 'Bonus%'").get() as { id: string; payslip: string };
  const number = sqlite.prepare("SELECT payslip_number FROM payslips WHERE id = ?").pluck().get(entry.payslip);
  const cleaned = (text: string) => {
    sqlite.prepare("UPDATE journal_lines SET description = ? WHERE id = ?").run(text, entry.id);
    migrateRefundDocuments(sqlite);
    return sqlite.prepare("SELECT description FROM journal_lines WHERE id = ?").pluck().get(entry.id);
  };
  // The payslip has the line still, under the item's new name.
  const item = sqlite.prepare("SELECT name, type, account_id AS accountId FROM payslip_items WHERE id = ?").get(BONUS) as { name: string; type: "earnings"; accountId: string };
  savePayslipItem(b, u, { ...item, id: BONUS, name: "Prize" });
  assert.equal(cleaned("[Earnings] Bonus / Commission: Zebedee sales prize (Zebedee Smith (Sr))"), `[Earnings] Prize (${number})`);
  // It has not: no item is called that any more.
  assert.equal(cleaned("[Earnings] Bonus / Commission: Zebedee (Zebedee Smith (Sr))"), `[Earnings] Other pay (${number})`);
  assert.equal(cleaned("[Earnings] Basic Salary (Zebedee Smith (Sr))"), `[Earnings] Basic Salary (${number})`);
  assert.equal(cleaned("[Deduction] Payroll Deductions (Zebedee Smith (Sr))"), `[Deduction] Payroll Deductions (${number})`);
});
