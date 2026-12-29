import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

/** Pay and gratuity are never paid twice: the final payslip, months posted beyond the last day, and one figure for gratuity everywhere. */
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-final-pay-")), BETTER_AUTH_SECRET: "final-pay-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { saveOpeningBalances } = await import("../../src/modules/accounting/services/opening-balances-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");
const { salaryPaymentFormData } = await import("../../src/modules/payroll/components/salary-payment-form-data");
const { salaryDialogData } = await import("../../src/modules/payroll/components/salary-dialog-data");
const { leaveAtStartOf, leaveBalanceOf } = await import("../../src/modules/payroll/leave-balance");
const { payslipDate, periodEnd, shiftPeriod } = await import("../../src/modules/payroll/payroll-periods");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { readPaidTooMuch } = await import("../../src/modules/payroll/services/corrections");
const { activateEmployees, getEmployee, getEmployeeBalances, listEmployeeOptions, listEmployeesPaginated, recordLastWorkingDay, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getSettlement, listEndOfService } = await import("../../src/modules/payroll/services/end-of-service-service");
const { GRATUITY_EXPENSE_ACCOUNT_ID, getGratuityProvisionBalances, postGratuityAccrual, previewGratuityAccrual, reverseGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { getEmployeeLeave, saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { assertNotPayrollAccount } = await import("../../src/modules/payroll/services/payroll-control-accounts");
const { getPayrollMonth, previewMonthGratuity, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { savePayslipItem } = await import("../../src/modules/payroll/services/payslip-item-service");
const { getPayslipWithLines, postPayslipToLedger, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { paySalaries, voidSalaryPayment } = await import("../../src/modules/payroll/services/salary-payment-service");
const { previewSalaryDifference, saveSalary } = await import("../../src/modules/payroll/services/salary-service");
const { switchOff } = await import("../support/deactivate");
const { admin } = await seedDemoData();
const u = admin.id;
const today = getBusinessTodayIso();
test.after(closeAllBusinessConnections);

const BASIC = "item-basic-salary", GRATUITY = "item-eosb-gratuity", LEAVE_SALARY = "item-leave-salary", SALARIES = "acct-salaries-expense-6100", DAY = 1_000_000;
const [NOV, DEC, JAN] = ["2026-11", "2026-12", "2027-01"];

function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const employee = (who: string, basicMinor: number, extra: object = {}) => saveEmployee(b, u, { name: who, joiningDate: "2024-02-01", payItems: [{ itemId: BASIC, amountMinor: basicMinor }], ...extra } as never);
  const edit = (id: string, change: object) => saveEmployee(b, u, { ...getEmployee(b, u, id)!, documents: [], ...change } as never);
  const rows = (period: string) => getPayrollMonth(b, u, period).rows;
  const row = (period: string, id: string) => rows(period).find((entry) => entry.employeeId === id && !entry.isExtra);
  const post = (id: string, ...periods: string[]) => periods.map((period) => savePayrollMonth(b, u, { period, date: periodEnd(period), rows: [{ employeeId: id, netMinor: row(period, id)!.netMinor }] }).payslipIds[0]);
  const balanceOn = (id: string, fromDate: string, days: number) => saveLeave(b, u, { employeeId: id, type: "balance", fromDate, toDate: fromDate, daysMicros: days * DAY });
  const leave = (id: string, type: "annual" | "unpaid", fromDate: string, toDate: string) => saveLeave(b, u, { employeeId: id, type, fromDate, toDate, daysMicros: ((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000 + 1) * DAY });
  /** The form "Make final payslip" opens, saved as it is. */
  const final = (id: string, lastDay: string, options: { post?: boolean; unusedDays?: number } = {}) => {
    const { isBlocked, form } = newPayslipFormData(b, u, { employeeId: id, period: lastDay.slice(0, 7), date: lastDay, final: true, unusedDays: options.unusedDays });
    assert.equal(isBlocked, false);
    return savePayslip(b, u, {
      employeeId: id, period: form.initial.period, date: form.initial.date, leavingDate: form.initialDefaults!.leavingDate, autoPost: options.post ?? true,
      lines: form.initial.lines.map((line) => ({ itemId: line.itemId || null, type: line.type, description: line.description, accountId: line.accountId, advanceId: line.advanceId, correctsPeriod: line.correctsPeriod, amountMinor: Math.round(Number(line.amount) * 100), quantityMicros: line.days ? Math.round(Number(line.days) * DAY) : null })),
    } as never);
  };
  const bank = () => saveBankAccount(b, u, { name: `Bank ${Math.random()}`, currencyCode: "AED", isCashAccount: false } as never) as string;
  const pay = (payslipId: string, amountMinor: number) => paySalaries(b, u, { date: "2026-12-29", groups: [{ bankAccountId: bank(), lines: [{ payslipId, amountMinor }] }] })[0];
  const status = (id: string) => listEndOfService(b, u).find((entry) => entry.id === id)!;
  const account = (id: string) => sqlite.prepare("SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) FROM journal_lines jl WHERE jl.account_id = ?").pluck().get(id) as number;
  const linesOf = (id: string) => getPayslipWithLines(b, u, id)!.lines.map((line) => [line.description, line.type === "earnings" ? line.amountMinor : -line.amountMinor]);
  const clean = () => assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
  return { b, sqlite, employee, edit, rows, row, post, balanceOn, leave, final, pay, bank, status, account, linesOf, clean };
}

test("the settlement shows what the final payslip pays, and names it afterwards", () => {
  const { b, sqlite, employee, balanceOn, post, final, status, account, linesOf, clean } = books("Settlement LLC");
  const id = employee("Yusuf Ali", 290_000);
  balanceOn(id, "2026-12-20", 4);
  assert.equal(previewGratuityAccrual(b, u, NOV).totalAmountMinor, 575_074);
  postGratuityAccrual(b, u, NOV);
  const [december] = post(id, DEC);
  const before = getSettlement(b, u, id, "2026-12-20")!;
  assert.deepEqual(before.pay!.lines.map((line) => [line.itemKind, line.type === "earnings" ? line.amountMinor : -line.amountMinor]), [["gratuity", 586_197], ["leave_salary", 38_667], ["unpaid_leave", -102_903]]);
  assert.deepEqual([before.pay!.netMinor, before.setAsideMinor, before.salaryDueMinor, before.final, before.tooMuch], [521_961, 575_074, 290_000, null, []], "the month paid in full is taken back, not named again");

  const draft = final(id, "2026-12-20", { post: false });
  assert.deepEqual(linesOf(draft).map(([, minor]) => minor), before.pay!.lines.map((line) => (line.type === "earnings" ? line.amountMinor : -line.amountMinor)));
  const { payslip, lines } = getPayslipWithLines(b, u, draft)!;
  assert.equal(lines.find((line) => line.itemId === LEAVE_SALARY)!.quantityMicros, 4 * DAY);
  const named = getSettlement(b, u, id)!;
  assert.deepEqual([named.final!.number, named.final!.status, named.final!.isDone, named.pay], [payslip.payslipNumber, "draft", true, null], "a draft is named too");
  assert.equal(newPayslipFormData(b, u, { employeeId: id, period: DEC, date: "2026-12-20", final: true }).isBlocked, true);
  const again = { employeeId: id, period: DEC, date: "2026-12-20", leavingDate: "2026-12-20", lines: lines.map((line) => ({ ...line })) };
  assert.throws(() => savePayslip(b, u, again as never), new RegExp(`${payslip.payslipNumber} is the final payslip already, still a draft`));

  // Two drafts from before there was this check: the second does not post.
  sqlite.prepare("UPDATE payslips SET document_status = 'void' WHERE id = ?").run(draft);
  const twin = savePayslip(b, u, again as never);
  sqlite.prepare("UPDATE payslips SET document_status = 'draft' WHERE id = ?").run(draft);
  postPayslipToLedger(b, u, draft);
  assert.throws(() => postPayslipToLedger(b, u, twin), new RegExp(`Final payslip ${payslip.payslipNumber} already pays the gratuity and the unused leave`));
  sqlite.prepare("UPDATE payslips SET document_status = 'void' WHERE id = ?").run(twin);
  // Nor does an ordinary one with the same money, or an old one corrected into it.
  const leaveLine = { itemId: LEAVE_SALARY, type: "earnings", description: "Leave", accountId: SALARIES, amountMinor: 38_667 };
  assert.throws(() => savePayslip(b, u, { employeeId: id, period: DEC, date: "2026-12-29", autoPost: true, lines: [leaveLine] } as never), /already pays the unused leave/);
  assert.throws(() => savePayslip(b, u, { id: december, employeeId: id, period: DEC, date: "2026-12-31", lines: [{ itemId: BASIC, type: "earnings", description: "Basic", accountId: SALARIES, amountMinor: 290_000 }, leaveLine] } as never), /already pays the unused leave/);
  // What the final payslip itself holds can be corrected.
  savePayslip(b, u, { id: draft, employeeId: id, period: DEC, date: "2026-12-20", lines: lines.map((line) => (line.itemId === GRATUITY ? { ...line, amountMinor: line.amountMinor + 100 } : line)) } as never);

  const after = getSettlement(b, u, id)!;
  assert.deepEqual([after.status, after.final!.status, after.final!.toPayMinor, after.pay, after.salaryDueMinor], ["settled", "unpaid", 522_061, null, 290_000]);
  assert.equal(getEmployeeBalances(b, u, getEmployee(b, u, id)!).leaveLeftMicros, 0, "leave paid out is not left");
  // Drawn from what was set aside, the rest a cost on the one gratuity account; the leave stays with salaries.
  assert.deepEqual([account(GRATUITY_EXPENSE_ACCOUNT_ID), account(SALARIES)], [586_297, 290_000 + 38_667 - 102_903]);
  voidPayslip(b, u, draft);
  assert.deepEqual([status(id).status, getSettlement(b, u, id)!.pay!.netMinor, getEmployeeBalances(b, u, getEmployee(b, u, id)!).leaveLeftMicros], ["left", 521_961, 4 * DAY], "voided, it is all to settle again");
  clean();
});

test("somebody who stays longer after the final payslip gets only the rest", () => {
  const { b, employee, edit, balanceOn, final, status } = books("Longer LLC");
  const id = employee("Lena", 900_000);
  balanceOn(id, "2026-12-01", 40);
  final(id, "2026-12-10");
  edit(id, { leavingDate: "2026-12-20" });
  const rest = getSettlement(b, u, id)!;
  assert.deepEqual([rest.status, rest.final!.isDone, rest.leave.unusedDays], ["left", false, 1], "10 more days earn a day of leave, to the half day; the 41 before are paid out");
  const second = final(id, "2026-12-20");
  const gratuity = (period: string) => previewGratuityAccrual(b, u, period).lines.find((line) => line.employeeId === id);
  assert.equal(status(id).status, "settled");
  assert.equal(gratuity(DEC), undefined);
  assert.ok(getPayslipWithLines(b, u, second)!.payslip.netAmountMinor > 0);
  assert.throws(() => savePayslip(b, u, { employeeId: id, period: DEC, date: "2026-12-20", lines: [{ itemId: "item-unpaid-leave", type: "deduction", description: "x", accountId: SALARIES, amountMinor: 1, quantityMicros: 32 * DAY }, { itemId: BASIC, type: "earnings", description: "x", accountId: SALARIES, amountMinor: 1 }] } as never), /at most 31 days/);
});

test("45 days of unused leave paid out change neither the gratuity nor the unpaid days of the month", () => {
  const { b, employee, balanceOn, final, rows } = books("Days LLC");
  const [paid, other] = [employee("Paid", 600_000), employee("Other", 600_000)];
  balanceOn(paid, "2026-12-15", 45);
  final(paid, "2026-12-15");
  assert.equal(rows(DEC).find((entry) => entry.employeeId === paid)!.unpaidDaysMicros, 0);
  assert.equal(getSettlement(b, u, other, "2026-12-15")!.leave.unpaidDays, null);
  assert.equal(salaryDialogData(b, u, getEmployee(b, u, paid)!).employee.gratuity.unpaidDays, 0);
});

test("a leaving date in a posted month says what was paid too much, until it is put right", () => {
  const { b, employee, edit, post, row, status, final, clean } = books("Too much LLC");
  const id = employee("Hiba", 372_000, { joiningDate: "2026-08-01" });
  const [payslipId] = post(id, DEC);
  assert.equal(row(DEC, id)!.note, null);
  edit(id, { leavingDate: "2026-12-15" });
  const number = getPayslipWithLines(b, u, payslipId)!.payslip.payslipNumber;
  const text = new RegExp(`${number} paid 31 days, employed for 15: AED\\s1,920.00 too much\\.$`);
  assert.match(row(DEC, id)!.note!, text);
  assert.equal(row(DEC, id)!.tooMuch!.isPaid, false);
  assert.match(status(id).paidTooMuch!, text);
  assert.equal(status(id).status, "left", "not settled while it stands");
  const settlement = getSettlement(b, u, id)!;
  assert.deepEqual(settlement.tooMuch.map((entry) => [entry.payslipId, entry.amountMinor, entry.dueMinor]), [[payslipId, 192_000, 180_000]]);
  assert.equal(newPayslipFormData(b, u, { employeeId: id, period: DEC, date: "2026-12-15", final: true }).isBlocked, true, "there is nothing to take it from");
  voidPayslip(b, u, payslipId);
  assert.deepEqual([row(DEC, id)!.netMinor, status(id).paidTooMuch], [180_000, null]);
  assert.deepEqual(getSettlement(b, u, id)!.pay!.lines.map((line) => line.amountMinor), [180_000]);
  final(id, "2026-12-15");
  assert.equal(status(id).status, "settled");
  clean();
});

test("paid too much and paid out: the text has the right amount, and the correction ends it", () => {
  const { b, employee, edit, post, row, pay, status } = books("Paid LLC");
  const id = employee("Omar", 310_000, { joiningDate: "2026-08-01" });
  const [payslipId] = post(id, DEC);
  const payment = pay(payslipId, 100_000);
  edit(id, { leavingDate: "2026-12-20" });
  assert.match(row(DEC, id)!.note!, /AED\s1,100.00 too much. It should pay AED\s2,000.00\.$/);
  assert.throws(() => voidPayslip(b, u, payslipId), /is on salary payment/);
  assert.throws(() => savePayslip(b, u, { id: payslipId, employeeId: id, period: DEC, date: "2026-12-31", lines: [{ itemId: BASIC, type: "earnings", description: "Basic Salary", accountId: SALARIES, amountMinor: 90_000 }] } as never), /Lower salary payment \S+ first/);
  const offered = salaryPaymentFormData(b, u, { month: DEC })!.form.rows.find((entry) => entry.payslipId === payslipId)!;
  assert.deepEqual([offered.payableMinor, offered.ticked], [210_000, false], "not ticked by itself");
  const correct = () => savePayslip(b, u, { id: payslipId, employeeId: id, period: DEC, date: "2026-12-31", lines: [{ itemId: BASIC, type: "earnings", description: "Basic Salary (20 of 31 days)", accountId: SALARIES, amountMinor: 200_000 }] } as never);
  correct();
  assert.deepEqual([row(DEC, id)!.note, row(DEC, id)!.toPayMinor, status(id).paidTooMuch, status(id).status], [null, 100_000, null, "settled"]);
  // Moved back, less is due again; the whole month is worked once more without a date.
  edit(id, { leavingDate: "2026-12-10" });
  assert.equal(readPaidTooMuch(getBusinessDb(b, u).sqlite).get(id)![0].amountMinor, 100_000);
  edit(id, { leavingDate: null });
  assert.equal(readPaidTooMuch(getBusinessDb(b, u).sqlite).size, 0);
  voidSalaryPayment(b, u, payment);
});

test("months after the last one: voided while unpaid, taken back by the final payslip once paid", () => {
  const { b, employee, post, pay, final, status, linesOf, row, clean } = books("Later LLC");
  const [unpaid, paid] = [employee("Unpaid", 290_000), employee("Paid", 290_000)];
  const [, second] = post(unpaid, NOV, DEC);
  const [, december] = post(paid, NOV, DEC);
  pay(december, 290_000);
  for (const id of [unpaid, paid]) recordLastWorkingDay(b, u, [id], "2026-11-15");
  assert.match(row(DEC, unpaid)!.note!, /pays December 2026, after the last working day: AED\s2,900.00 too much\.$/);
  const [a, c] = [getSettlement(b, u, unpaid)!, getSettlement(b, u, paid)!];
  assert.deepEqual([a.tooMuch.map((entry) => entry.period), c.tooMuch.map((entry) => entry.period)], [[DEC], []], "November comes off the final payslip either way");
  assert.equal(a.pay!.netMinor - c.pay!.netMinor, 290_000);
  final(unpaid, "2026-11-15");
  assert.equal(status(unpaid).status, "left", "December still stands");
  assert.deepEqual(getSettlement(b, u, unpaid)!.tooMuch.map((entry) => entry.payslipId), [second]);
  voidPayslip(b, u, second);
  assert.equal(status(unpaid).status, "settled");
  assert.ok(linesOf(final(paid, "2026-11-15")).some(([text, minor]) => text === "Salary paid for 31 days too many, December 2026" && minor === -290_000));
  assert.deepEqual([status(paid).status, status(paid).paidTooMuch], ["settled", null]);
  clean();
});

test("payslips made inside their own month are dated today, or the day of the last advance they take back", () => {
  assert.deepEqual([payslipDate("2026-12", "2026-12-29"), payslipDate("2026-11", "2026-12-29"), payslipDate("2027-01", "2026-12-29"), payslipDate("2026-12", "2026-12-31")], ["2026-12-29", "2026-11-30", "2027-01-31", "2026-12-31"]);
  assert.deepEqual([payslipDate("2026-12", "2026-12-20", "2026-12-24"), payslipDate("2026-12", "2026-12-20", "2027-01-02"), payslipDate("2026-12", "2026-12-20", "2026-12-01")], ["2026-12-24", "2026-12-31", "2026-12-20"]);
  const { b, employee, bank } = books("Dates LLC");
  const id = employee("Dana", 500_000);
  const period = today.slice(0, 7);
  assert.equal(getPayrollMonth(b, u, period).date, today);
  assert.equal(getPayrollMonth(b, u, shiftPeriod(period, -1)).date, periodEnd(shiftPeriod(period, -1)));
  assert.equal(newPayslipFormData(b, u, { employeeId: id }).form.initial.date, today);
  // The days, the leave and the gratuity go by the month: another date changes no amount.
  const { date, rows } = getPayrollMonth(b, u, period);
  assert.equal(rows[0].netMinor, 500_000);
  saveAdvance(b, u, { employeeId: id, date: periodEnd(period), amountMinor: 10_000, deductFrom: period, bankAccountId: bank() } as never, "post");
  const withAdvance = getPayrollMonth(b, u, period);
  assert.equal(withAdvance.date, periodEnd(period));
  const [payslipId] = savePayrollMonth(b, u, { period, date: withAdvance.date, rows: [{ employeeId: id, netMinor: withAdvance.rows[0].netMinor }] }).payslipIds;
  assert.equal(getPayslipWithLines(b, u, payslipId)!.payslip.paidDays, Number(periodEnd(period).slice(8)));
  assert.ok(date <= withAdvance.date);
});

test("setting the leave balance unchanged changes nothing, and one day has one balance", async () => {
  const { b, employee, balanceOn, leave } = books("Balance LLC");
  const id = employee("Fadi", 600_000);
  const read = () => getEmployeeLeave(b, u, getEmployee(b, u, id)!);
  const offered = (day: string) => { const { rows, employee: person, paidOut } = read(); return leaveAtStartOf(person, [...rows].reverse(), paidOut, day)! / DAY; };
  balanceOn(id, today, 18);
  leave(id, "annual", addDaysIso(today, 30), addDaysIso(today, 33));
  leave(id, "annual", today, addDaysIso(today, 2));
  assert.equal(read().balance!.leftMicros, 11 * DAY);
  for (let time = 0; time < 3; time += 1) {
    assert.equal(offered(today), 18);
    balanceOn(id, today, offered(today));
    assert.deepEqual([read().balance!.leftMicros, read().rows.filter((row) => row.type === "balance").length], [11 * DAY, 1]);
  }
  // Entered unchanged for any other day, it leaves what is left later as it was.
  const { rows: all, employee: person } = read();
  const entries = [...all].reverse();
  const paidOut = [{ date: addDaysIso(today, 5), micros: 2 * DAY }];
  const later = addDaysIso(today, 60);
  for (const days of [0, 1, 5, 6, 31, 45]) {
    const day = addDaysIso(today, days);
    const entered = [...entries, { type: "balance", fromDate: day, daysMicros: leaveAtStartOf(person, entries, paidOut, day)! }].sort((x, y) => x.fromDate.localeCompare(y.fromDate));
    assert.equal(leaveBalanceOf(person, entered, paidOut, later)!.leftMicros, leaveBalanceOf(person, entries, paidOut, later)!.leftMicros, day);
  }
  balanceOn(id, today, 12);
  assert.deepEqual([read().balance!.leftMicros, read().rows.filter((row) => row.type === "balance").length], [5 * DAY, 1], "a second balance on the same day replaces the first");
  // One moved onto the day of another takes its place.
  const older = balanceOn(id, addDaysIso(today, -20), 3);
  saveLeave(b, u, { id: older, employeeId: id, type: "balance", fromDate: today, toDate: today, daysMicros: 9 * DAY });
  assert.deepEqual([read().balance!.leftMicros, read().rows.filter((row) => row.type === "balance").length], [2 * DAY, 1]);
  const { userId: creator } = await createAndAddBusinessUser(b, u, { name: "creator", email: "creator@final.test", password: "password123", role: "standard", capabilities: { payroll: ["view", "create"] } } as never);
  assert.throws(() => saveLeave(b, creator, { employeeId: id, type: "balance", fromDate: today, toDate: today, daysMicros: DAY }), /PERMISSION_DENIED/, "replacing is editing");
});

test("one figure for gratuity: the list, the employee, the settlement, the salary window and what is set aside", () => {
  const { b, employee, post, leave, balanceOn } = books("One figure LLC");
  const id = employee("Rajesh", 380_000, { joiningDate: "2024-01-01" });
  balanceOn(id, "2026-12-01", 0);
  const figures = (at: string) => {
    const person = getEmployee(b, u, id)!;
    const { gratuity } = salaryDialogData(b, u, person).employee;
    const settlement = getSettlement(b, u, id)!;
    const all = [getEmployeeBalances(b, u, person).gratuityMinor, listEmployeesPaginated(b, u).rows[0].gratuityMinor, listEndOfService(b, u)[0].gratuityMinor, settlement.pay!.lines.find((line) => line.itemKind === "gratuity")!.amountMinor];
    assert.equal(new Set(all).size, 1, `${at}: ${all.join()}`);
    assert.equal(gratuity.unpaidDays, settlement.leave.unpaidDays ?? 0, at);
    return settlement.leave.unpaidDays;
  };
  assert.equal(figures("nothing yet"), null);
  const [november] = post(id, NOV);
  leave(id, "unpaid", "2026-11-10", "2026-11-14");
  assert.equal(figures("recorded after the month was posted"), 5);
  assert.equal(previewGratuityAccrual(b, u, NOV).lines[0].liabilityMinor, previewGratuityAccrual(b, u, NOV).lines[0].amountMinor);
  leave(id, "unpaid", "2026-12-01", "2026-12-03");
  assert.equal(figures("December still open"), 8);
  const [december] = post(id, DEC);
  assert.equal(figures("both taken off by December"), 8);
  const booked = previewMonthGratuity(b, u, DEC).amountMinor;
  voidPayslip(b, u, december);
  assert.equal(figures("December voided"), 8);
  assert.equal(previewGratuityAccrual(b, u, DEC).totalAmountMinor, booked);
  post(id, JAN);
  assert.equal(getSettlement(b, u, id, "2027-01-31")!.leave.unpaidDays, 8, "taken off by January, and still each once");
  post(id, DEC);
  assert.equal(getSettlement(b, u, id, "2027-01-31")!.leave.unpaidDays, 8);
  voidPayslip(b, u, november);
  assert.equal(figures("November voided"), 8);
});

test("days typed for a month count before and after its payslip, also on a draft", () => {
  const { b, employee, row } = books("Typed LLC");
  const id = employee("Tara", 380_000, { joiningDate: "2024-01-01" });
  const days = () => getSettlement(b, u, id, "2026-12-31")!.leave.unpaidDays;
  saveEntries(b, u, { period: DEC, rows: [{ employeeId: id, unpaidDaysMicros: 2.5 * DAY }] });
  assert.equal(days(), 2.5);
  const save = (isPosted: boolean) => savePayrollMonth(b, u, { period: DEC, date: "2026-12-31", post: isPosted, rows: [{ employeeId: id, netMinor: row(DEC, id)!.netMinor }] }).payslipIds[0];
  const draft = save(false);
  assert.equal(days(), 2.5);
  postPayslipToLedger(b, u, draft);
  assert.equal(days(), 2.5);
  // Days after the last working day are no leave.
  saveLeave(b, u, { employeeId: id, type: "unpaid", fromDate: "2027-01-10", toDate: "2027-01-20", daysMicros: 11 * DAY });
  assert.equal(getSettlement(b, u, id, "2027-01-12")!.leave.unpaidDays, 5.5);
});

test("gratuity already set aside in the old books counts once", () => {
  const setUp = (name: string, openingMinor: number, accountName = "Staff gratuity provision") => {
    const own = books(name);
    const { b, sqlite, employee } = own;
    sqlite.prepare("INSERT INTO accounts (id, name, type, subtype, group_id, is_system, is_active, created_at, updated_at) SELECT 'acct-own', ?, 'liability', 'current_liability', (SELECT group_id FROM accounts WHERE type = 'liability' AND subtype = 'current_liability' AND group_id IS NOT NULL LIMIT 1), 0, 1, '2026-01-01', '2026-01-01'").run(accountName);
    employee("Ann", 1_000_000, { joiningDate: "2020-01-01" });
    employee("Ben", 800_000, { joiningDate: "2023-01-01" });
    saveOpeningBalances(b, u, "2026-10-31", [{ accountId: "acct-own", debitMinor: 0, creditMinor: openingMinor }] as never);
    const owed = previewGratuityAccrual(b, u, NOV).closingProvisionMinor;
    return { ...own, owed };
  };
  const tied = (b: string) => { const { subledgerMinor, glMinor } = getGratuityProvisionBalances(b, u); assert.equal(subledgerMinor, glMinor); return glMinor; };

  const { b, account, owed, post, clean, sqlite } = setUp("Old books LLC", 2_200_000);
  const preview = previewGratuityAccrual(b, u, NOV);
  assert.deepEqual([preview.totalAmountMinor, preview.heldBefore, preview.accountNames.provision], [owed - 2_200_000, { amountMinor: 2_200_000, isOpening: true }, "Staff gratuity provision"]);
  assert.deepEqual([previewMonthGratuity(b, u, NOV).amountMinor, previewMonthGratuity(b, u, NOV).heldBefore?.amountMinor], [owed - 2_200_000, 2_200_000]);
  assert.equal(postGratuityAccrual(b, u, NOV).totalAmountMinor, owed - 2_200_000);
  assert.equal(tied(b), owed);
  assert.equal(account(GRATUITY_EXPENSE_ACCOUNT_ID), owed - 2_200_000);
  // Again, and the next month: only what is new.
  assert.equal(postGratuityAccrual(b, u, NOV).totalAmountMinor, owed - 2_200_000);
  assert.equal(tied(b), owed);
  const december = previewGratuityAccrual(b, u, DEC);
  assert.deepEqual([december.heldBefore, december.totalAmountMinor], [null, december.closingProvisionMinor - owed]);
  postGratuityAccrual(b, u, DEC);
  assert.equal(tied(b), december.closingProvisionMinor);
  // Undone, the old amount is nobody's again, and counts again.
  reverseGratuityAccrual(b, u, DEC);
  reverseGratuityAccrual(b, u, NOV);
  assert.deepEqual([getGratuityProvisionBalances(b, u).subledgerMinor, getGratuityProvisionBalances(b, u).glMinor], [0, 2_200_000]);
  assert.equal(postGratuityAccrual(b, u, DEC).totalAmountMinor, december.closingProvisionMinor - 2_200_000);
  assert.equal(tied(b), december.closingProvisionMinor);
  // A final payslip draws on it as ever.
  const ann = sqlite.prepare("SELECT id FROM employees WHERE name = 'Ann'").pluck().get() as string;
  post(ann, NOV);
  assert.equal(getSettlement(b, u, ann)!.setAsideMinor, december.lines.find((line) => line.employeeId === ann)!.liabilityMinor);
  clean();

  const more = setUp("More than owed LLC", 50_000_000);
  assert.equal(postGratuityAccrual(more.b, u, NOV).totalAmountMinor, more.owed - 50_000_000);
  assert.deepEqual([tied(more.b), more.account(GRATUITY_EXPENSE_ACCOUNT_ID)], [more.owed, more.owed - 50_000_000], "the rest is released");
  const exact = setUp("Exactly LLC", more.owed);
  assert.deepEqual([postGratuityAccrual(exact.b, u, NOV).totalAmountMinor, tied(exact.b), exact.account(GRATUITY_EXPENSE_ACCOUNT_ID)], [0, more.owed, 0]);
  exact.clean();
});

test("salaries owed from before: the refusal says the way out, as long as the opening amount is there", () => {
  const { b, sqlite, employee, post } = books("Owed before LLC");
  saveOpeningBalances(b, u, "2026-11-30", [{ accountId: "acct-payroll-payable-2200", debitMinor: 0, creditMinor: 1_240_000 }] as never);
  const refuse = () => assertNotPayrollAccount(sqlite, ["acct-payroll-payable-2200"]);
  refuse();
  const id = employee("Nadia", 620_000);
  post(id, DEC);
  assert.throws(refuse, /AED\s12,400.00 of it is from your opening balances. Take it out there and make the payslips of November 2026 instead, dated 30 Nov 2026\.$/);
  saveOpeningBalances(b, u, "2026-11-30", [] as never);
  post(id, NOV);
  assert.throws(refuse, /so the payslips show as paid\.$/);
});

test("a salary corrected downwards says what the posted months paid above it", () => {
  const { b, employee, post, row } = books("Lower LLC");
  const id = employee("Maria", 620_000);
  const save = (fromPeriod: string, amountMinor: number, salaryId?: string) => ({ id: salaryId, employeeId: id, fromPeriod, payDifference: true, items: [{ itemId: BASIC, amountMinor }] });
  post(id, NOV, DEC);
  const raise = saveSalary(b, u, save(NOV, 700_000));
  assert.equal(row(JAN, id)!.netMinor, 700_000 + 160_000);
  post(id, JAN);
  assert.deepEqual(previewSalaryDifference(b, u, save(NOV, 700_000, raise)), { difference: null, paidAbove: null });
  assert.deepEqual(previewSalaryDifference(b, u, save(NOV, 650_000, raise)), { difference: null, paidAbove: { amountMinor: 150_000, label: "November 2026 to January 2027" } });
  // A month on: only the months from there on, the ones before keep their salary.
  assert.deepEqual(previewSalaryDifference(b, u, save("2027-02", 600_000)), { difference: null, paidAbove: null });
  assert.deepEqual(previewSalaryDifference(b, u, save(JAN, 600_000)).paidAbove, { amountMinor: 100_000, label: "January 2027" });
  saveSalary(b, u, save(NOV, 650_000, raise));
  assert.equal(row("2027-02", id)!.netMinor, 650_000, "said, not taken back");
});

test("the leaving date decides who works here: lists, totals and pickers, while the month they left in is still paid", async () => {
  const { b, sqlite, employee, rows, status } = books("Status LLC");
  const [yesterday, tomorrow] = [addDaysIso(today, -1), addDaysIso(today, 1)];
  const period = today.slice(0, 7), start = `${period}-01`;
  const people = { stays: employee("Stays", 100_000), inside: employee("Inside", 200_000), before: employee("Before", 400_000), soon: employee("Soon", 800_000), off: employee("Off", 1_600_000) };
  const names = (state?: string) => listEmployeesPaginated(b, u, { status: state }).rows.map((entry) => entry.name);
  const month = () => rows(period).map((entry) => entry.name);
  assert.equal(rows(period).reduce((sum, entry) => sum + entry.netMinor, 0), 3_100_000);
  const day = yesterday >= start ? yesterday : today;
  assert.equal(recordLastWorkingDay(b, u, [people.inside], day).successCount, 1);
  recordLastWorkingDay(b, u, [people.before], addDaysIso(start, -1));
  recordLastWorkingDay(b, u, [people.soon], tomorrow);
  switchOff(sqlite, [people.off]);

  assert.deepEqual([names(), names("left"), names("inactive"), names("all").length], [day < today ? ["Soon", "Stays"] : ["Inside", "Soon", "Stays"], day < today ? ["Before", "Inside"] : ["Before"], ["Off"], 5]);
  const { summary } = listEmployeesPaginated(b, u);
  assert.equal(summary.monthlySalaryMinor, day < today ? 900_000 : 1_100_000);
  assert.deepEqual(listEmployeeOptions(b, u, people.before).map((entry) => entry.name).filter((name) => name !== "Inside"), ["Before", "Soon", "Stays"], "a document keeps the one it names");
  // Who left inside the month is still to be paid for the days worked, switched off or not.
  assert.deepEqual(month(), ["Inside", "Soon", "Stays"]);
  switchOff(sqlite, [people.inside]);
  assert.deepEqual(month(), ["Inside", "Soon", "Stays"]);
  assert.equal(rows(period).find((entry) => entry.name === "Inside")!.netMinor, Math.round((200_000 * Number(day.slice(8))) / Number(periodEnd(period).slice(8))));
  assert.equal(status(people.inside).status, "left");

  assert.match(recordLastWorkingDay(b, u, [people.stays], "2020-01-01").errors[0].error, /before the joining date, 01 Feb 2024/);
  assert.throws(() => recordLastWorkingDay(b, u, [people.stays], "2026-02-30"), /last working day/);
  // Taken back while nothing is settled; afterwards only as a new employment.
  activateEmployees(b, u, [people.inside, people.off]);
  assert.deepEqual([names().includes("Inside"), names().includes("Off"), getEmployee(b, u, people.inside)!.leavingDate], [true, true, null]);
  assert.equal(getEmployee(b, u, people.soon)!.leavingDate, tomorrow);
  activateEmployees(b, u, [people.soon]);
  assert.equal(getEmployee(b, u, people.soon)!.leavingDate, tomorrow, "a date still to come stays");
  savePayslip(b, u, { employeeId: people.inside, period: "2026-11", date: "2026-11-20", leavingDate: "2026-11-20", autoPost: true, lines: [{ itemId: BASIC, type: "earnings", description: "Basic", accountId: SALARIES, amountMinor: 1_000 }] } as never);
  assert.match(activateEmployees(b, u, [people.inside]).errors[0].error, /The final payslip, PS-\d+, is posted/);
  const { userId: viewer } = await createAndAddBusinessUser(b, u, { name: "viewer", email: "viewer@final.test", password: "password123", role: "standard", capabilities: { payroll: ["view", "create"] } } as never);
  assert.throws(() => recordLastWorkingDay(b, viewer, [people.stays], today), /PERMISSION_DENIED/);
  assert.throws(() => activateEmployees(b, viewer, [people.stays]), /PERMISSION_DENIED/);
});

test("gratuity goes to one cost account, unless somebody chose another", () => {
  const { b, sqlite, employee, final, account, clean } = books("One account LLC");
  const itemAccount = () => sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(GRATUITY);
  assert.equal(itemAccount(), SALARIES);
  const payslipId = final(employee("Una", 300_000), "2026-12-20");
  const paid = getPayslipWithLines(b, u, payslipId)!.lines.find((line) => line.itemId === GRATUITY)!.amountMinor;
  assert.deepEqual([account(GRATUITY_EXPENSE_ACCOUNT_ID), itemAccount()], [paid, GRATUITY_EXPENSE_ACCOUNT_ID]);
  clean();
  const own = books("Own account LLC");
  savePayslipItem(own.b, u, { id: GRATUITY, name: "End of Service Gratuity", type: "earnings", accountId: SALARIES, isVariable: false, isActive: true });
  own.final(own.employee("Vera", 300_000), "2026-12-20");
  assert.deepEqual([own.account(GRATUITY_EXPENSE_ACCOUNT_ID), own.sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(GRATUITY)], [0, SALARIES]);
});
