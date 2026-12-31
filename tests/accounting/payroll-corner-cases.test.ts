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
const { bankTransactionToInput, getBankTransaction, saveBankTransaction, voidBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { recodeSelectedLines } = await import("../../src/modules/accounting/services/find-and-recode-service");
const { setFinancialLockDate } = await import("../../src/modules/accounting/services/financial-lock-service");
const { getEmployee, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayslipWithLines, deleteDraftPayslip, postPayslipToLedger, savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { savePayslipItem } = await import("../../src/modules/payroll/services/payslip-item-service");
const { getAdvance, saveAdvance, voidAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { listUnpaidPayslips, saveSalaryPayment, getSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { getMonthPay, getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { listEmployeeSalaries, previewSalaryDifference, saveSalary } = await import("../../src/modules/payroll/services/salary-service");
const { getSettlement } = await import("../../src/modules/payroll/services/end-of-service-service");
const { saveMonth } = await import("../support/payroll-month");const { salaryPaymentFormData } = await import("../../src/modules/payroll/components/salary-payment-form-data");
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
  const post = (period: string, employeeId: string, options: object = {}) => saveMonth(b, u, period, [employeeId], options);
  const type = (period: string, employeeId: string, entries: object) => saveEntries(b, u, { period, rows: [{ employeeId, ...entries }] });
  const row = (period: string, employeeId: string) => getPayrollMonth(b, u, period).rows.find((entry) => entry.employeeId === employeeId)!;
  const extras = (period: string) => getPayrollMonth(b, u, period).rows.filter((entry) => entry.isExtra);
  const clean = () => assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0), JSON.stringify(reconcileBusinessDatabase(sqlite)));
  return { b, sqlite, bankAccountId, account, line, itemAccount, employee, post, type, row, extras, clean };
}
/** The payslip the form offers, saved as offered. */
function saveOffered(b: string, form: ReturnType<typeof newPayslipFormData>["form"]) {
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
  const form = newPayslipFormData(b, u, { employeeId: leo, period: "2026-03", date: "2026-03-15", final: true, gratuityMinor: 2_250_000 }).form;
  assert.deepEqual(form.initial.lines.map((row) => [row.itemId, row.amount]), [[BASIC, "4838.71"], ["item-eosb-gratuity", "22500.00"]], "15 of 31 days");
  saveOffered(b, form);
  assert.equal(getEmployee(b, u, leo)!.leavingDate, "2026-03-15");
  assert.deepEqual(getPayrollMonth(b, u, "2026-04").rows, [], "not paid the month after");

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

test("the final payslip leaves out a salary already paid with the month", () => {
  const { b, employee, post } = books("Paid already LLC");
  const id = employee("Noa", 1_000_000);
  post("2026-03", id);
  const final = (date: string) => newPayslipFormData(b, u, { employeeId: id, period: "2026-03", date, final: true, gratuityMinor: 500_000 }).form.initial.lines.map((row) => [row.type, row.itemId, row.amount]);
  assert.deepEqual(final("2026-03-31"), [["earnings", "item-eosb-gratuity", "5000.00"]]);
  assert.deepEqual(final("2026-03-15"), [["earnings", "item-eosb-gratuity", "5000.00"], ["deduction", UNPAID, "5161.29"]], "and takes back the 16 days after the last one");
});

test("a bonus paid apart does not take the place of the salary, and is not paid with it again", () => {
  const { b, line, employee, post, type, row, clean, extras } = books("Bonus LLC");
  const ali = employee("Ali", 200_000);
  type("2026-05", ali, { items: { [BONUS]: { amountMinor: 5_000 } } });
  const bonus = savePayslip(b, u, { employeeId: ali, period: "2026-05", date: "2026-05-10", lines: [line(BONUS, 5_000)], autoPost: true } as never);
  const before = row("2026-05", ali);
  assert.deepEqual([before.payslip, before.salaryMinor, before.netMinor, extras("2026-05").length], [null, 200_000, 200_000, 1]);
  assert.equal(post("2026-05", ali).posted, 1);
  assert.deepEqual(listUnpaidPayslips(b, u).map((payslip) => payslip.netMinor).sort(), [200_000, 5_000]);
  const after = row("2026-05", ali);
  assert.ok(after.payslip && after.payslip.id !== bonus && extras("2026-05").length === 1);
  assert.throws(() => post("2026-05", ali), /already has a posted payslip/);
  // Someone who left, with only a bonus in the month: the bonus is listed, and no salary is offered.
  const gone = employee("Gone", 300_000, { isActive: false });
  savePayslip(b, u, { employeeId: gone, period: "2026-05", date: "2026-05-11", lines: [line(BONUS, 7_000)], autoPost: true } as never);
  assert.deepEqual(getPayrollMonth(b, u, "2026-05").rows.filter((entry) => entry.employeeId === gone).map((entry) => [entry.isExtra, entry.netMinor]), [[true, 7_000]]);
  clean();
});

test("the payslips a month makes get the date asked for; one made before keeps its own", () => {
  const { sqlite, employee, post } = books("Dates LLC");
  const [dina, omar] = [employee("Dina", 100_000), employee("Omar", 100_000)];
  post("2026-01", dina, { post: false, date: "2026-01-25" });
  post("2026-01", dina, { date: "2026-02-05" });
  post("2026-01", omar, { date: "2026-02-05" });
  for (const dates of ["SELECT date FROM payslips ORDER BY date", "SELECT date FROM journal_entries WHERE source_type = 'payslip' ORDER BY date"]) assert.deepEqual(sqlite.prepare(dates).pluck().all(), ["2026-01-25", "2026-02-05"]);
});

test("unpaid leave: the same in the form and the month, and a month away pays nothing whatever its length", () => {
  const { b, employee, type, row } = books("Leave LLC");
  const una = employee("Una", 100_000);
  const net = (period: string, days: number) => { type(period, una, { unpaidDaysMicros: days * 1_000_000 }); return row(period, una).netMinor; };
  assert.deepEqual([net("2026-01", 31), net("2026-02", 28), net("2026-04", 30), net("2026-03", 30), net("2026-05", 1), net("2026-06", 0.5)], [0, 0, 0, 0, 96_667, 98_333]);
  const { leave } = newPayslipFormData(b, u, { employeeId: una, period: "2026-07" }).form.initialDefaults!;
  assert.deepEqual([30, 3, 31].map((days) => unpaidLeaveMinor(leave, days)), [100_000, 10_000, 100_000]);
  // Joined on the 20th of a 31-day month: 12 days, and being away for them takes off exactly those.
  const late = employee("Late", 310_000, { joiningDate: "2026-08-20" });
  const joined = newPayslipFormData(b, u, { employeeId: late, period: "2026-08" }).form.initialDefaults!;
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

test("someone who may create but not edit makes payslips and types amounts, and can't post, change somebody else's payslip or a salary", async () => {
  const { b, line, employee } = books("Clerks LLC");
  const [one, two] = [employee("One", 100_000), employee("Two", 100_000)];
  const clerk = (await M.createAndAddBusinessUser(b, u, { name: "Clerk", email: "clerk@corners.test", password: "password123", role: "standard", capabilities: { payroll: ["view", "create"] } } as never)).userId;
  const { made, payslipIds: [id] } = saveMonth(b, clerk, "2026-01", [one], { post: false });
  assert.equal(made, 1);
  saveEntries(b, clerk, { period: "2026-01", rows: [{ employeeId: two, items: { [BONUS]: { amountMinor: 1_000 } } }] });
  // The own draft can be put right, somebody else's not.
  savePayslip(b, clerk, { id, employeeId: one, period: "2026-01", date: "2026-01-31", lines: [line(BASIC, 1_000)] } as never);
  const { payslipIds: [theirs] } = saveMonth(b, u, "2026-02", [one], { post: false });
  for (const change of [
    () => savePayslip(b, clerk, { id: theirs, employeeId: one, period: "2026-02", date: "2026-02-28", lines: [line(BASIC, 1)] } as never),
    () => saveMonth(b, clerk, "2026-01", [one]),
    () => saveMonth(b, clerk, "2026-01", [two]),
    () => saveSalary(b, clerk, { employeeId: one, fromPeriod: "2026-02", items: [{ itemId: BASIC, amountMinor: 1 }] }),
  ]) assert.throws(change, /PERMISSION_DENIED/);
  assert.deepEqual([saveMonth(b, clerk, "2026-01", [one], { post: false }).made, saveMonth(b, u, "2026-01", [one, two]).posted], [0, 2], "a draft already there is left as it is");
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
  assert.equal(getSettlement(b, u, id)!.gratuityEligible, false);
  const lines = newPayslipFormData(b, u, { employeeId: id, period: "2026-03", date: "2026-03-31", final: true, gratuityMinor: 1_648_356, leaveMinor: 50_000 }).form.initial.lines;
  assert.deepEqual(lines.map((row) => row.itemId), [BASIC, "item-leave-salary"]);
});

test("two people on one month: each keeps what the other typed, and nobody posts a figure they did not see", () => {
  const { b, employee, type, row } = books("Two people LLC");
  const id = employee("Una", 500_000);
  const seen = row("2026-03", id).netMinor;
  type("2026-03", id, { items: { "item-overtime-pay": { amountMinor: 80_000 } } });
  type("2026-03", id, { unpaidDaysMicros: 2_000_000 });
  const post = (netMinor: number) => savePayrollMonth(b, u, { period: "2026-03", date: "2026-03-31", rows: [{ employeeId: id, netMinor }] });
  assert.throws(() => post(seen), /pay of Una changed since this page was opened, to AED.5,466\.67/);
  assert.equal(post(500_000 + 80_000 - 33_333).posted, 1);
  assert.throws(() => type("2026-03", id, { unpaidDaysMicros: 0 }), /already has a payslip/);
});

test("a draft made by hand before a raise keeps its pay and says so; without it the month pays the new salary", () => {
  const { b, line, employee, type, row } = books("Raises LLC");
  const id = employee("Rania", 500_000);
  const ticket = { type: "earnings", description: "Air ticket", accountId: line(BASIC, 1).accountId, amountMinor: 90_000 };
  const draftId = savePayslip(b, u, { employeeId: id, period: "2026-03", date: "2026-03-31", lines: [line(BASIC, 500_000), ticket] } as never);
  assert.deepEqual([row("2026-03", id).status, row("2026-03", id).netMinor, row("2026-03", id).note], ["draft", 590_000, null]);
  saveSalary(b, u, { employeeId: id, fromPeriod: "2026-03", items: [{ itemId: BASIC, amountMinor: 600_000 }] });
  assert.deepEqual([row("2026-03", id).netMinor, row("2026-02", id).netMinor, row("2026-04", id).netMinor], [590_000, 500_000, 600_000]);
  assert.match(row("2026-03", id).note!, /made before these changes: Basic Salary/);
  assert.throws(() => type("2026-03", id, { unpaidDaysMicros: 1_000_000 }), /already has a draft payslip/);
  deleteDraftPayslip(b, u, draftId);
  type("2026-03", id, { unpaidDaysMicros: 1_000_000 });
  assert.deepEqual([row("2026-03", id).netMinor, row("2026-03", id).note], [600_000 - 20_000, null]);
});

test("a posted month keeps showing what the advances took, and each payslip what was left after it", () => {
  const { b, bankAccountId, employee, post, row } = books("Advances shown LLC");
  const id = employee("Ali", 500_000);
  const give = (amountMinor: number, monthlyDeductionMinor: number | null) => saveAdvance(b, u, { employeeId: id, date: "2026-01-02", amountMinor, monthlyDeductionMinor, deductFrom: "2026-01", bankAccountId } as never, "post");
  give(50_000, null); give(50_000, 10_000);
  assert.deepEqual(getMonthPay(b, u, id, "2026-01").advances.map((advance) => [advance.deductionMinor, advance.balanceMinor]), [[50_000, 50_000], [10_000, 50_000]]);
  const slips = ["2026-01", "2026-02"].map((period) => post(period, id).payslipIds[0]);
  assert.deepEqual(["2026-01", "2026-02", "2026-03"].map((period) => [row(period, id).advancesMinor, row(period, id).netMinor]), [[60_000, 440_000], [10_000, 490_000], [10_000, 490_000]]);
  assert.deepEqual(slips.map((slip) => getPayslipWithLines(b, u, slip)!.advances.map((advance) => [advance.deductedMinor, advance.balanceAfterMinor])), [[[50_000, 0], [10_000, 40_000]], [[10_000, 30_000]]]);
});

test("a new salary payment ticks the latest month still to be paid, not years of old ones", () => {
  const { b, employee, post } = books("Ticks LLC");
  const id = employee("Ali", 100_000);
  for (const period of ["2026-01", "2026-02", "2036-01"]) post(period, id);
  const ticked = (options: object) => salaryPaymentFormData(b, u, options as never)!.form.rows.filter((row) => row.ticked).map((row) => row.period);
  assert.deepEqual([ticked({}), ticked({ month: "2026-01" })], [["2026-02"], ["2026-01"]]);
});

test("a payslip keeps an item that was switched off since", () => {
  const { b, line, employee } = books("Items LLC");
  const id = savePayslip(b, u, { employeeId: employee("Ali", 100_000), period: "2026-01", date: "2026-01-31", lines: [line(BASIC, 100_000), { ...line(UNPAID, 3_333, "deduction"), quantityMicros: 1_000_000 }] } as never);
  setPayslipItemsActive(b, u, [UNPAID], false);
  const { items } = editPayslipFormData(b, u, id)!.form;
  assert.ok(items.some((item) => item.id === UNPAID && item.kind === "unpaid_leave"));
  assert.ok(!newPayslipFormData(b, u, {}).form.items.some((item) => item.id === UNPAID));
});

test("what a final payslip takes back: only what was posted, once, and less the days already taken off", () => {
  const { b, employee, post, type, row, clean, extras } = books("Take back LLC");
  const settle = (id: string, date = "2026-03-15") => newPayslipFormData(b, u, { employeeId: id, period: "2026-03", date, final: true, gratuityMinor: 1_000_000 }).form;
  const deductions = (form: ReturnType<typeof settle>) => form.initial.lines.filter((line) => line.type === "deduction").map((line) => line.amount);
  // A draft of the month was not paid: nothing is taken back, and it says that it is out of date.
  const draft = employee("Draft", 1_000_000);
  const { payslipIds: [draftId] } = post("2026-03", draft, { post: false });
  assert.deepEqual(deductions(settle(draft)), []);
  saveOffered(b, settle(draft));
  assert.deepEqual([row("2026-03", draft).netMinor, extras("2026-03").length], [1_000_000, 1]);
  assert.match(row("2026-03", draft).note!, /Basic Salary \(15 of 31 days\)/);
  deleteDraftPayslip(b, u, draftId);
  post("2026-03", draft);
  assert.deepEqual(listUnpaidPayslips(b, u).map((payslip) => payslip.netMinor).sort(), [1_000_000, 483_871]);
  // The days after the last one were already unpaid leave.
  const away = employee("Away", 1_000_000);
  type("2026-03", away, { unpaidDaysMicros: 16_000_000 });
  post("2026-03", away);
  assert.deepEqual(deductions(settle(away)), []);
  // Days that were surely after the last one, or surely before it, are counted; the rest moves nothing either way.
  const partly = employee("Partly", 3_100_000);
  type("2026-03", partly, { unpaidDaysMicros: 6_000_000 });
  post("2026-03", partly);
  assert.deepEqual(deductions(settle(partly)), ["9800.00"], "16 of 31 days less the 6 taken off before, at a thirtieth each");
  const known = employee("Known", 3_100_000, { leavingDate: "2026-03-15" });
  type("2026-03", known, { unpaidDaysMicros: 3_000_000 });
  post("2026-03", known);
  assert.deepEqual([deductions(settle(known)), settle(known).initial.lines.length], [[], 1], "nothing is taken back, and nothing paid again");
  // A second final payslip, for something forgotten.
  const twice = employee("Twice", 1_000_000);
  post("2026-03", twice);
  assert.deepEqual(deductions(settle(twice)), ["5161.29"]);
  saveOffered(b, settle(twice));
  assert.deepEqual(deductions(settle(twice)), []);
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

test("someone on commission only is not paid twice, and normal pay that changes monthly starts in its box", () => {
  const { b, employee, post, type, row, extras } = books("Commission LLC");
  const seller = saveEmployee(b, u, { name: "Seller" } as never);
  const commission = (amountMinor: number) => type("2026-03", seller, { items: { [BONUS]: { amountMinor } } });
  assert.equal(row("2026-03", seller).status, "no_salary");
  commission(500_000);
  assert.deepEqual([row("2026-03", seller).status, row("2026-03", seller).netMinor, row("2026-03", seller).items], ["not_made", 500_000, { [BONUS]: 500_000 }]);
  post("2026-03", seller);
  assert.deepEqual([row("2026-03", seller).status, extras("2026-03").length], ["unpaid", 0]);
  assert.throws(() => post("2026-03", seller), /already has a posted payslip/);
  assert.throws(() => commission(1), /already has a payslip/);

  const fixed = employee("Regular bonus", 500_000, { payItems: [{ itemId: BASIC, amountMinor: 500_000 }, { itemId: BONUS, amountMinor: 100_000 }] });
  const shown = () => { const { salaryMinor, additionsMinor, netMinor } = row("2026-03", fixed); return [salaryMinor, additionsMinor, netMinor, getMonthPay(b, u, fixed, "2026-03").boxes.find((box) => box.id === BONUS)!.amountMinor]; };
  assert.deepEqual(shown(), [500_000, 100_000, 600_000, 100_000]);
  type("2026-03", fixed, { items: { [BONUS]: { amountMinor: 0 } } });
  assert.deepEqual(shown(), [500_000, 0, 500_000, 0], "none this month");
  type("2026-03", fixed, { items: { [BONUS]: { amountMinor: 100_000 } } });
  saveSalary(b, u, { employeeId: fixed, fromPeriod: "2026-03", items: [{ itemId: BASIC, amountMinor: 500_000 }, { itemId: BONUS, amountMinor: 120_000 }] });
  assert.deepEqual(shown(), [500_000, 120_000, 620_000, 120_000], "typed back to the usual amount, it follows the salary again");
});

test("a payslip drafted by hand is what the month shows and posts, line for line", () => {
  const { b, line, itemAccount, employee, post, row } = books("Untouched LLC");
  const [agreed, absent] = [employee("Agreed", 300_000), employee("Absent", 300_000)];
  const unpaid = (amountMinor: number, description: string, days: number | null) => ({ ...line(UNPAID, amountMinor, "deduction"), description, quantityMicros: days === null ? null : days * 1_000_000 });
  const draft = (employeeId: string, lines: object[]) => savePayslip(b, u, { employeeId, period: "2026-03", date: "2026-03-20", notes: "Keep me", lines } as never);
  const id = draft(agreed, [line(BASIC, 300_000), line("item-other-allowance", 150_000), { ...line("item-overtime-pay", 6_000), description: "Overtime, 12 hours" }, { itemId: null, type: "earnings", description: "Site visit", accountId: itemAccount(BASIC), amountMinor: 4_000 }, unpaid(20_000, "Two days, as agreed", 2)]);
  const before = getPayslipWithLines(b, u, id)!;
  assert.deepEqual([row("2026-03", agreed).netMinor, row("2026-03", agreed).unpaidDaysMicros, row("2026-03", agreed).note], [440_000, 2_000_000, null]);
  draft(absent, [line(BASIC, 300_000), unpaid(60_000, "Absence", null)]);
  assert.deepEqual([row("2026-03", absent).netMinor, row("2026-03", absent).unpaidDaysMicros, row("2026-03", absent).note], [240_000, 0, null], "leave entered as an amount stays");
  assert.deepEqual([post("2026-03", agreed).payslipIds, post("2026-03", absent).made], [[id], 0]);
  const after = getPayslipWithLines(b, u, id)!;
  assert.deepEqual(after.lines, before.lines);
  assert.deepEqual([after.payslip.documentStatus, after.payslip.date, after.payslip.notes], ["posted", "2026-03-20", "Keep me"]);
  // The leaving date came later: a day of leave typed on the payslip still costs a thirtieth of the salary.
  saveEmployee(b, u, { ...getEmployee(b, u, agreed)!, documents: [], leavingDate: "2026-03-15" } as never);
  assert.equal(unpaidLeaveMinor(editPayslipFormData(b, u, id)!.form.initialDefaults!.leave, 1), 10_000);
});

test("one leaver's final payslip keeps its date and does not move everyone else's", () => {
  const { b, sqlite, employee } = books("One leaver LLC");
  const [amy, leo] = [employee("Amy", 300_000), employee("Leo", 300_000)];
  const form = newPayslipFormData(b, u, { employeeId: leo, period: "2026-03", date: "2026-03-10", final: true, gratuityMinor: 100_000 }).form;
  savePayslip(b, u, { employeeId: leo, period: "2026-03", date: "2026-03-10", leavingDate: "2026-03-10", lines: form.initial.lines.map((row) => ({ itemId: row.itemId, type: row.type, description: row.description, accountId: row.accountId, amountMinor: Math.round(Number(row.amount) * 100) })) } as never);
  const month = getPayrollMonth(b, u, "2026-03");
  assert.deepEqual([month.date, month.rows.map((row) => [row.name, row.payslip?.date])], ["2026-03-31", [["Amy", undefined], ["Leo", "2026-03-10"]]]);
  saveMonth(b, u, "2026-03", [amy, leo]);
  assert.deepEqual(sqlite.prepare("SELECT p.date FROM payslips p INNER JOIN employees e ON e.id = p.employee_id ORDER BY e.name").pluck().all(), ["2026-03-31", "2026-03-10"]);
});

test("voiding an old bank entry: salaries it had paid are owed again, a loan now kept as an advance is refused", () => {
  const { b, sqlite, bankAccountId, employee, post, account, clean } = books("Old entries LLC");
  const out = (accountId: string, amount: string) => saveBankTransaction(b, u, { bankAccountId, date: "2026-01-05", type: "money_out", description: "Old", lines: [{ accountId, taxCodeId: "tax-out-of-scope", description: "Old", amount }] } as never, "post") as unknown as string;
  const salary = out("acct-payroll-payable-2200", "1000");
  const loan = out(ADVANCES, "1000");
  const ali = employee("Ali", 60_000);
  post("2026-01", ali); post("2026-02", ali);
  settlePayslipsFromLedger(sqlite);
  assert.deepEqual(listUnpaidPayslips(b, u).map((payslip) => [payslip.period, payslip.balanceMinor]), [["2026-02", 20_000]]);
  const advance = saveAdvance(b, u, { employeeId: ali, date: "2026-01-05", amountMinor: 60_000, deductFrom: "2026-04" } as never, "post");
  assert.throws(() => voidBankTransaction(b, u, loan), /Cancel that advance first/);
  voidBankTransaction(b, u, salary);
  assert.deepEqual(listUnpaidPayslips(b, u).map((payslip) => [payslip.period, payslip.balanceMinor]), [["2026-02", 60_000], ["2026-01", 60_000]]);
  assert.equal(account("acct-payroll-payable-2200"), -120_000);
  voidAdvance(b, u, advance);
  voidBankTransaction(b, u, loan);
  assert.equal(account(ADVANCES), 0);
  clean();
});

test("an old bank entry that had paid salaries: its words change, its amount doesn't, and moved to a cost the salaries are owed again", () => {
  const { b, sqlite, bankAccountId, employee, post, account, clean } = books("Old entries corrected LLC");
  const line = (accountId: string, amount: string) => ({ accountId, taxCodeId: "tax-out-of-scope", projectId: "", description: "Old", amount });
  const id = saveBankTransaction(b, u, { bankAccountId, date: "2026-01-05", type: "money_out", description: "Old", lines: [line("acct-payroll-payable-2200", "600"), line("acct-operating-expenses-6000", "50")] } as never, "post") as unknown as string;
  const ali = employee("Ali", 60_000);
  post("2026-01", ali); post("2026-02", ali);
  settlePayslipsFromLedger(sqlite);
  const owed = () => listUnpaidPayslips(b, u).map((payslip) => [payslip.period, payslip.balanceMinor]);
  assert.deepEqual(owed(), [["2026-02", 60_000]]);
  const edit = (change: object) => saveBankTransaction(b, u, { ...bankTransactionToInput(getBankTransaction(b, u, id)!), ...change } as never, "post", id);
  edit({ description: "Salaries January" });
  assert.throws(() => edit({ lines: [line("acct-payroll-payable-2200", "500"), line("acct-operating-expenses-6000", "50")] }), /Payroll Payable is kept by payroll/);
  const lines = getBankTransaction(b, u, id)!.lines;
  recodeSelectedLines(b, u, { action: { type: "account", targetAccountId: "acct-purchases-6100" }, lines: [{ lineId: String(lines[1]!.id), sourceType: "bank_transaction", sourceId: id }] });
  assert.deepEqual([owed(), account("acct-payroll-payable-2200")], [[["2026-02", 60_000]], -60_000], "the other line of it moves alone");
  edit({ lines: [line("acct-purchases-6100", "600"), line("acct-purchases-6100", "50")] });
  assert.deepEqual([owed(), account("acct-payroll-payable-2200")], [[["2026-02", 60_000], ["2026-01", 60_000]], -120_000]);
  clean();
});

test("the reference typed on an advance stays on it: the ledger has the advance's number", () => {
  const { b, sqlite, bankAccountId, employee } = books("References LLC");
  const input = { employeeId: employee("Ali", 100_000), date: "2026-01-05", amountMinor: 50_000, deductFrom: "2026-02", bankAccountId };
  const id = saveAdvance(b, u, { ...input, reference: "OLD-1" } as never, "post");
  const entries = () => sqlite.prepare("SELECT COUNT(*) FROM journal_entries").pluck().get();
  const before = entries();
  // Only the words change, so a closed month doesn't hold it.
  setFinancialLockDate(b, u, "2026-01-31");
  saveAdvance(b, u, { ...input, id, reference: "Rent of Ali" } as never, "post");
  assert.deepEqual([getAdvance(b, u, id)!.advance.reference, entries()], ["Rent of Ali", before]);
  assert.deepEqual(sqlite.prepare("SELECT DISTINCT l.reference FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.source_type = 'employee_advance' AND e.source_id = ?").pluck().all(id), ["ADV-0001"]);
});

test("a new payslip knows an item that was switched off but is still part of the salary", () => {
  const { b, employee } = books("Switched off LLC");
  const id = employee("Ali", 100_000, { payItems: [{ itemId: BASIC, amountMinor: 100_000 }, { itemId: "item-other-allowance", amountMinor: 10_000 }] });
  setPayslipItemsActive(b, u, ["item-other-allowance"], false);
  assert.deepEqual(newPayslipFormData(b, u, { employeeId: id }).form.initialDefaults!.inactiveItems.map((item) => item.id), ["item-other-allowance"]);
});

test("a salary corrected without an allowance owes no difference for months that already paid more", () => {
  const { b, employee, post, row } = books("Allowance gone LLC");
  const HOUSING = "item-housing-allowance";
  const id = employee("Ali", 500_000, { payItems: [{ itemId: BASIC, amountMinor: 500_000 }, { itemId: HOUSING, amountMinor: 200_000 }] });
  post("2026-01", id);
  // 7,000 was paid for January; 5,500 all in is less.
  const input = { id: listEmployeeSalaries(b, u, id)[0].id, employeeId: id, fromPeriod: "2024-01", items: [{ itemId: BASIC, amountMinor: 550_000 }], payDifference: true };
  assert.deepEqual(previewSalaryDifference(b, u, input), { difference: null, paidAbove: { amountMinor: 150_000, label: "January 2026" }, overtime: null });
  saveSalary(b, u, input);
  assert.equal(row("2026-02", id).netMinor, 550_000);
});

test("the first salary of someone already paid by hand adds no difference that was not shown", () => {
  const { b, line, row } = books("First salary LLC");
  const id = saveEmployee(b, u, { name: "Sam", joiningDate: "2026-01-01" } as never);
  savePayslip(b, u, { employeeId: id, period: "2026-01", date: "2026-01-31", lines: [line(BASIC, 500_000)], autoPost: true } as never);
  const input = { employeeId: id, fromPeriod: "2026-01", items: [{ itemId: BASIC, amountMinor: 600_000 }], payDifference: true };
  const shown = previewSalaryDifference(b, u, input).difference?.amountMinor ?? 0;
  saveSalary(b, u, input);
  assert.deepEqual([row("2026-02", id).salaryMinor, row("2026-02", id).additionsMinor], [600_000, shown]);
});

test("a deduction that stands among the earnings is not posted; one posted before can still get other words", () => {
  const { b, sqlite, line, itemAccount, employee } = books("Wrong side LLC");
  const DEDUCTION = "item-other-deduction";
  const huda = employee("Huda", 500_000);
  const input = (lines: object[], extra: object = {}) => ({ employeeId: huda, period: "2026-03", date: "2026-03-31", lines, ...extra }) as never;
  const wrong = [line(BASIC, 500_000), line(DEDUCTION, 50_000, "earnings")];
  // Saving the draft is allowed: nothing is lost, and posting says what to do.
  const draft = savePayslip(b, u, input(wrong));
  assert.throws(() => postPayslipToLedger(b, u, draft), /is a deduction but stands under Earnings/);
  assert.throws(() => savePayslip(b, u, input([line(BASIC, 500_000), line(BONUS, 10_000, "deduction")], { id: draft, autoPost: true })), /is an earning but stands under Deductions/);
  savePayslip(b, u, input([line(BASIC, 500_000), line(DEDUCTION, 50_000, "deduction")], { id: draft, autoPost: true }));
  assert.equal(getPayslipWithLines(b, u, draft)!.payslip.netAmountMinor, 450_000);
  // Made and posted by an earlier version of the app.
  sqlite.prepare("UPDATE payslip_lines SET type = 'earnings' WHERE payslip_id = ? AND item_id = ?").run(draft, DEDUCTION);
  savePayslip(b, u, input(wrong, { id: draft, notes: "Checked" }));
  assert.throws(() => savePayslip(b, u, input([...wrong, line(UNPAID, 1_000, "earnings")], { id: draft })), /is a deduction but stands under Earnings/, "but no further one goes there");
  assert.ok(itemAccount(DEDUCTION));
});
