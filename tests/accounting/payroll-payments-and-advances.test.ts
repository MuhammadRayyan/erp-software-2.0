import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-money-")),
  BETTER_AUTH_SECRET: "payroll-payments-and-advances-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const employees = await import("../../src/modules/payroll/services/employee-service");
const departments = await import("../../src/modules/payroll/services/department-service");
const items = await import("../../src/modules/payroll/services/payslip-item-service");
const payslips = await import("../../src/modules/payroll/services/payslip-service");
const advances = await import("../../src/modules/payroll/services/advance-service");
const payments = await import("../../src/modules/payroll/services/salary-payment-service");
const payRun = await import("../../src/modules/payroll/services/pay-run-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { saveManualJournal } = await import("../../src/modules/accounting/services/manual-journal-service");
const { getOpeningBalances, saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { listUnmatchedMovements } = await import("../../src/modules/banking/matching-service");
const { deductionNote, wageOf } = await import("../../src/modules/payroll/payroll-rules");
const { deleteUnusedRecords } = await import("../../src/modules/shared/delete-unused-service");

const seeded = await seedDemoData();
const businessId = seeded.business.id;
const userId = seeded.admin.id;
const { sqlite } = getBusinessDb(businessId, userId);

const BASIC = "item-basic-salary", HOUSING = "item-housing-allowance", OVERTIME = "item-overtime-pay", BONUS = "item-bonus-commission", UNPAID = "item-unpaid-leave", OTHER = "item-other-allowance";
const PAYABLE = "acct-payroll-payable-2200", ADVANCES = "acct-employee-advances-1220";
const bank = sqlite.prepare("SELECT ba.id, ba.ledger_account_id AS ledger FROM bank_accounts ba INNER JOIN currencies c ON c.code = ba.currency_code AND c.is_base = 1 WHERE ba.is_active = 1 LIMIT 1").get() as { id: string; ledger: string };
const balance = (accountId: string) => (sqlite.prepare("SELECT COALESCE(SUM(l.debit_minor - l.credit_minor), 0) AS n FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id AND e.status = 'posted' WHERE l.account_id = ?").get(accountId) as { n: number }).n;
const bankAtStart = balance(bank.ledger);
/** The two accounts payroll keeps must always equal what the screens say is owed. */
function assertTied() {
  const due = payments.listUnpaidPayslips(businessId, userId).reduce((sum, row) => sum + row.balanceMinor, 0);
  assert.equal(balance(PAYABLE) + due, 0, "Payroll Payable equals the unpaid payslips");
  const { summary } = employees.listEmployeesPaginated(businessId, userId);
  assert.equal(summary.salaryDueMinor, due);
  assert.equal(balance(ADVANCES), summary.advanceBalanceMinor, "Employee Advances equals the open advances");
}
const pay = (basic: number, housing = 0) => [{ itemId: BASIC, amountMinor: basic }, ...(housing ? [{ itemId: HOUSING, amountMinor: housing }] : [])];

const operations = departments.createDepartment(businessId, userId, "Operations");
const ali = employees.saveEmployee(businessId, userId, { name: "Ali Khan", departmentId: operations, joiningDate: "2024-01-01", payItems: pay(150_000, 50_000) });
const sara = employees.saveEmployee(businessId, userId, { name: "Sara Ahmed", code: "S-1", joiningDate: "2025-03-01", payItems: pay(300_000), payMethod: "cash" });
const noPay = employees.saveEmployee(businessId, userId, { name: "No Salary Yet" });

test("Employee IDs number themselves, can be typed and never repeat", () => {
  assert.match(employees.getEmployee(businessId, userId, ali)!.code!, /^EMP-\d{4}$/);
  assert.equal(employees.getEmployee(businessId, userId, sara)!.code, "S-1");
  assert.throws(() => employees.saveEmployee(businessId, userId, { name: "Copy", code: "s-1" }), /already used by Sara Ahmed/);
  // Saving the same employee with its own ID is fine, and an emptied ID stays empty.
  const other = employees.saveEmployee(businessId, userId, { name: "Temp Worker" });
  employees.saveEmployee(businessId, userId, { id: other, name: "Temp Worker", code: "" });
  assert.equal(employees.getEmployee(businessId, userId, other)!.code, null);
  assert.equal(deleteUnusedRecords(businessId, userId, "employee", [other]).successCount, 1);
});

test("departments: unique whatever the case, renamed in place, deleted only when empty", () => {
  assert.throws(() => departments.createDepartment(businessId, userId, "  operations "), /already a department called Operations/);
  assert.throws(() => departments.createDepartment(businessId, userId, "  "), /name/i);
  departments.renameDepartment(businessId, userId, operations, "Site operations");
  assert.equal(employees.getEmployee(businessId, userId, ali)!.departmentName, "Site operations");
  assert.throws(() => departments.deleteDepartment(businessId, userId, operations), /has 1 employee\./);
  const spare = departments.createDepartment(businessId, userId, "Spare");
  departments.deleteDepartment(businessId, userId, spare);
  assert.deepEqual(departments.listDepartments(businessId, userId).map((row) => [row.name, row.employeeCount]), [["Site operations", 1]]);
});

test("payslip items: position is kept, control accounts and changing a built-in item are refused", () => {
  const custom = items.savePayslipItem(businessId, userId, { name: "Food allowance", type: "earnings", accountId: "acct-salaries-expense-6100" });
  const before = items.listPayslipItems(businessId, userId).find((row) => row.id === custom)!.position;
  items.savePayslipItem(businessId, userId, { id: custom, name: "Food", type: "earnings", accountId: "acct-salaries-expense-6100", isActive: false });
  assert.equal(items.listPayslipItems(businessId, userId).find((row) => row.id === custom)!.position, before);
  const receivable = (sqlite.prepare("SELECT accounts_receivable_account_id AS id FROM business_accounting_settings").get() as { id: string }).id;
  for (const accountId of [receivable, bank.ledger, PAYABLE]) assert.throws(() => items.savePayslipItem(businessId, userId, { name: "Bad", type: "earnings", accountId }), /can't be used on a payslip/);
  assert.throws(() => items.savePayslipItem(businessId, userId, { id: BASIC, name: "Basic", type: "deduction", accountId: "acct-salaries-expense-6100" }), /stays an earning/);
  assert.throws(() => items.savePayslipItem(businessId, userId, { id: "item-advance-deduction", name: "Advance", type: "deduction", accountId: "acct-salaries-expense-6100" }), /asset account/);
  assert.equal(items.setPayslipItemsActive(businessId, userId, [BASIC], false).failedCount, 1);
  assert.throws(() => items.deletePayslipItem(businessId, userId, BASIC), /used by payroll itself/);
  items.deletePayslipItem(businessId, userId, custom);
});

let advance500 = "";
test("an advance leaves the bank and is owed by the employee", () => {
  advance500 = advances.saveAdvance(businessId, userId, { employeeId: ali, date: "2031-01-10", amountMinor: 50_000, monthlyDeductionMinor: 10_000, deductFrom: "2031-01", bankAccountId: bank.id, reference: "Chq 12" }, "post");
  assert.equal(balance(ADVANCES), 50_000);
  assert.equal(balance(bank.ledger), bankAtStart - 50_000);
  const { advance, history } = advances.getAdvance(businessId, userId, advance500)!;
  assert.equal(advance.balanceMinor, 50_000);
  assert.deepEqual(history, []);
  // A draft owes nothing and posts nothing.
  const draft = advances.saveAdvance(businessId, userId, { employeeId: sara, date: "2031-01-10", amountMinor: 9_000, deductFrom: "2031-01", bankAccountId: bank.id }, "draft");
  assert.equal(balance(ADVANCES), 50_000);
  advances.deleteDraftAdvance(businessId, userId, draft);
  assert.throws(() => advances.deleteDraftAdvance(businessId, userId, advance500), /Only a draft/);
  assertTied();
});

let january: string[] = [];
test("the pay run fills in salaries, monthly items and the advance due, and never pays a month twice", () => {
  const run = payRun.getPayRun(businessId, userId, "2031-01");
  const row = run.rows.find((entry) => entry.employeeId === ali)!;
  assert.equal(row.salaryMinor, 200_000);
  assert.deepEqual(row.advances.map((entry) => [entry.balanceMinor, entry.deductionMinor]), [[50_000, 10_000]]);
  assert.ok(run.columns.some((column) => column.itemId === OVERTIME && column.type === "earnings") && run.columns.some((column) => column.itemId === UNPAID && column.type === "deduction"));
  assert.throws(() => payRun.savePayRun(businessId, userId, { period: "2031-01", date: "2031-01-31", rows: [{ employeeId: noPay }] }), /No Salary Yet has no salary set/);
  // All or none: one bad row leaves nothing behind.
  assert.throws(() => payRun.savePayRun(businessId, userId, { period: "2031-01", date: "2031-01-31", rows: [{ employeeId: ali }, { employeeId: noPay }] }), /no salary set/);
  assert.equal(payRun.getPayRun(businessId, userId, "2031-01").rows.filter((entry) => entry.payslip).length, 0);

  january = payRun.savePayRun(businessId, userId, { period: "2031-01", date: "2031-01-31", rows: [
    { employeeId: ali, extras: { [OVERTIME]: 5_000, "item-other-deduction": 2_000 }, advances: { [advance500]: 10_000 } },
    { employeeId: sara, extras: { [BONUS]: 20_000 } },
  ] }).payslipIds;
  const saved = payslips.getPayslipWithLines(businessId, userId, january[0])!;
  assert.deepEqual([saved.payslip.grossAmountMinor, saved.payslip.deductionsMinor, saved.payslip.netAmountMinor, saved.payslip.payStatus], [205_000, 12_000, 193_000, "draft"]);
  assert.deepEqual(saved.advances.map((entry) => [entry.amountMinor, entry.deductedMinor, entry.balanceAfterMinor]), [[50_000, 10_000, 40_000]]);
  // Nothing is posted yet, so the advance is still whole; a second draft would not be offered the same money.
  assert.equal(advances.getAdvance(businessId, userId, advance500)!.advance.balanceMinor, 50_000);

  // Running it again updates the drafts instead of adding payslips, and posts them.
  const again = payRun.savePayRun(businessId, userId, { period: "2031-01", date: "2031-01-31", post: true, rows: [
    { employeeId: ali, extras: { [OVERTIME]: 7_000 }, advances: { [advance500]: 10_000 } },
    { employeeId: sara, extras: { [BONUS]: 20_000 } },
  ] });
  assert.deepEqual([again.created, again.updated, again.posted], [0, 2, 2]);
  assert.deepEqual(again.payslipIds, january);
  assert.equal(payslips.getPayslipWithLines(businessId, userId, january[0])!.payslip.netAmountMinor, 197_000);
  assert.throws(() => payRun.savePayRun(businessId, userId, { period: "2031-01", date: "2031-01-31", rows: [{ employeeId: ali }] }), /already has a posted payslip/);
  assert.equal(advances.getAdvance(businessId, userId, advance500)!.advance.balanceMinor, 40_000);
  assert.equal(balance(ADVANCES), 40_000);
  assertTied();
});

test("a line written by hand on a draft survives the pay run", () => {
  const id = payslips.savePayslip(businessId, userId, { employeeId: sara, period: "2031-02", date: "2031-02-28", notes: "Keep me", lines: [
    { itemId: BASIC, type: "earnings", description: "Basic", accountId: "acct-salaries-expense-6100", amountMinor: 300_000 },
    { itemId: null, type: "earnings", description: "Site visit", accountId: "acct-salaries-expense-6100", amountMinor: 4_000 },
    { itemId: OVERTIME, type: "earnings", description: "Overtime, 12 hours", accountId: "acct-salaries-expense-6100", amountMinor: 6_000 },
  ] });
  payRun.savePayRun(businessId, userId, { period: "2031-02", date: "2031-02-28", rows: [{ employeeId: sara, extras: { [OVERTIME]: 8_000 } }] });
  const saved = payslips.getPayslipWithLines(businessId, userId, id)!;
  assert.deepEqual(saved.lines.map((line) => [line.description, line.amountMinor]), [["Basic", 300_000], ["Site visit", 4_000], ["Overtime, 12 hours", 8_000]]);
  assert.equal(saved.payslip.notes, "Keep me");
  payslips.deleteDraftPayslip(businessId, userId, id);
});

let paymentId = "";
test("one payment pays several employees, in full or in part, as one line on the bank", () => {
  const unpaid = payments.listUnpaidPayslips(businessId, userId);
  assert.deepEqual(unpaid.map((row) => [row.employeeName, row.balanceMinor]), [["Ali Khan", 197_000], ["Sara Ahmed", 320_000]]);
  const bankBefore = balance(bank.ledger);
  [paymentId] = payments.saveSalaryPayment(businessId, userId, { date: "2031-02-01", bankAccountId: bank.id, reference: "WPS-JAN", lines: [
    { payslipId: january[0], amountMinor: 197_000 }, { payslipId: january[1], amountMinor: 100_000 },
  ] }, "post");
  assert.equal(balance(bank.ledger), bankBefore - 297_000);
  const bankLines = sqlite.prepare("SELECT l.credit_minor AS credit, l.description FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type = 'salary_payment' AND e.source_id = ? AND l.account_id = ?").all(paymentId, bank.ledger) as { credit: number; description: string }[];
  assert.equal(bankLines.length, 1);
  assert.ok(!/Ali|Sara/.test(bankLines[0].description), "the bank's line names nobody");
  assert.equal(payslips.getPayslipWithLines(businessId, userId, january[0])!.payslip.payStatus, "paid");
  const part = payslips.getPayslipWithLines(businessId, userId, january[1])!;
  assert.deepEqual([part.payslip.payStatus, part.payslip.balanceMinor, part.payments.length], ["partially_paid", 220_000, 1]);
  assertTied();

  assert.throws(() => payments.saveSalaryPayment(businessId, userId, { date: "2031-02-02", bankAccountId: bank.id, lines: [{ payslipId: january[0], amountMinor: 1 }] }, "post"), /already paid/);
  assert.throws(() => payments.saveSalaryPayment(businessId, userId, { date: "2031-02-02", bankAccountId: bank.id, lines: [{ payslipId: january[1], amountMinor: 220_001 }] }, "post"), /more than is left to pay/);
  assert.throws(() => payments.saveSalaryPayment(businessId, userId, { date: "2031-02-02", bankAccountId: bank.id, lines: [] }, "post"), /at least one payslip/);
  assert.throws(() => payments.saveSalaryPayment(businessId, userId, { date: "2031-02-02", bankAccountId: "nope", lines: [{ payslipId: january[1], amountMinor: 1 }] }, "post"), /active bank or cash account/);
});

test("the bank can match a salary payment and an advance to its statement", () => {
  const movements = listUnmatchedMovements(businessId, userId, bank.id, "2031-12-31").filter((row) => ["salary_payment", "employee_advance"].includes(row.sourceType));
  assert.deepEqual(movements.map((row) => [row.sourceType, row.amountMinor, row.party]).sort(), [["employee_advance", -50_000, null], ["salary_payment", -297_000, null]]);
});

test("a posted payment can be corrected: one employee out, the amount and the ledger follow", () => {
  payments.saveSalaryPayment(businessId, userId, { id: paymentId, date: "2031-02-01", bankAccountId: bank.id, reference: "WPS-JAN", lines: [{ payslipId: january[0], amountMinor: 197_000 }] }, "post");
  const { payment, lines, amendmentJournals } = payments.getSalaryPayment(businessId, userId, paymentId)!;
  assert.deepEqual([payment.totalMinor, lines.length, payment.status, amendmentJournals.length], [197_000, 1, "posted", 2]);
  assert.equal(payslips.getPayslipWithLines(businessId, userId, january[1])!.payslip.payStatus, "unpaid");
  assertTied();
  // Notes alone change nothing in the ledger.
  payments.saveSalaryPayment(businessId, userId, { id: paymentId, date: "2031-02-01", bankAccountId: bank.id, reference: "WPS-JAN", notes: "Sent 1 Feb", lines: [{ payslipId: january[0], amountMinor: 197_000 }] }, "post");
  assert.equal(payments.getSalaryPayment(businessId, userId, paymentId)!.amendmentJournals.length, 2);
});

test("a paid payslip can't be voided or drop below what was paid; a correction keeps payment and advance right", () => {
  assert.throws(() => payslips.voidPayslip(businessId, userId, january[0]), /is on salary payment SAL-/);
  const saved = payslips.getPayslipWithLines(businessId, userId, january[0])!;
  const lines = saved.lines.map(({ itemId, type, description, accountId, amountMinor, advanceId }) => ({ itemId, type, description, accountId, amountMinor, advanceId }));
  const change = (next: typeof lines) => payslips.savePayslip(businessId, userId, { id: january[0], employeeId: ali, period: "2031-01", date: "2031-01-31", lines: next });
  assert.throws(() => change(lines.map((line) => (line.itemId === HOUSING ? { ...line, amountMinor: 0 } : line))), /already paid/);
  // 30.00 more overtime: 30.00 is owed again.
  change(lines.map((line) => (line.itemId === OVERTIME ? { ...line, amountMinor: 10_000 } : line)));
  const after = payslips.getPayslipWithLines(businessId, userId, january[0])!;
  assert.deepEqual([after.payslip.netAmountMinor, after.payslip.payStatus, after.payslip.balanceMinor, after.amendmentJournals.length], [200_000, "partially_paid", 3_000, 2]);
  assert.throws(() => payslips.savePayslip(businessId, userId, { id: january[0], employeeId: sara, period: "2031-01", date: "2031-01-31", lines }), /stays with its employee/);
  assertTied();
});

test("an advance can't be taken back twice, from someone else, or without saying which", () => {
  const line = (amountMinor: number, advanceId: string | null, employee = ali) => ({ employeeId: employee, period: "2031-02", date: "2031-02-28", autoPost: true, lines: [
    { itemId: BASIC, type: "earnings" as const, description: "Basic", accountId: "acct-salaries-expense-6100", amountMinor: 150_000 },
    { itemId: "item-advance-deduction", type: "deduction" as const, description: "Advance", accountId: ADVANCES, amountMinor, advanceId },
  ] });
  assert.throws(() => payslips.savePayslip(businessId, userId, line(40_001, advance500)), /has less left/);
  assert.throws(() => payslips.savePayslip(businessId, userId, line(5_000, advance500, sara)), /belongs to another employee/);
  assert.throws(() => payslips.savePayslip(businessId, userId, line(5_000, null)), /Record the advance under HR & payroll > Advances/);
  // Two drafts can't both take the last of it: the second is refused when posted.
  const first = payslips.savePayslip(businessId, userId, { ...line(40_000, advance500), autoPost: false });
  const second = payslips.savePayslip(businessId, userId, { ...line(40_000, advance500), autoPost: false });
  assert.equal(payslips.getPayslipDefaults(businessId, userId, ali, "2031-02").advances[0].proposedMinor, 0, "both drafts hold it");
  payslips.postPayslipToLedger(businessId, userId, first);
  assert.throws(() => payslips.postPayslipToLedger(businessId, userId, second), /has less left/);
  payslips.deleteDraftPayslip(businessId, userId, second);
  assert.equal(advances.getAdvance(businessId, userId, advance500)!.advance.balanceMinor, 0);
  assertTied();
  assert.throws(() => advances.voidAdvance(businessId, userId, advance500), /is deducted on PS-/);
  assert.throws(() => advances.saveAdvance(businessId, userId, { id: advance500, employeeId: ali, date: "2031-01-10", amountMinor: 49_999, deductFrom: "2031-01", bankAccountId: bank.id }, "post"), /already been taken back/);
  // Voiding the payslip gives the balance back.
  payslips.voidPayslip(businessId, userId, first);
  assert.equal(advances.getAdvance(businessId, userId, advance500)!.advance.balanceMinor, 40_000);
  assertTied();
});

test("skipping a month, changing the amount and clearing the rest leave no doubled deduction", () => {
  const offered = (period: string) => payslips.getPayslipDefaults(businessId, userId, ali, period).lines.find((line) => line.advanceId)?.amountMinor ?? 0;
  assert.equal(offered("2030-12"), 0, "before its first month");
  assert.equal(offered("2031-02"), 10_000);
  payRun.savePayRun(businessId, userId, { period: "2031-02", date: "2031-02-28", post: true, rows: [{ employeeId: ali, advances: { [advance500]: 0 } }] });
  assert.equal(offered("2031-03"), 10_000, "a skipped month is not added to the next");
  payRun.savePayRun(businessId, userId, { period: "2031-03", date: "2031-03-31", post: true, rows: [{ employeeId: ali, advances: { [advance500]: 35_000 } }] });
  assert.equal(offered("2031-04"), 5_000, "only what is left");
  const { history } = advances.getAdvance(businessId, userId, advance500)!;
  assert.deepEqual(history.map((event) => [event.kind, event.amountMinor, event.balanceMinor]), [["payslip", 10_000, 40_000], ["payslip", 35_000, 5_000]]);
  // January's payslip still prints the balance as it was then.
  assert.equal(payslips.getPayslipWithLines(businessId, userId, january[0])!.advances[0].balanceAfterMinor, 40_000);
  assertTied();
});

test("money handed back clears an advance, and can be undone", () => {
  assert.throws(() => advances.recordAdvanceRepayment(businessId, userId, advance500, { date: "2031-04-02", amountMinor: 5_001, bankAccountId: bank.id }), /more than is left/);
  assert.throws(() => advances.recordAdvanceRepayment(businessId, userId, advance500, { date: "2030-04-02", amountMinor: 100, bankAccountId: bank.id }), /before the advance/);
  const repayment = advances.recordAdvanceRepayment(businessId, userId, advance500, { date: "2031-04-02", amountMinor: 5_000, bankAccountId: bank.id });
  assert.equal(advances.getAdvance(businessId, userId, advance500)!.advance.balanceMinor, 0);
  assertTied();
  assert.equal(advances.voidAdvanceRepayment(businessId, userId, repayment), advance500);
  assert.equal(advances.getAdvance(businessId, userId, advance500)!.advance.balanceMinor, 5_000);
  assert.throws(() => advances.voidAdvanceRepayment(businessId, userId, repayment), /already void/);
  assertTied();
});

test("an advance larger than the pay: half of it by itself, all of it when asked; a pay of nothing counts as paid", () => {
  const big = advances.saveAdvance(businessId, userId, { employeeId: sara, date: "2031-02-05", amountMinor: 1_000_000, deductFrom: "2031-02", bankAccountId: bank.id }, "post");
  const defaults = payslips.getPayslipDefaults(businessId, userId, sara, "2031-02");
  assert.equal(defaults.lines.find((line) => line.advanceId === big)!.amountMinor, 150_000, "the law allows deductions up to half of the wage");
  const { payslipIds } = payRun.savePayRun(businessId, userId, { period: "2031-02", date: "2031-02-28", post: true, rows: [{ employeeId: sara, advances: { [big]: 300_000 } }] });
  const record = payslips.getPayslipWithLines(businessId, userId, payslipIds[0])!;
  assert.deepEqual([record.payslip.netAmountMinor, record.payslip.payStatus], [0, "paid"]);
  assert.ok(!payments.listUnpaidPayslips(businessId, userId).some((row) => row.id === payslipIds[0]));
  assert.throws(() => payRun.savePayRun(businessId, userId, { period: "2031-03", date: "2031-03-31", rows: [{ employeeId: sara, advances: { [big]: 300_001 } }] }), /more than the pay/);
  assertTied();
});

test("unpaid leave is entered in days and takes off a thirtieth of the pay for each", () => {
  const id = employees.saveEmployee(businessId, userId, { name: "Leave Taker", payItems: pay(200_000, 100_000) });
  const run = (days: number, post = false) => payRun.savePayRun(businessId, userId, { period: "2031-07", date: "2031-07-31", post, rows: [{ employeeId: id, unpaidDaysMicros: days * 1_000_000 }] }).payslipIds[0];
  const slip = run(3);
  const read = () => payslips.getPayslipWithLines(businessId, userId, slip)!;
  assert.deepEqual(read().lines.at(-1), { ...read().lines.at(-1), description: "Unpaid Leave / Absence (3 days)", amountMinor: 30_000, quantityMicros: 3_000_000, type: "deduction" });
  assert.equal(payRun.getPayRun(businessId, userId, "2031-07").rows.find((row) => row.employeeId === id)!.unpaidDaysMicros, 3_000_000);
  run(1.5);
  assert.deepEqual([read().lines.length, read().payslip.netAmountMinor], [3, 285_000], "the days are changed, not added");
  run(0, true);
  assert.equal(read().payslip.netAmountMinor, 300_000);
  assert.throws(() => payRun.savePayRun(businessId, userId, { period: "2031-08", date: "2031-08-31", rows: [{ employeeId: id, unpaidDaysMicros: 32_000_000 }] }), /31 days/);
  assert.throws(() => payRun.savePayRun(businessId, userId, { period: "2031-08", date: "2031-08-31", rows: [{ employeeId: id, extras: { [UNPAID]: 5_000 } }] }), /entered in days/);
  assertTied();
});

test("what the screens point out about deductions", () => {
  const earned = { type: "earnings", itemKind: "basic", amountMinor: 200_000 };
  const less = (amountMinor: number, itemKind: string | null = "advance") => ({ type: "deduction", itemKind, amountMinor });
  const note = (lines: Parameters<typeof wageOf>[0], method = "wps") => deductionNote(wageOf(lines), method);
  assert.equal(note([earned]), null);
  assert.equal(note([earned, less(30_000)]), null, "85% is left");
  assert.match(note([earned, less(30_001)])!, /Less than 85%/);
  assert.equal(note([earned, less(30_001)], "cash"), null, "only WPS measures that");
  assert.equal(note([earned, less(100_000)], "cash"), null);
  assert.match(note([earned, less(100_001)], "cash")!, /more than half/);
  assert.equal(note([earned, less(150_000, "unpaid_leave")]), null, "days not worked are not a deduction from the wage");
  assert.match(note([earned, less(150_000, "unpaid_leave"), less(26_000)])!, /more than half/);
});

test("joining or leaving in the month pays the days worked; before and after it, nobody", () => {
  const joiner = employees.saveEmployee(businessId, userId, { name: "New Joiner", joiningDate: "2031-06-16", leavingDate: "2031-08-10", payItems: pay(310_000) });
  const row = (period: string) => payRun.getPayRun(businessId, userId, period).rows.find((entry) => entry.employeeId === joiner);
  assert.equal(row("2031-05"), undefined);
  assert.deepEqual([row("2031-06")!.salaryMinor, row("2031-06")!.note], [155_000, "15 of 30 days"]);
  assert.deepEqual([row("2031-07")!.salaryMinor, row("2031-07")!.note], [310_000, null]);
  assert.deepEqual([row("2031-08")!.salaryMinor, row("2031-08")!.note], [100_000, "10 of 31 days"]);
  assert.equal(row("2031-09"), undefined);
  assert.throws(() => employees.saveEmployee(businessId, userId, { name: "Backwards", joiningDate: "2031-06-16", leavingDate: "2031-06-01" }), /before the joining date/);
  employees.setEmployeesActive(businessId, userId, [joiner], false);
  assert.equal(row("2031-07"), undefined);
});

test("other allowances are an expense, never a deduction's income account", () => {
  const id = employees.saveEmployee(businessId, userId, { name: "Extra Pay", payItems: [...pay(100_000), { itemId: OTHER, amountMinor: 10_000 }] });
  const { payslipIds } = payRun.savePayRun(businessId, userId, { period: "2031-05", date: "2031-05-31", post: true, rows: [{ employeeId: id }] });
  const lines = payslips.getPayslipWithLines(businessId, userId, payslipIds[0])!.lines;
  assert.deepEqual(lines.map((line) => [line.description, line.type, line.accountId]), [["Basic Salary", "earnings", "acct-salaries-expense-6100"], ["Other Allowance", "earnings", "acct-salaries-expense-6100"]]);
});

test("paid separately: one payment per employee, for transfers the bank shows one by one", () => {
  const unpaid = payments.listUnpaidPayslips(businessId, userId).filter((row) => row.period === "2031-03" || row.period === "2031-05");
  assert.equal(unpaid.length, 2);
  const ids = payments.saveSalaryPayment(businessId, userId, { date: "2031-06-01", bankAccountId: bank.id, separately: true, lines: unpaid.map((row) => ({ payslipId: row.id, amountMinor: row.balanceMinor })) }, "post");
  assert.equal(ids.length, 2);
  assert.equal(new Set(ids.map((id) => payments.getSalaryPayment(businessId, userId, id)!.payment.paymentNumber)).size, 2);
  assertTied();
  payments.voidSalaryPayment(businessId, userId, ids[0]);
  assert.equal(payments.getSalaryPayment(businessId, userId, ids[0])!.payment.status, "void");
  assert.throws(() => payments.voidSalaryPayment(businessId, userId, ids[0]), /Only a posted/);
  assertTied();
});

test("once payroll is used, its two accounts are kept by payroll only", () => {
  const taxCodeId = (sqlite.prepare("SELECT id FROM tax_codes WHERE vat_category = 'out_of_scope' AND is_active = 1 LIMIT 1").get() as { id: string }).id;
  for (const accountId of [PAYABLE, ADVANCES]) {
    assert.throws(() => saveBankTransaction(businessId, userId, { bankAccountId: bank.id, date: "2031-06-01", type: "money_out", description: "Salary", lines: [{ accountId, taxCodeId, description: "Salary", amount: "10" }] } as never, "post"), /kept by payroll/);
    assert.throws(() => saveManualJournal(businessId, userId, { date: "2031-06-01", lines: [{ accountId, debit: "10" }, { accountId: "acct-salaries-expense-6100", credit: "10" }] } as never, "post"), /Payroll keeps it/);
    assert.throws(() => saveOpeningBalances(businessId, userId, "2030-01-01", [{ accountId, debitMinor: 100, creditMinor: 0 }]), /kept per employee/);
  }
  assert.equal(getOpeningBalances(businessId, userId).accounts.find((row) => row.accountId === PAYABLE)!.creditMinor, 0);
});

test("an advance from before the books started touches no bank account", () => {
  const before = balance(bank.ledger);
  const id = advances.saveAdvance(businessId, userId, { employeeId: noPay, date: "2030-12-31", amountMinor: 70_000, deductFrom: "2031-06" }, "post");
  assert.equal(balance(bank.ledger), before);
  assert.equal(balance("acct-opening-balance-equity"), -70_000);
  assertTied();
  // It can turn out to have been paid from the bank after all.
  advances.saveAdvance(businessId, userId, { id, employeeId: noPay, date: "2030-12-31", amountMinor: 60_000, deductFrom: "2031-06", bankAccountId: bank.id }, "post");
  assert.equal(balance(bank.ledger), before - 60_000);
  assert.equal(balance("acct-opening-balance-equity"), 0);
  advances.voidAdvance(businessId, userId, id);
  assertTied();
});

test("a locked period refuses payslips, advances and payments, and changing old ones", () => {
  setFinancialLockDate(businessId, userId, "2031-02-28");
  try {
    assert.throws(() => advances.saveAdvance(businessId, userId, { employeeId: ali, date: "2031-02-10", amountMinor: 100, deductFrom: "2031-03", bankAccountId: bank.id }, "post"), /is closed/);
    assert.throws(() => payments.saveSalaryPayment(businessId, userId, { id: paymentId, date: "2031-03-01", bankAccountId: bank.id, lines: [{ payslipId: january[0], amountMinor: 197_000 }] }, "post"), /is closed/);
    assert.throws(() => payments.voidSalaryPayment(businessId, userId, paymentId), /is closed/);
    assert.throws(() => payslips.savePayslip(businessId, userId, { id: january[1], employeeId: sara, period: "2031-01", date: "2031-03-31", lines: [{ itemId: BASIC, type: "earnings", description: "Basic", accountId: "acct-salaries-expense-6100", amountMinor: 1 }] }), /is closed/);
  } finally {
    setFinancialLockDate(businessId, userId, null as never);
  }
  assertTied();
});

test("an employee with any payroll history can't be deleted, and the books still reconcile", () => {
  const result = deleteUnusedRecords(businessId, userId, "employee", [ali, noPay]);
  assert.equal(result.failedCount, 2);
  assert.match(result.errors[0].error, /payslips/);
  assert.match(result.errors[1].error, /advances/);
  assert.ok(reconcileBusinessDatabase(sqlite));
});
