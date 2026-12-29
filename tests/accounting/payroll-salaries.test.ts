import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Salaries valid from a month on: raises, corrections, what a backdated one
// still owes, and what is told about them. Expected amounts are worked out by hand.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-salaries-")), BETTER_AUTH_SECRET: "payroll-salaries-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { getEmployee, listEmployeesPaginated, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayslipDefaults, getPayslipWithLines, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { setPayslipItemsActive } = await import("../../src/modules/payroll/services/payslip-item-service");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { deleteSalary, listEmployeeAdjustments, listEmployeeSalaries, previewSalaryDifference, raiseSalaries, saveSalary } = await import("../../src/modules/payroll/services/salary-service");
const { thisPeriod } = await import("../../src/modules/payroll/services/salary-records");
const { postGratuityAccrual, previewGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { periodEnd, shiftPeriod } = await import("../../src/modules/payroll/payroll-periods");

const { admin } = await seedDemoData();
const u = admin.id;
const BASIC = "item-basic-salary", HOUSING = "item-housing-allowance", OVERTIME = "item-overtime-pay", BONUS = "item-bonus-commission", DAY = 1_000_000;

/** Each test has books of its own. */
function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const items = (basic: number, housing = 0) => [{ itemId: BASIC, amountMinor: basic }, { itemId: HOUSING, amountMinor: housing }];
  const employee = (who: string, basic: number, extra: object = {}) => saveEmployee(b, u, { name: who, joiningDate: "2024-01-01", payItems: items(basic), ...extra } as never);
  const salary = (employeeId: string, fromPeriod: string, basic: number, extra: object = {}) => ({ employeeId, fromPeriod, items: items(basic), ...extra });
  const raise = (...args: Parameters<typeof salary>) => saveSalary(b, u, salary(...args));
  const preview = (...args: Parameters<typeof salary>) => previewSalaryDifference(b, u, salary(...args)).difference;
  const row = (period: string, id: string) => getPayrollMonth(b, u, period).rows.find((entry) => entry.employeeId === id)!;
  /** Posts the payslip of one person for some months, as the month shows it, and returns their ids. */
  const post = (id: string, ...periods: string[]) => periods.map((period) => savePayrollMonth(b, u, { period, date: periodEnd(period), rows: [{ employeeId: id, netMinor: row(period, id).netMinor }] }).payslipIds[0]);
  const type = (period: string, employeeId: string, entry: object) => saveEntries(b, u, { period, rows: [{ employeeId, ...entry }] } as never);
  const line = (itemId: string, amountMinor: number) => ({ itemId, type: "earnings", description: itemId, accountId: sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(itemId) as string, amountMinor });
  const payslip = (employeeId: string, period: string, lines: object[], autoPost = false) => savePayslip(b, u, { employeeId, period, date: periodEnd(period), lines, autoPost } as never);
  const clean = () => assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0), JSON.stringify(reconcileBusinessDatabase(sqlite)));
  return { b, sqlite, items, employee, raise, preview, row, post, type, line, payslip, clean };
}
const kept = (b: string, id: string) => listEmployeeSalaries(b, u, id).map((salary) => [salary.fromPeriod, salary.monthlyMinor]);

test("each month pays the salary valid in it, also an older one posted after the raise", () => {
  const { b, employee, raise, row, post, clean } = books("Raises LLC");
  const ann = employee("Ann", 1_000_000);
  raise(ann, "2026-03", 1_200_000);
  assert.deepEqual(["2025-12", "2026-02", "2026-03", "2026-04"].map((period) => row(period, ann).netMinor), [1_000_000, 1_000_000, 1_200_000, 1_200_000]);
  const [february] = post(ann, "2026-02");
  assert.equal(getPayslipWithLines(b, u, february)!.payslip.netAmountMinor, 1_000_000);
  clean();
});

test("a month before the first salary pays nothing, and says when it starts", () => {
  const { employee, raise, row } = books("Late entry LLC");
  const ben = employee("Ben", 0);
  assert.equal(row("2026-01", ben).status, "no_salary");
  raise(ben, "2026-03", 700_000);
  assert.deepEqual([row("2026-01", ben).netMinor, row("2026-01", ben).status, row("2026-01", ben).note], [0, "no_salary", "The salary starts in March 2026."]);
  assert.equal(row("2026-03", ben).netMinor, 700_000);
});

test("a raise entered ahead waits for its month, on the employee and in the list alike", () => {
  const { b, employee, raise } = books("Ahead LLC");
  const [ann, new_] = [employee("Ann", 1_000_000), employee("Newcomer", 0)];
  const coming = shiftPeriod(thisPeriod(), 2);
  raise(ann, shiftPeriod(thisPeriod(), -3), 1_100_000);
  raise(ann, coming, 1_200_000, { reason: "Promotion" });
  raise(new_, coming, 500_000);
  assert.deepEqual(listEmployeeSalaries(b, u, ann).map((salary) => [salary.state, salary.monthlyMinor, salary.changeMinor, salary.reason]), [["coming", 1_200_000, 100_000, "Promotion"], ["current", 1_100_000, 100_000, null], ["past", 1_000_000, null, null]]);
  const listed = new Map(listEmployeesPaginated(b, u).rows.map((row) => [row.id, row.monthlySalaryMinor]));
  assert.deepEqual([ann, new_].map((id) => [getEmployee(b, u, id)!.monthlySalaryMinor, listed.get(id)]), [[1_100_000, 1_100_000], [0, 0]]);
});

test("deleting the middle one of three salaries lets the first run on to the third", () => {
  const { b, employee, raise, row } = books("Middle LLC");
  const ann = employee("Ann", 1_000_000);
  const march = raise(ann, "2026-03", 1_100_000);
  raise(ann, "2026-05", 1_200_000);
  deleteSalary(b, u, march);
  assert.deepEqual(["2026-02", "2026-04", "2026-05"].map((period) => row(period, ann).netMinor), [1_000_000, 1_000_000, 1_200_000]);
  assert.equal(listEmployeeSalaries(b, u, ann)[0].changeMinor, 200_000);
  assert.throws(() => deleteSalary(b, u, march), /no longer exists/);
  for (const { id } of listEmployeeSalaries(b, u, ann)) deleteSalary(b, u, id);
  assert.equal(row("2026-05", ann).status, "no_salary");
});

test("one salary a month: a second is refused, the one there can be corrected or moved to a free month", () => {
  const { b, employee, raise } = books("Corrections LLC");
  const [ann, ben] = [employee("Ann", 1_000_000), employee("Ben", 800_000)];
  const id = raise(ann, "2026-03", 1_200_000);
  assert.throws(() => raise(ann, "2026-03", 1_300_000), /Ann already has a salary from March 2026/);
  assert.throws(() => raise(ann, "2024-01", 1_300_000, { id }), /already has a salary from January 2024/);
  assert.throws(() => raise(ben, "2026-04", 900_000, { id }), /no longer exists/, "someone else's");
  assert.equal(raise(ann, "2026-04", 1_250_000, { id }), id);
  assert.deepEqual([kept(b, ann), kept(b, ben)], [[["2026-04", 1_250_000], ["2024-01", 1_000_000]], [["2024-01", 800_000]]]);
});

test("a salary without any amount, with an advance or with an item that is gone is refused and changes nothing", () => {
  const { b, employee, raise } = books("Refused LLC");
  const ann = employee("Ann", 1_000_000);
  assert.throws(() => raise(ann, "2026-03", 0), /Enter at least one amount/);
  for (const [itemId, message] of [["item-advance-deduction", /Record an advance under Advances/], ["item-gone", /no longer exists/]] as const)
    assert.throws(() => raise(ann, "2026-03", 0, { items: [{ itemId: BASIC, amountMinor: 1 }, { itemId, amountMinor: 5_000 }] }), message);
  assert.throws(() => raise(ann, "2026-13", 1_200_000), /Choose a month/);
  assert.throws(() => raise("nobody", "2026-03", 1_200_000), /Employee not found/);
  assert.deepEqual(kept(b, ann), [["2024-01", 1_000_000]]);
});

test("a backdated raise pays the difference of one, two or three posted months with the next payslip", () => {
  const { b, employee, raise, preview, row, post, clean } = books("Backdated LLC");
  for (const [name, months, amountMinor, label, payIn] of [
    ["One", ["2026-01"], 200_000, "January 2026", "2026-02"],
    ["Two", ["2026-01", "2026-02"], 400_000, "January 2026 to February 2026", "2026-03"],
    ["Three", ["2026-01", "2026-02", "2026-03"], 600_000, "January 2026 to March 2026", "2026-04"],
  ] as const) {
    const id = employee(name, 1_000_000);
    post(id, ...months);
    assert.deepEqual(preview(id, "2026-01", 1_200_000), { amountMinor, label });
    raise(id, "2026-01", 1_200_000, { payDifference: true });
    const { salaryMinor, additionsMinor, netMinor } = row(payIn, id);
    assert.deepEqual([salaryMinor, additionsMinor, netMinor], [1_200_000, amountMinor, 1_200_000 + amountMinor], name);
    const [payslip] = post(id, payIn);
    assert.deepEqual(getPayslipWithLines(b, u, payslip)!.lines.map((line) => [line.description, line.amountMinor]), [["Basic Salary", 1_200_000], [`Salary Difference: ${label}`, amountMinor]]);
    assert.equal(row(shiftPeriod(payIn, 1), id).netMinor, 1_200_000, "once");
  }
  clean();
});

test("the difference counts days of unpaid leave and a month worked in part at the new salary, only from the month of the raise", () => {
  const { b, employee, preview, type, post } = books("Partial LLC");
  // 200.00 a day less 3 of 30 in February: 2,000 + 1,800 + 2,000.
  const away = employee("Away", 1_000_000);
  type("2026-02", away, { unpaidDaysMicros: 3 * DAY });
  post(away, "2026-01", "2026-02", "2026-03");
  assert.equal(preview(away, "2026-01", 1_200_000)!.amountMinor, 580_000);
  assert.deepEqual(preview(away, "2026-02", 1_200_000), { amountMinor: 380_000, label: "February 2026 to March 2026" });
  // 15 of 31 days: 5,806.45 instead of 4,838.71, and February in full.
  const late = employee("Late", 1_000_000, { joiningDate: "2026-01-17" });
  post(late, "2026-01", "2026-02");
  assert.equal(preview(late, "2026-01", 1_200_000, { id: listEmployeeSalaries(b, u, late)[0].id })!.amountMinor, 96_774 + 200_000);
  // A month away altogether paid nothing, and is owed nothing.
  const absent = employee("Absent", 1_000_000);
  type("2026-01", absent, { unpaidDaysMicros: 31 * DAY });
  post(absent, "2026-01");
  assert.equal(preview(absent, "2026-01", 1_200_000), null);
});

test("a raise in the past that a later one ends owes only the months between", () => {
  const { employee, raise, preview, post } = books("Between LLC");
  const ann = employee("Ann", 1_000_000);
  raise(ann, "2026-03", 1_200_000);
  post(ann, "2026-01", "2026-02", "2026-03", "2026-04");
  assert.deepEqual(preview(ann, "2026-02", 1_100_000), { amountMinor: 100_000, label: "February 2026" });
});

test("a second backdated raise adds to the difference waiting; once that is posted the next one starts anew", () => {
  const { employee, raise, row, post } = books("Twice LLC");
  const ann = employee("Ann", 1_000_000);
  post(ann, "2026-01");
  const id = raise(ann, "2026-01", 1_200_000, { payDifference: true });
  raise(ann, "2026-01", 1_300_000, { id, payDifference: true });
  assert.deepEqual([row("2026-02", ann).additionsMinor, row("2026-02", ann).netMinor], [300_000, 1_600_000]);
  post(ann, "2026-02");
  raise(ann, "2026-02", 1_500_000, { payDifference: true });
  assert.deepEqual([row("2026-02", ann).netMinor, row("2026-03", ann).additionsMinor, row("2026-03", ann).netMinor], [1_600_000, 200_000, 1_700_000]);
});

test("a cut is not taken back, no posted month owes nothing, and a difference is only paid when asked", () => {
  const { sqlite, employee, raise, preview, row, post, line, payslip } = books("No difference LLC");
  const [cut, fresh, drafted, unasked] = ["Cut", "Fresh", "Drafted", "Unasked"].map((name) => employee(name, 1_000_000));
  post(cut, "2026-01");
  post(unasked, "2026-01");
  payslip(drafted, "2026-01", [line(BASIC, 1_000_000)]);
  assert.deepEqual([preview(cut, "2026-01", 900_000), preview(fresh, "2026-01", 1_200_000), preview(drafted, "2026-01", 1_200_000), preview(unasked, "2026-02", 1_200_000)], [null, null, null, null]);
  raise(cut, "2026-01", 900_000, { payDifference: true });
  raise(fresh, "2026-01", 1_200_000, { payDifference: true });
  raise(unasked, "2026-01", 1_200_000);
  assert.deepEqual([cut, fresh, unasked].map((id) => [row("2026-02", id).netMinor, row("2026-02", id).deductionsMinor]), [[900_000, 0], [1_200_000, 0], [1_200_000, 0]]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM payroll_entries").pluck().get(), 0);
});

test("a raise corrected downwards before the difference is paid lowers that difference", () => {
  const { employee, raise, row, post } = books("Typing slip LLC");
  const ann = employee("Ann", 1_000_000);
  post(ann, "2026-01");
  const id = raise(ann, "2026-01", 1_200_000, { payDifference: true });
  raise(ann, "2026-01", 1_100_000, { id, payDifference: true });
  assert.equal(row("2026-02", ann).netMinor, 1_100_000 + 100_000);
});

test("deleting a backdated raise takes the difference that is not paid yet with it", () => {
  const { b, employee, raise, row, post } = books("Undone LLC");
  const ann = employee("Ann", 1_000_000);
  post(ann, "2026-01");
  deleteSalary(b, u, raise(ann, "2026-01", 1_200_000, { payDifference: true }));
  assert.equal(row("2026-02", ann).netMinor, 1_000_000);
});

test("a month voided and made again at the new salary is not paid its difference as well", () => {
  const { b, employee, raise, row, post } = books("Made again LLC");
  const ann = employee("Ann", 1_000_000);
  const [january] = post(ann, "2026-01");
  raise(ann, "2026-01", 1_200_000, { payDifference: true });
  voidPayslip(b, u, january);
  post(ann, "2026-01");
  assert.equal(row("2026-01", ann).netMinor + row("2026-02", ann).netMinor, 2 * 1_200_000);
});

test("the difference of someone who left is on their final payslip", () => {
  const { b, employee, raise, post, payslip } = books("Gone LLC");
  const ann = employee("Ann", 1_000_000, { leavingDate: "2026-03-31" });
  post(ann, "2026-02", "2026-03");
  raise(ann, "2026-02", 1_200_000, { payDifference: true });
  const final = () => getPayslipDefaults(b, u, ann, "2026-03", { final: { lastDay: "2026-03-31", lines: [] } }).lines.map((line) => [line.description, line.amountMinor]);
  assert.deepEqual(final(), [["Salary Difference: February 2026 to March 2026", 400_000]]);
  payslip(ann, "2026-03", getPayslipDefaults(b, u, ann, "2026-03", { final: { lastDay: "2026-03-31", lines: [] } }).lines, true);
  assert.deepEqual(final(), [], "once");
  // The same when the raise starts in the month of that payslip.
  const ben = employee("Ben", 1_000_000, { leavingDate: "2026-03-31" });
  const last = () => getPayslipDefaults(b, u, ben, "2026-03", { final: { lastDay: "2026-03-31", lines: [] } }).lines;
  post(ben, "2026-03");
  raise(ben, "2026-03", 1_100_000, { payDifference: true });
  assert.deepEqual(last().map((line) => line.amountMinor), [100_000]);
  payslip(ben, "2026-03", last(), true);
  assert.deepEqual(last(), []);
});

test("someone paid by an allowance alone, without a basic salary, is owed a difference too", () => {
  const { items, employee, raise, preview, row, post } = books("No basic LLC");
  const ann = employee("Ann", 0, { payItems: items(0, 400_000) });
  assert.deepEqual([row("2026-01", ann).salaryMinor, row("2026-01", ann).status], [400_000, "not_made"]);
  post(ann, "2026-01");
  assert.equal(preview(ann, "2026-01", 0, { items: items(0, 500_000) })?.amountMinor, 100_000);
  raise(ann, "2026-02", 0, { items: items(0, 500_000) });
  assert.equal(row("2026-02", ann).netMinor, 500_000);
});

test("one raise for several: allowances stay, a salary already starting that month is corrected, all or none", () => {
  const { b, items, employee, raise, row, post } = books("Several LLC");
  const ann = employee("Ann", 0, { payItems: items(1_000_000, 300_000) });
  const ben = employee("Ben", 1_000_000);
  raise(ben, "2026-02", 1_100_000, { reason: "Contract" });
  for (const id of [ann, ben]) post(id, "2026-01", "2026-02");
  const none = employee("None", 0, { payItems: items(0, 300_000) });
  const rows = (...ids: string[]) => ids.map((employeeId) => ({ employeeId, basicMinor: 1_200_000 }));
  for (const [refused, message] of [[[ann, none], /no basic salary/], [[ann, ben, ann], /in the list twice/], [[], /at least one/]] as const) assert.throws(() => raiseSalaries(b, u, { fromPeriod: "2026-02", rows: rows(...refused) }), message);
  assert.deepEqual([kept(b, ann), kept(b, ben).length], [[["2024-01", 1_300_000]], 2]);

  raiseSalaries(b, u, { fromPeriod: "2026-02", payDifference: true, rows: rows(ann, ben) });
  assert.deepEqual([kept(b, ann), kept(b, ben)], [[["2026-02", 1_500_000], ["2024-01", 1_300_000]], [["2026-02", 1_200_000], ["2024-01", 1_000_000]]]);
  assert.equal(listEmployeeSalaries(b, u, ben)[0].reason, "Contract", "kept when none is given");
  assert.deepEqual([ann, ben].map((id) => [row("2026-03", id).salaryMinor, row("2026-03", id).additionsMinor]), [[1_500_000, 200_000], [1_200_000, 100_000]]);
});

test("an item switched off goes on in the salaries that have it, through a raise too", () => {
  const { b, items, employee, row } = books("Switched off LLC");
  const ann = employee("Ann", 0, { payItems: items(1_000_000, 300_000) });
  setPayslipItemsActive(b, u, [HOUSING], false);
  raiseSalaries(b, u, { fromPeriod: "2026-02", rows: [{ employeeId: ann, basicMinor: 1_100_000 }] });
  assert.deepEqual(["2026-01", "2026-02"].map((period) => row(period, ann).netMinor), [1_300_000, 1_400_000]);
});

test("gratuity is set aside on the basic salary of its month, and catches up after a raise", () => {
  const { b, employee, raise } = books("Set aside LLC");
  const ann = employee("Ann", 1_000_000);
  raise(ann, "2026-03", 1_200_000);
  // 21 of 30 days' pay a year, over 790 days to the end of February and 821 to the end of March.
  const [february, march] = [1_515_068, 1_889_425];
  assert.deepEqual([previewGratuityAccrual(b, u, "2026-02").totalAmountMinor, previewGratuityAccrual(b, u, "2026-03").totalAmountMinor], [february, march]);
  postGratuityAccrual(b, u, "2026-02");
  assert.equal(previewGratuityAccrual(b, u, "2026-03").totalAmountMinor, march - february);
});

test("who may only look can't change pay, who may only create can't change a salary, who may edit can", async () => {
  const { b, employee, post } = books("Rights LLC");
  const ann = employee("Ann", 1_000_000);
  post(ann, "2026-01");
  const user = async (name: string, ...payroll: string[]) => (await createAndAddBusinessUser(b, u, { name, email: `${name}@salaries.test`, password: "password123", role: "standard", capabilities: { payroll } } as never)).userId;
  const [viewer, creator, editor, outsider] = [await user("viewer", "view"), await user("creator", "view", "create"), await user("editor", "view", "edit"), await user("outsider")];
  const input = { employeeId: ann, fromPeriod: "2026-01", items: [{ itemId: BASIC, amountMinor: 1_200_000 }], payDifference: true };
  const newcomer = { name: "Newcomer", joiningDate: "2026-01-01", payItems: [{ itemId: BASIC, amountMinor: 500_000 }] };
  const denied = /PERMISSION_DENIED/;
  for (const read of [listEmployeeSalaries, listEmployeeAdjustments]) {
    assert.doesNotThrow(() => read(b, viewer, ann));
    assert.throws(() => read(b, outsider, ann), denied);
  }
  assert.throws(() => previewSalaryDifference(b, outsider, input), denied);
  const [{ id }] = listEmployeeSalaries(b, viewer, ann);
  for (const who of [viewer, creator]) for (const change of [
    () => saveSalary(b, who, input), () => saveSalary(b, who, { ...input, id }), () => deleteSalary(b, who, id), () => raiseSalaries(b, who, { fromPeriod: "2026-02", rows: [{ employeeId: ann, basicMinor: 1 }] }),
  ]) assert.throws(change, denied);
  assert.throws(() => saveEmployee(b, viewer, newcomer), denied);
  assert.equal(kept(b, saveEmployee(b, creator, newcomer))[0][1], 500_000, "a new employee starts with a salary");
  assert.throws(() => saveEmployee(b, editor, newcomer), denied);
  assert.equal(previewSalaryDifference(b, viewer, input).difference!.amountMinor, 200_000);
  saveSalary(b, editor, input);
  assert.equal(getPayrollMonth(b, viewer, "2026-02").rows.find((row) => row.employeeId === ann)!.netMinor, 1_400_000);
});

test("saving an employee again leaves the salaries alone, whatever salary it sends", () => {
  const { b, items, employee } = books("Edited LLC");
  const ann = employee("Ann", 1_000_000);
  saveEmployee(b, u, { id: ann, name: "Ann B", joiningDate: "2025-06-01", payItems: items(9_999_999) });
  assert.deepEqual(kept(b, ann), [["2025-06", 1_000_000]], "the first one starts when they joined");
});

test("the activity log says what was changed, and never how much", () => {
  const { b, sqlite, employee, raise, post, type } = books("Discreet LLC");
  const ann = employee("Ann", 1_234_567);
  post(ann, "2026-01");
  const id = raise(ann, "2026-01", 1_345_678, { payDifference: true, reason: "Yearly review" });
  raise(ann, "2026-01", 1_456_789, { id });
  raiseSalaries(b, u, { fromPeriod: "2026-04", rows: [{ employeeId: ann, basicMinor: 1_567_891 }] });
  type("2026-02", ann, { items: { [OVERTIME]: { amountMinor: 45_678, note: "Eid" } } });
  deleteSalary(b, u, id);
  const log = sqlite.prepare("SELECT summary, details_json AS details FROM activity_logs ORDER BY rowid").all() as { summary: string; details: string | null }[];
  assert.deepEqual(log.map((entry) => entry.summary).filter((summary) => /salary|pay of/.test(summary)), [
    'Set the salary of "Ann" from January 2026 (Yearly review)', 'Corrected the salary of "Ann" from January 2026', 'Set the salary of "Ann" from April 2026',
    'Changed the pay of "Ann" for February 2026', 'Deleted the salary of "Ann" from January 2026',
  ]);
  const digits = JSON.stringify(log).replace(/[,.]/g, "");
  for (const amount of [1_234_567, 1_345_678, 1_456_789, 1_567_891, 45_678, 111_111]) assert.ok(!digits.includes(String(amount)), String(amount));
});

test("additions and deductions: posted, on a draft and planned, without the salary and the advances", () => {
  const { b, employee, post, type, line, payslip } = books("Adjustments LLC");
  const ann = employee("Ann", 900_000);
  const bankAccountId = saveBankAccount(b, u, { name: "Bank", currencyCode: "AED" } as never) as string;
  saveAdvance(b, u, { employeeId: ann, date: "2026-01-05", amountMinor: 50_000, deductFrom: "2026-01", bankAccountId }, "post");
  type("2026-01", ann, { items: { [OVERTIME]: { amountMinor: 40_000, note: "Eid" }, [HOUSING]: { amountMinor: 70_000 } }, unpaidDaysMicros: 2 * DAY });
  const [january] = post(ann, "2026-01");
  payslip(ann, "2026-02", [line(BASIC, 900_000), { ...line(BONUS, 60_000), description: "For the big order" }]);
  type("2026-03", ann, { items: { [BONUS]: { amountMinor: 80_000 }, [OVERTIME]: { amountMinor: 0 } }, unpaidDaysMicros: DAY / 2 });
  const listed = () => listEmployeeAdjustments(b, u, ann).map((row) => [row.period, row.status, row.type, row.item, row.amountMinor, Boolean(row.payslipId)]);
  const later = [
    ["2026-03", "planned", "earnings", "Bonus / Commission", 80_000, false], ["2026-03", "planned", "deduction", "Unpaid Leave / Absence", null, false],
    ["2026-02", "draft", "earnings", "Bonus / Commission", 60_000, true],
  ];
  const sorted = (rows: unknown[]) => rows.map((row) => JSON.stringify(row)).sort();
  assert.deepEqual(listed().slice(0, 3), later);
  // Two days of 900.00 / 30 each.
  assert.deepEqual(sorted(listed().slice(3)), sorted([["2026-01", "posted", "earnings", "Overtime Pay", 40_000, true], ["2026-01", "posted", "earnings", "Housing Allowance", 70_000, true], ["2026-01", "posted", "deduction", "Unpaid Leave / Absence", 60_000, true]]));
  const notes = listEmployeeAdjustments(b, u, ann);
  assert.deepEqual([notes.find((row) => row.item === "Overtime Pay")!.description, notes.find((row) => row.status === "draft")!.description, notes[0].description], ["Eid", "For the big order", null]);
  voidPayslip(b, u, january);
  assert.deepEqual(listed().slice(3).map((row) => row[1]), ["planned", "planned", "planned"], "typed for January, and waiting again");
});

test("planned days of unpaid leave read the same as on the payslip", () => {
  const { b, employee, type, post } = books("Same words LLC");
  const ann = employee("Ann", 900_000);
  type("2026-01", ann, { unpaidDaysMicros: DAY });
  const text = () => listEmployeeAdjustments(b, u, ann)[0].description;
  const planned = text();
  post(ann, "2026-01");
  assert.equal(planned, text());
});

test("a bonus paid apart does not hide what is still planned for the month", () => {
  const { b, employee, type, line, payslip, row } = books("Hidden LLC");
  const ann = employee("Ann", 900_000);
  type("2026-01", ann, { items: { [OVERTIME]: { amountMinor: 40_000 } } });
  payslip(ann, "2026-01", [line(BONUS, 60_000)], true);
  assert.equal(row("2026-01", ann).additionsMinor, 40_000);
  assert.deepEqual(listEmployeeAdjustments(b, u, ann).map((entry) => [entry.status, entry.amountMinor]).sort(), [["planned", 40_000], ["posted", 60_000]]);
});

test("recorded leave leaves the salary itself as it was", () => {
  const { b, employee, row } = books("Untouched LLC");
  const ann = employee("Ann", 900_000);
  saveLeave(b, u, { employeeId: ann, type: "unpaid", fromDate: "2026-01-05", toDate: "2026-01-06", daysMicros: 2 * DAY });
  assert.deepEqual([row("2026-01", ann).salaryMinor, row("2026-01", ann).netMinor, kept(b, ann)], [900_000, 840_000, [["2024-01", 900_000]]]);
});
