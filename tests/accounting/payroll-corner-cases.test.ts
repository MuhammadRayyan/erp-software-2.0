import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What the review of the payroll rework found (2026-12-27): people who leave,
// bonuses paid apart, closed months, loans booked before payroll kept the
// account, and the rights of someone who may only create.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-corners-")), BETTER_AUTH_SECRET: "payroll-corner-cases-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const M = await import("../../src/core/permissions/membership-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction, voidBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getEmployee, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayslipWithLines, savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { savePayslipItem } = await import("../../src/modules/payroll/services/payslip-item-service");
const { getAdvance, saveAdvance, voidAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { listUnpaidPayslips, saveSalaryPayment, getSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { getPayRun, savePayRun } = await import("../../src/modules/payroll/services/pay-run-service");
const { listEmployeesForSettlement } = await import("../../src/modules/payroll/services/employee-service");
const { salaryPaymentFormData } = await import("../../src/modules/payroll/components/salary-payment-form-data");
const { editPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");
const { setPayslipItemsActive } = await import("../../src/modules/payroll/services/payslip-item-service");
const { postGratuityAccrual, previewGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");
const { unpaidLeaveMinor } = await import("../../src/modules/payroll/payroll-rules");
const { isOnlyAMonth, periodFromText } = await import("../../src/modules/payroll/payroll-periods");
const { settlePayslipsFromLedger } = await import("../../src/modules/payroll/services/salaries-due");
const { listPayslipAccounts } = await import("../../src/modules/payroll/services/payroll-accounts");

const { admin } = await seedDemoData();
const u = admin.id;
const ADVANCES = "acct-employee-advances-1220";
const BASIC = "item-basic-salary", BONUS = "item-bonus-commission", UNPAID = "item-unpaid-leave";

/** Each test has books of its own. */
function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const bankAccountId = saveBankAccount(b, u, { name: "Bank", currencyCode: "AED" } as never) as string;
  const account = (id: string) => (sqlite.prepare("SELECT COALESCE(SUM(l.debit_minor - l.credit_minor), 0) FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE l.account_id = ?").pluck().get(id) as number);
  const itemAccount = (id: string) => sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(id) as string;
  const line = (itemId: string, amountMinor: number, type: "earnings" | "deduction" = "earnings") => ({ itemId, type, description: itemId, accountId: itemAccount(itemId), amountMinor });
  const employee = (who: string, basic: number, extra: object = {}) => saveEmployee(b, u, { name: who, joiningDate: "2024-01-01", payItems: [{ itemId: BASIC, amountMinor: basic }], ...extra } as never);
  const run = (period: string, employeeId: string, extra: object = {}, options: object = {}) => savePayRun(b, u, { period, date: `${period}-28`, post: true, rows: [{ employeeId, extras: {}, advances: {}, ...extra }], ...options } as never);
  const clean = () => assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0), JSON.stringify(reconcileBusinessDatabase(sqlite)));
  return { b, sqlite, bankAccountId, account, line, itemAccount, employee, run, clean };
}
/** The payslip the form offers, saved as offered. */
function saveOffered(b: string, form: ReturnType<typeof newPayslipFormData>) {
  const { initial, initialDefaults } = form;
  return savePayslip(b, u, {
    employeeId: initial.employeeId, period: initial.period, date: initial.date, leavingDate: initialDefaults!.leavingDate, autoPost: true,
    lines: initial.lines.map((row) => ({ itemId: row.itemId || null, type: row.type, description: row.description, accountId: row.accountId, advanceId: row.advanceId, amountMinor: Math.round(Number(row.amount) * 100) })),
  } as never);
}

test("a final payslip records the last working day: no more salary, and gratuity is not accrued a second time", () => {
  const { b, account, employee, clean } = books("Leavers LLC");
  const leo = employee("Leo", 1_000_000, { joiningDate: "2023-01-01", leavingDate: "2026-06-30" });
  postGratuityAccrual(b, u, "2026-02");
  const expense = previewGratuityAccrual(b, u, "2026-02").lines[0].liabilityMinor;
  // He leaves earlier than his record said: the day typed in the calculator counts.
  const form = newPayslipFormData(b, u, { employeeId: leo, period: "2026-03", date: "2026-03-15", final: true, gratuityMinor: 2_250_000 });
  assert.deepEqual(form.initial.lines.map((row) => [row.itemId, row.amount]), [[BASIC, "4838.71"], ["item-eosb-gratuity", "22500.00"]], "15 of 31 days");
  saveOffered(b, form);
  assert.equal(getEmployee(b, u, leo)!.leavingDate, "2026-03-15");
  assert.deepEqual(getPayRun(b, u, "2026-04").rows, [], "not in the next pay run");

  const march = previewGratuityAccrual(b, u, "2026-03");
  assert.ok(expense > 0 && march.lines.every((row) => row.liabilityMinor === 0 && /^Left on 15 Mar 2026$/.test(row.note!)), JSON.stringify(march.lines));
  postGratuityAccrual(b, u, "2026-03");
  assert.equal(previewGratuityAccrual(b, u, "2026-04").lines.length, 0, "nothing left to book");
  assert.equal(account("acct-eosb-provision-2250"), 0);
  clean();
});

test("someone who left and was not settled is still owed their gratuity to that day, and no more", () => {
  const { b, employee } = books("Unsettled LLC");
  employee("Mia", 1_000_000, { joiningDate: "2023-01-01", leavingDate: "2026-03-15" });
  const [april] = previewGratuityAccrual(b, u, "2026-04").lines;
  const [july] = previewGratuityAccrual(b, u, "2026-07").lines;
  assert.ok(april.liabilityMinor > 0);
  assert.equal(july.liabilityMinor, april.liabilityMinor);
});

test("the final payslip leaves out a salary the pay run already paid", () => {
  const { b, employee, run } = books("Paid already LLC");
  const id = employee("Noa", 1_000_000);
  run("2026-03", id);
  const final = (date: string) => newPayslipFormData(b, u, { employeeId: id, period: "2026-03", date, final: true, gratuityMinor: 500_000 }).initial.lines.map((row) => [row.type, row.itemId, row.amount]);
  assert.deepEqual(final("2026-03-31"), [["earnings", "item-eosb-gratuity", "5000.00"]]);
  assert.deepEqual(final("2026-03-15"), [["earnings", "item-eosb-gratuity", "5000.00"], ["deduction", UNPAID, "5161.29"]], "and takes back the 16 days after the last one");
});

test("a bonus paid apart does not take the place of the salary in the pay run", () => {
  const { b, line, employee, run, clean } = books("Bonus LLC");
  const ali = employee("Ali", 200_000);
  const bonus = savePayslip(b, u, { employeeId: ali, period: "2026-05", date: "2026-05-10", lines: [line(BONUS, 5_000)], autoPost: true } as never);
  const [row] = getPayRun(b, u, "2026-05").rows;
  assert.deepEqual([row.payslip, row.salaryMinor, row.otherPayslips], [null, 200_000, 1]);
  assert.equal(run("2026-05", ali).posted, 1);
  assert.deepEqual(listUnpaidPayslips(b, u).map((payslip) => payslip.netMinor).sort(), [200_000, 5_000]);
  const [after] = getPayRun(b, u, "2026-05").rows;
  assert.ok(after.payslip && after.payslip.id !== bonus && after.otherPayslips === 1);
  assert.throws(() => run("2026-05", ali), /already has a posted payslip/);
  // Someone who left, with only a bonus in the month, is not offered a salary.
  const gone = employee("Gone", 300_000, { isActive: false });
  savePayslip(b, u, { employeeId: gone, period: "2026-05", date: "2026-05-11", lines: [line(BONUS, 7_000)], autoPost: true } as never);
  assert.ok(!getPayRun(b, u, "2026-05").rows.some((entry) => entry.employeeId === gone));
  clean();
});

test("the date on the pay run is the date its payslips get, drafts too", () => {
  const { b, sqlite, employee, run } = books("Dates LLC");
  const id = employee("Dina", 100_000);
  run("2026-01", id, {}, { post: false, date: "2026-01-25" });
  assert.equal(getPayRun(b, u, "2026-01").date, "2026-01-25");
  run("2026-01", id, {}, { date: "2026-02-05" });
  assert.equal(sqlite.prepare("SELECT date FROM payslips").pluck().get(), "2026-02-05");
  assert.equal(sqlite.prepare("SELECT date FROM journal_entries WHERE source_type = 'payslip'").pluck().get(), "2026-02-05");
});

test("unpaid leave: the same in the form and the pay run, and a month away pays nothing whatever its length", () => {
  const { b, employee, run } = books("Leave LLC");
  const una = employee("Una", 100_000);
  const net = (period: string, days: number) => { run(period, una, { unpaidDaysMicros: days * 1_000_000 }, { post: false }); return getPayRun(b, u, period).rows[0].payslip!.netMinor; };
  assert.deepEqual([net("2026-01", 31), net("2026-02", 28), net("2026-04", 30), net("2026-03", 30), net("2026-05", 1), net("2026-06", 0.5)], [0, 0, 0, 0, 96_667, 98_333]);
  const { leave } = newPayslipFormData(b, u, { employeeId: una, period: "2026-07" }).initialDefaults!;
  assert.deepEqual([30, 3, 31].map((days) => unpaidLeaveMinor(leave, days)), [100_000, 10_000, 100_000]);
  // Joined on the 20th of a 31-day month: 12 days, and being away for them takes off exactly those.
  const late = employee("Late", 310_000, { joiningDate: "2026-08-20" });
  const joined = newPayslipFormData(b, u, { employeeId: late, period: "2026-08" }).initialDefaults!;
  assert.equal(unpaidLeaveMinor(joined.leave, 12), 120_000);
  assert.equal(unpaidLeaveMinor(joined.leave, 1), 10_333);
});

test("a payslip can't post to what employees owe without saying which advance", () => {
  const { b, sqlite, bankAccountId, line, itemAccount, employee, account } = books("Advances account LLC");
  const ali = employee("Ali", 200_000);
  saveAdvance(b, u, { employeeId: ali, date: "2026-01-02", amountMinor: 50_000, deductFrom: "2026-01", bankAccountId } as never, "post");
  const other = { type: "deduction", description: "Other", accountId: ADVANCES, amountMinor: 20_000 };
  assert.throws(() => savePayslip(b, u, { employeeId: ali, period: "2026-01", date: "2026-01-31", lines: [line(BASIC, 200_000), other] } as never), /Record the advance under HR & payroll > Advances/);
  assert.throws(() => savePayslipItem(b, u, { name: "Loan recovery", type: "deduction", accountId: ADVANCES } as never), /holds what employees owe/);
  assert.ok(!listPayslipAccounts(sqlite).some((row) => row.id === ADVANCES) && listPayslipAccounts(sqlite, { forItems: true }).some((row) => row.id === ADVANCES));
  savePayslipItem(b, u, { id: "item-advance-deduction", name: "Loan", type: "deduction", accountId: itemAccount("item-advance-deduction") } as never);
  assert.equal(account(ADVANCES), 50_000);
});

test("in a closed month only what reaches the ledger is refused", () => {
  const { b, bankAccountId, line, employee } = books("Closed months LLC");
  const ali = employee("Ali", 200_000);
  const advance = { employeeId: ali, date: "2026-01-10", amountMinor: 50_000, deductFrom: "2026-04", bankAccountId };
  const advanceId = saveAdvance(b, u, advance as never, "post");
  const payslip = { employeeId: ali, period: "2026-01", date: "2026-01-31", lines: [line(BASIC, 200_000)] };
  const payslipId = savePayslip(b, u, { ...payslip, autoPost: true } as never);
  const payment = { date: "2026-01-31", bankAccountId, lines: [{ payslipId, amountMinor: 200_000 }] };
  const [paymentId] = saveSalaryPayment(b, u, payment as never, "post");
  setFinancialLockDate(b, u, "2026-01-31");

  saveAdvance(b, u, { ...advance, id: advanceId, monthlyDeductionMinor: 10_000, notes: "Agreed again" } as never, "post");
  assert.equal(getAdvance(b, u, advanceId)!.advance.monthlyDeductionMinor, 10_000);
  savePayslip(b, u, { ...payslip, id: payslipId, notes: "Seen" } as never);
  assert.equal(getPayslipWithLines(b, u, payslipId)!.payslip.notes, "Seen");
  saveSalaryPayment(b, u, { ...payment, id: paymentId, notes: "Seen" } as never, "post");
  assert.equal(getSalaryPayment(b, u, paymentId)!.payment.notes, "Seen");

  for (const change of [
    () => saveAdvance(b, u, { ...advance, id: advanceId, amountMinor: 60_000 } as never, "post"),
    () => saveAdvance(b, u, { ...advance, id: advanceId, date: "2026-02-02" } as never, "post"),
    () => savePayslip(b, u, { ...payslip, id: payslipId, lines: [line(BASIC, 210_000)] } as never),
    () => savePayslip(b, u, { ...payslip, id: payslipId, date: "2026-02-02" } as never),
    () => saveSalaryPayment(b, u, { ...payment, id: paymentId, date: "2026-02-02" } as never, "post"),
    () => saveAdvance(b, u, advance as never, "draft"),
    () => saveSalaryPayment(b, u, payment as never, "draft"),
  ]) assert.throws(change, /closed|locked/i);
});

test("a loan booked by hand before payroll kept the account is taken over, not counted twice", () => {
  const { b, bankAccountId, account, employee, clean } = books("Old loans LLC");
  saveBankTransaction(b, u, { bankAccountId, date: "2026-01-05", type: "money_out", description: "Loan to staff", lines: [{ accountId: ADVANCES, taxCodeId: "tax-out-of-scope", description: "Loan", amount: "1000" }] } as never, "post");
  assert.equal(account(ADVANCES), 100_000);
  const given = (who: string, amountMinor: number) => saveAdvance(b, u, { employeeId: employee(who, 200_000), date: "2026-01-05", amountMinor, deductFrom: "2026-02" } as never, "post");
  given("Ali", 60_000);
  assert.deepEqual([account(ADVANCES), account("acct-opening-balance-equity-3900")], [100_000, 0], "already in the books");
  const sara = given("Sara", 70_000);
  assert.equal(account(ADVANCES), 130_000, "400 of it was booked, 300 is new");
  // Corrected and undone, only its own part moves.
  saveAdvance(b, u, { id: sara, employeeId: getAdvance(b, u, sara)!.advance.employeeId, date: "2026-01-05", amountMinor: 40_000, deductFrom: "2026-02" } as never, "post");
  assert.equal(account(ADVANCES), 100_000);
  voidAdvance(b, u, sara);
  assert.equal(account(ADVANCES), 100_000);
  clean();
});

test("someone who may create but not edit makes a pay run, and can't change a draft", async () => {
  const { b, employee, run } = books("Clerks LLC");
  const ids = [employee("One", 100_000), employee("Two", 100_000)];
  const clerk = await M.createAndAddBusinessUser(b, u, { name: "Clerk", email: "clerk@corners.test", password: "password123", role: "standard", capabilities: { payroll: ["view", "create"] } } as never);
  const rows = (id: string) => [{ employeeId: id, extras: {}, advances: {} }];
  assert.equal(savePayRun(b, clerk.userId, { period: "2026-01", date: "2026-01-31", rows: rows(ids[0]) } as never).created, 1);
  assert.throws(() => savePayRun(b, clerk.userId, { period: "2026-01", date: "2026-01-31", rows: rows(ids[0]) } as never), /PERMISSION_DENIED/);
  assert.throws(() => savePayRun(b, clerk.userId, { period: "2026-01", date: "2026-01-31", rows: rows(ids[1]), post: true } as never), /PERMISSION_DENIED/);
  assert.equal(run("2026-01", ids[0]).updated, 1);
});

test("Employee IDs given out never repeat one typed in another case", () => {
  const { b, employee } = books("Numbers LLC");
  employee("Typed", 100_000, { code: "emp-0001" });
  assert.equal(getEmployee(b, u, employee("Next", 100_000))!.code, "EMP-0002");
});

test("the month in a text, however it is written", () => {
  for (const [text, period] of [
    ["November 2026", "2026-11"], ["nov 2026", "2026-11"], ["Sept 2026", "2026-09"], ["Sep. 2026", "2026-09"], ["Nov-2026", "2026-11"], ["May, 2026", "2026-05"], ["2026-11", "2026-11"], ["11/2026", "2026-11"], ["2026/3", "2026-03"],
    ["Salary for November 2026", "2026-11"], ["01/11/2026 - 30/11/2026", "2026-11"], ["2026-11-01 to 2026-11-30", "2026-11"], ["1 Nov to 30 Nov 2026", "2026-11"],
    ["October 2026 and November 2026", null], ["Bonus", null], ["", null], [null, null], ["13/2026", null], ["Mayor 2026", null], ["Q4 2026", null],
  ] as const) assert.equal(periodFromText(text), period, String(text));
  assert.deepEqual(["November 2026", "Nov. 2026", "2026-11", "11/2026", "Salary for November 2026", "Q4 2026"].map(isOnlyAMonth), [true, true, true, true, false, false]);
});

test("someone not entitled to gratuity gets none on a final payslip, whatever the link says", () => {
  const { b, employee } = books("Nationals LLC");
  const id = employee("Aisha", 300_000, { joiningDate: "2020-01-01", gratuityEligible: false });
  assert.equal(listEmployeesForSettlement(b, u).find((row) => row.id === id)!.gratuityEligible, false);
  const lines = newPayslipFormData(b, u, { employeeId: id, period: "2026-03", date: "2026-03-31", final: true, gratuityMinor: 1_648_356, leaveMinor: 50_000 }).initial.lines;
  assert.deepEqual(lines.map((row) => row.itemId), [BASIC, "item-leave-salary"]);
});

test("a pay run opened before someone else saved the month can't undo their work", () => {
  const { b, employee } = books("Two people LLC");
  const id = employee("Una", 500_000);
  const row = (extra: object) => ({ employeeId: id, extras: {}, advances: {}, ...extra });
  const opened = getPayRun(b, u, "2026-03").rows[0];
  const save = (rows: object[], post = false) => savePayRun(b, u, { period: "2026-03", date: "2026-03-31", rows, post } as never);
  save([row({ seen: opened.seen, extras: { "item-overtime-pay": 80_000 }, unpaidDaysMicros: 2_000_000 })]);
  assert.throws(() => save([row({ seen: opened.seen })], true), /payslip of Una was changed by someone else/);
  const [now] = getPayRun(b, u, "2026-03").rows;
  assert.equal(now.payslip!.netMinor, 500_000 + 80_000 - 33_333);
  assert.equal(save([row({ seen: now.seen, extras: { "item-overtime-pay": 80_000 }, unpaidDaysMicros: now.unpaidDaysMicros })], true).posted, 1);
  assert.throws(() => save([row({ seen: now.seen })]), /changed by someone else/);
});

test("a draft made before a raise offers the new salary, and unpaid leave comes off the salary it pays", () => {
  const { b, line, employee } = books("Raises LLC");
  const id = employee("Rania", 500_000);
  const period = "2026-03";
  const save = (extra: object) => { savePayRun(b, u, { period, date: "2026-03-31", rows: [{ employeeId: id, extras: {}, advances: {}, ...extra }] } as never); return getPayRun(b, u, period).rows[0]; };
  assert.equal(save({}).newSalary, null);
  // A line written by hand on the draft is not part of the salary.
  const draftId = getPayRun(b, u, period).rows[0].payslip!.id;
  savePayslip(b, u, { id: draftId, employeeId: id, period, date: "2026-03-31", lines: [line(BASIC, 500_000), { type: "earnings", description: "Air ticket", accountId: line(BASIC, 1).accountId, amountMinor: 90_000 }] } as never);
  const current = getEmployee(b, u, id)!;
  saveEmployee(b, u, { ...current, payItems: [{ itemId: BASIC, amountMinor: 600_000 }], documents: [] } as never);
  const [row] = getPayRun(b, u, period).rows;
  assert.deepEqual([row.salaryMinor, row.newSalary!.salaryMinor], [590_000, 690_000]);
  assert.equal(save({ unpaidDaysMicros: 1_000_000 }).payslip!.netMinor, 590_000 - 16_667);
  const changed = save({ unpaidDaysMicros: 1_000_000, newSalary: true });
  assert.deepEqual([changed.payslip!.netMinor, changed.newSalary], [690_000 - 20_000, null]);
});

test("a posted month keeps showing what each advance took and what was owed before it", () => {
  const { b, bankAccountId, employee } = books("Advances shown LLC");
  const id = employee("Ali", 500_000);
  const give = (amountMinor: number, monthlyDeductionMinor: number | null) => saveAdvance(b, u, { employeeId: id, date: "2026-01-02", amountMinor, monthlyDeductionMinor, deductFrom: "2026-01", bankAccountId } as never, "post");
  give(50_000, null); give(50_000, 10_000);
  const shown = (period: string) => getPayRun(b, u, period).rows[0].advances.map((advance) => [advance.deductionMinor, advance.balanceMinor]);
  const post = (period: string) => savePayRun(b, u, { period, date: `${period}-28`, post: true, rows: getPayRun(b, u, period).rows.map((row) => ({ employeeId: row.employeeId, seen: row.seen, extras: {}, advances: Object.fromEntries(row.advances.map((advance) => [advance.id, advance.deductionMinor])) })) } as never);
  assert.deepEqual(shown("2026-01"), [[50_000, 50_000], [10_000, 50_000]]);
  post("2026-01"); post("2026-02");
  assert.deepEqual([shown("2026-01"), shown("2026-02"), shown("2026-03")], [[[50_000, 50_000], [10_000, 50_000]], [[10_000, 40_000]], [[10_000, 30_000]]]);
});

test("a new salary payment ticks the latest month still to be paid, not years of old ones", () => {
  const { b, employee, run } = books("Ticks LLC");
  const id = employee("Ali", 100_000);
  for (const period of ["2026-01", "2026-02", "2036-01"]) run(period, id);
  const ticked = (options: object) => salaryPaymentFormData(b, u, options as never)!.form.rows.filter((row) => row.ticked).map((row) => row.period);
  assert.deepEqual([ticked({}), ticked({ month: "2026-01" })], [["2026-02"], ["2026-01"]]);
});

test("a payslip keeps an item that was switched off since", () => {
  const { b, line, employee } = books("Items LLC");
  const id = savePayslip(b, u, { employeeId: employee("Ali", 100_000), period: "2026-01", date: "2026-01-31", lines: [line(BASIC, 100_000), { ...line(UNPAID, 3_333, "deduction"), quantityMicros: 1_000_000 }] } as never);
  setPayslipItemsActive(b, u, [UNPAID], false);
  const { items } = editPayslipFormData(b, u, id)!.form;
  assert.ok(items.some((item) => item.id === UNPAID && item.kind === "unpaid_leave"));
  assert.ok(!newPayslipFormData(b, u, {}).items.some((item) => item.id === UNPAID));
});

test("what a final payslip takes back: only what was posted, once, and less the days already taken off", () => {
  const { b, line, employee, run, clean } = books("Take back LLC");
  const settle = (id: string, date = "2026-03-15") => newPayslipFormData(b, u, { employeeId: id, period: "2026-03", date, final: true, gratuityMinor: 1_000_000 });
  const deductions = (form: ReturnType<typeof settle>) => form.initial.lines.filter((row) => row.type === "deduction").map((row) => row.amount);
  // A draft of the month was not paid: it offers the salary up to the last day itself, and nothing is taken twice.
  const draft = employee("Draft", 1_000_000);
  run("2026-03", draft, {}, { post: false });
  assert.deepEqual(deductions(settle(draft)), []);
  saveOffered(b, settle(draft));
  const [row] = getPayRun(b, u, "2026-03").rows.filter((entry) => entry.employeeId === draft);
  assert.equal(row.newSalary!.salaryMinor, 483_871);
  savePayRun(b, u, { period: "2026-03", date: "2026-03-31", post: true, rows: [{ employeeId: draft, seen: row.seen, newSalary: true, extras: {}, advances: {} }] } as never);
  assert.equal(listUnpaidPayslips(b, u).filter((payslip) => payslip.employeeId === draft).reduce((sum, payslip) => sum + payslip.netMinor, 0), 483_871 + 1_000_000);
  // The days after the last one were already unpaid leave.
  const away = employee("Away", 1_000_000);
  run("2026-03", away, { unpaidDaysMicros: 16_000_000 });
  assert.deepEqual(deductions(settle(away)), []);
  // A second final payslip, for something forgotten.
  const twice = employee("Twice", 1_000_000);
  run("2026-03", twice);
  assert.deepEqual(deductions(settle(twice)), ["5161.29"]);
  saveOffered(b, settle(twice));
  assert.deepEqual(deductions(settle(twice)), []);
  assert.ok(line(BASIC, 1).accountId);
  clean();
});

test("re-hired: gratuity counts from the new joining date; a settlement below the plain sum leaves nothing behind", () => {
  const { b, line, employee, clean } = books("Rehired LLC");
  const gratuity = (id: string, period: string, date: string, amountMinor: number) => savePayslip(b, u, { employeeId: id, period, date, lines: [line("item-eosb-gratuity", amountMinor)], autoPost: true } as never);
  const back = employee("Back", 1_000_000, { joiningDate: "2020-01-01", leavingDate: "2023-12-31" });
  gratuity(back, "2023-12", "2023-12-31", 2_800_000);
  saveEmployee(b, u, { ...getEmployee(b, u, back)!, documents: [], joiningDate: "2024-01-01", leavingDate: "2026-03-15" } as never);
  const plain = employee("Plain", 1_000_000, { joiningDate: "2024-01-01", leavingDate: "2026-03-15" });
  const owed = (id: string, period = "2026-04") => previewGratuityAccrual(b, u, period).lines.find((row) => row.employeeId === id)?.liabilityMinor ?? 0;
  assert.ok(owed(back) > 0 && owed(back) === owed(plain));
  postGratuityAccrual(b, u, "2026-02");
  gratuity(plain, "2026-03", "2026-03-15", owed(plain) - 100_000);
  assert.equal(owed(plain, "2026-03"), 0, "settled for what was agreed");
  // Paid out while still employed is not a settlement: the rest stays owed.
  const yearly = employee("Yearly", 1_000_000, { joiningDate: "2024-01-01", leavingDate: "2026-03-15" });
  gratuity(yearly, "2025-01", "2025-01-31", 700_000);
  assert.equal(owed(yearly), owed(back) - 700_000);
  postGratuityAccrual(b, u, "2026-03");
  clean();
});

test("someone on commission only is not paid twice, and normal pay that changes monthly starts in its column", () => {
  const { b, employee } = books("Commission LLC");
  const seller = saveEmployee(b, u, { name: "Seller" } as never);
  const save = (employeeId: string, extra: object, post = false) => savePayRun(b, u, { period: "2026-03", date: "2026-03-31", post, rows: [{ employeeId, advances: {}, extras: {}, ...extra }] } as never);
  const row = (employeeId: string) => getPayRun(b, u, "2026-03").rows.find((entry) => entry.employeeId === employeeId)!;
  save(seller, { extras: { [BONUS]: 500_000 } });
  assert.deepEqual([row(seller).payslip?.netMinor, row(seller).otherPayslips, row(seller).extras], [500_000, 0, { [BONUS]: 500_000 }]);
  assert.equal(save(seller, { extras: { [BONUS]: 500_000 } }, true).updated, 1);
  assert.throws(() => save(seller, { extras: { [BONUS]: 500_000 } }, true), /already has a posted payslip/);

  const fixed = employee("Regular bonus", 500_000, { payItems: [{ itemId: BASIC, amountMinor: 500_000 }, { itemId: BONUS, amountMinor: 100_000 }] });
  assert.deepEqual([row(fixed).salaryMinor, row(fixed).extras], [500_000, { [BONUS]: 100_000 }]);
  save(fixed, { extras: row(fixed).extras });
  assert.deepEqual([row(fixed).payslip!.netMinor, row(fixed).salaryMinor, row(fixed).newSalary], [600_000, 500_000, null]);
});

test("saving a draft from the pay run leaves alone what nobody touched there", () => {
  const { b, line, employee } = books("Untouched LLC");
  const id = employee("Ali", 300_000);
  const unpaid = (amountMinor: number, description: string, days: number | null) => ({ ...line(UNPAID, amountMinor, "deduction"), description, quantityMicros: days === null ? null : days * 1_000_000 });
  const ticket = "item-other-allowance";
  const save = (lines: object[]) => { const draft = getPayRun(b, u, "2026-03").rows[0].payslip; return savePayslip(b, u, { id: draft?.id, employeeId: id, period: "2026-03", date: "2026-03-31", lines } as never); };
  const through = () => {
    const [row] = getPayRun(b, u, "2026-03").rows;
    assert.equal(row.newSalary, null, "no salary changed");
    savePayRun(b, u, { period: "2026-03", date: "2026-03-31", rows: [{ employeeId: id, seen: row.seen, extras: {}, unpaidDaysMicros: row.unpaidDaysMicros, advances: {} }] } as never);
    const { payslip, lines } = getPayslipWithLines(b, u, getPayRun(b, u, "2026-03").rows[0].payslip!.id)!;
    return [payslip.netAmountMinor, lines.filter((entry) => entry.type === "deduction").map((entry) => entry.description)];
  };
  save([line(BASIC, 300_000), line(ticket, 150_000), unpaid(20_000, "Two days, as agreed", 2)]);
  assert.deepEqual(through(), [430_000, ["Two days, as agreed"]], "a one-off allowance is not monthly pay, and the agreed amount stays");
  save([line(BASIC, 300_000), unpaid(60_000, "Absence", null)]);
  assert.deepEqual(through(), [240_000, ["Absence"]], "leave entered as an amount stays");
  // The leaving date came later: a day still costs a thirtieth of the salary the draft pays.
  save([line(BASIC, 300_000)]);
  saveEmployee(b, u, { ...getEmployee(b, u, id)!, documents: [], leavingDate: "2026-03-15" } as never);
  const [row] = getPayRun(b, u, "2026-03").rows;
  assert.deepEqual([row.leave.monthlyMinor, row.leave.days, unpaidLeaveMinor(row.leave, 1)], [300_000, 31, 10_000]);
});

test("one leaver's final payslip keeps its date and does not move everyone else's", () => {
  const { b, sqlite, employee } = books("One leaver LLC");
  const [amy, leo] = [employee("Amy", 300_000), employee("Leo", 300_000)];
  const form = newPayslipFormData(b, u, { employeeId: leo, period: "2026-03", date: "2026-03-10", final: true, gratuityMinor: 100_000 });
  savePayslip(b, u, { employeeId: leo, period: "2026-03", date: "2026-03-10", leavingDate: "2026-03-10", lines: form.initial.lines.map((row) => ({ itemId: row.itemId, type: row.type, description: row.description, accountId: row.accountId, amountMinor: Math.round(Number(row.amount) * 100) })) } as never);
  const run = getPayRun(b, u, "2026-03");
  assert.deepEqual([run.date, run.rows.map((row) => [row.name, row.ownDate])], ["2026-03-31", [["Amy", null], ["Leo", "2026-03-10"]]]);
  savePayRun(b, u, { period: "2026-03", date: run.date, post: true, rows: [amy, leo].map((employeeId) => ({ employeeId, extras: {}, advances: {} })) } as never);
  assert.deepEqual(sqlite.prepare("SELECT p.date FROM payslips p INNER JOIN employees e ON e.id = p.employee_id ORDER BY e.name").pluck().all(), ["2026-03-31", "2026-03-10"]);
});

test("voiding an old bank entry: salaries it had paid are owed again, a loan now kept as an advance is refused", () => {
  const { b, sqlite, bankAccountId, employee, run, account, clean } = books("Old entries LLC");
  const out = (accountId: string, amount: string) => saveBankTransaction(b, u, { bankAccountId, date: "2026-01-05", type: "money_out", description: "Old", lines: [{ accountId, taxCodeId: "tax-out-of-scope", description: "Old", amount }] } as never, "post") as unknown as string;
  const salary = out("acct-payroll-payable-2200", "1000");
  const loan = out(ADVANCES, "1000");
  const ali = employee("Ali", 60_000);
  run("2026-01", ali); run("2026-02", ali);
  settlePayslipsFromLedger(sqlite);
  assert.deepEqual(listUnpaidPayslips(b, u).map((payslip) => [payslip.period, payslip.balanceMinor]), [["2026-02", 20_000]]);
  const advance = saveAdvance(b, u, { employeeId: ali, date: "2026-01-05", amountMinor: 60_000, deductFrom: "2026-04" } as never, "post");
  assert.throws(() => voidBankTransaction(b, u, loan), /Void that advance first/);
  voidBankTransaction(b, u, salary);
  assert.deepEqual(listUnpaidPayslips(b, u).map((payslip) => [payslip.period, payslip.balanceMinor]), [["2026-02", 60_000], ["2026-01", 60_000]]);
  assert.equal(account("acct-payroll-payable-2200"), -120_000);
  voidAdvance(b, u, advance);
  voidBankTransaction(b, u, loan);
  assert.equal(account(ADVANCES), 0);
  clean();
});

test("a corrected reference of an advance reaches the ledger", () => {
  const { b, sqlite, bankAccountId, employee } = books("References LLC");
  const input = { employeeId: employee("Ali", 100_000), date: "2026-01-05", amountMinor: 50_000, deductFrom: "2026-02", bankAccountId };
  const id = saveAdvance(b, u, { ...input, reference: "OLD-1" } as never, "post");
  saveAdvance(b, u, { ...input, id, reference: "NEW-2" } as never, "post");
  assert.deepEqual(sqlite.prepare("SELECT DISTINCT l.reference FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type = 'employee_advance' AND e.source_id = ?").pluck().all(id), ["NEW-2"]);
});

test("a new payslip knows an item that was switched off but is still part of the salary", () => {
  const { b, employee } = books("Switched off LLC");
  const id = employee("Ali", 100_000, { payItems: [{ itemId: BASIC, amountMinor: 100_000 }, { itemId: "item-other-allowance", amountMinor: 10_000 }] });
  setPayslipItemsActive(b, u, ["item-other-allowance"], false);
  assert.deepEqual(newPayslipFormData(b, u, { employeeId: id }).initialDefaults!.inactiveItems.map((item) => item.id), ["item-other-allowance"]);
});
