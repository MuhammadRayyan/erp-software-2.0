import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Overtime typed as hours: worked out on the basic salary of the month, typed
// over, and kept as hours until the payslip is made. Figures are worked out by
// hand: a basic salary of 5,000.00 is 20.8333 an hour.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-overtime-")), BETTER_AUTH_SECRET: "payroll-overtime-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { withItem } = await import("../../src/modules/payroll/components/payslip-form-lines");
const { newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");
const { NIGHT_OVERTIME: NIGHT, overtimeEntry, overtimeMinor, overtimeSum, rateOf, REST_DAY_OVERTIME: REST } = await import("../../src/modules/payroll/overtime");
const { periodEnd } = await import("../../src/modules/payroll/payroll-periods");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getMonthPay, getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { listPayslipItems, savePayslipItem } = await import("../../src/modules/payroll/services/payslip-item-service");
const { getPayslipDefaults, getPayslipWithLines, savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { listEmployeeAdjustments, previewSalaryDifference, saveSalary } = await import("../../src/modules/payroll/services/salary-service");

const { admin } = await seedDemoData();
const u = admin.id;
test.after(closeAllBusinessConnections);
const OVERTIME = "item-overtime-pay", BASIC = "item-basic-salary", HOUR = 1_000_000;
const [JAN, FEB, MAR] = ["2026-01", "2026-02", "2026-03"];

function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const employee = (basicMinor = 500_000, extra: object = {}) => saveEmployee(b, u, { name: "Ann", joiningDate: "2023-01-01", payMethod: "bank", payItems: basicMinor ? [{ itemId: BASIC, amountMinor: basicMinor }] : [], ...extra } as never);
  const type = (period: string, employeeId: string, items: Record<string, { hours?: number; amountMinor?: number; note?: string }>) => saveEntries(b, u, {
    period, rows: [{ employeeId, items: Object.fromEntries(Object.entries(items).map(([id, { hours, amountMinor = 0, note }]) => [id, { amountMinor, note, hoursMicros: hours === undefined ? undefined : hours * HOUR }])) }],
  });
  const row = (period: string, id: string) => getPayrollMonth(b, u, period).rows.find((entry) => entry.employeeId === id)!;
  const post = (period: string, id: string) => savePayrollMonth(b, u, { period, date: periodEnd(period), rows: [{ employeeId: id, netMinor: row(period, id).netMinor }] }).payslipIds[0];
  const lines = (id: string) => getPayslipWithLines(b, u, id)!.lines.map((line) => [line.description, line.amountMinor, line.quantityMicros === null ? null : line.quantityMicros / HOUR]);
  return { b, sqlite, employee, type, row, post, lines };
}

test("an hour is a thirtieth of the month and an eighth of the day, rounded once at the end", () => {
  assert.deepEqual([overtimeMinor(500_000, 6 * HOUR, 12_500), overtimeMinor(500_000, 4 * HOUR, 15_000), overtimeMinor(500_000, 8 * HOUR, 15_000)], [15_625, 12_500, 25_000]);
  // Half an hour, nothing, and what rounds down.
  assert.deepEqual([overtimeMinor(500_000, 0.5 * HOUR, 12_500), overtimeMinor(500_000, 0, 12_500), overtimeMinor(120_004, HOUR, 12_500), overtimeMinor(24, 0.5 * HOUR, 10_000), overtimeMinor(0, HOUR, 12_500)], [1_302, 0, 625, 0, 0]);
  assert.equal(overtimeMinor(240, 0.5 * HOUR, 10_000), 1, "0.5 of a fils goes up");
  const money = (minor: number) => (minor / 100).toFixed(2);
  assert.equal(overtimeSum(500_000, 6 * HOUR, 12_500, 15_625, money), "6 h x 26.04 = 156.25");
  assert.equal(overtimeSum(500_000, 6 * HOUR, 12_500, 20_000, money), "6 h x 26.04 = 156.25, another amount typed");
  assert.deepEqual([overtimeEntry(500_000, 6 * HOUR, 12_500, 15_625), overtimeEntry(500_000, 6 * HOUR, 12_500, 20_000), overtimeEntry(500_000, 0, 12_500, 20_000)].map((entry) => [entry.hoursMicros / HOUR, entry.amountMinor]), [[6, 0], [6, 20_000], [0, 20_000]]);
  assert.deepEqual(["1.25", " 2 ", "1,5", "x", "", "12"].map(rateOf), [12_500, 20_000, null, null, null, null]);
});

test("three kinds of hours in a month, each a line of its own on the payslip", () => {
  const { b, sqlite, employee, type, row, post, lines } = books("Three kinds LLC");
  const ann = employee();
  type(JAN, ann, { [OVERTIME]: { hours: 6 }, [NIGHT]: { hours: 4, note: "Stock taking" }, [REST]: { hours: 8 } });
  const january = row(JAN, ann);
  assert.deepEqual([january.netMinor, january.additionsMinor, january.items[OVERTIME], january.hours, january.unpaidDaysMicros], [553_125, 53_125, 15_625, { [OVERTIME]: 6 * HOUR, [NIGHT]: 4 * HOUR, [REST]: 8 * HOUR }, 0]);
  const box = getMonthPay(b, u, ann, JAN).boxes.find((entry) => entry.id === NIGHT)!;
  assert.deepEqual([box.unit, box.hoursMicros, box.amountMinor, box.note], ["hours", 4 * HOUR, 12_500, "Stock taking"]);
  assert.deepEqual(listEmployeeAdjustments(b, u, ann).map((entry) => [entry.item, entry.description, entry.amountMinor]).sort(), [["Night Overtime", "(4 hours)", null], ["Overtime", "(6 hours)", null], ["Rest Day / Holiday Overtime", "(8 hours)", null]]);
  const id = post(JAN, ann);
  assert.deepEqual(lines(id), [["Basic Salary", 500_000, null], ["Overtime, 6 hours", 15_625, 6], ["Night Overtime, 4 hours: Stock taking", 12_500, 4], ["Rest Day / Holiday Overtime, 8 hours", 25_000, 8]]);
  assert.deepEqual(listEmployeeAdjustments(b, u, ann).find((entry) => entry.item === "Overtime")!.description, "6 hours");
  // Hours are no days of leave, on the month or in the settlement.
  assert.equal(row(JAN, ann).unpaidDaysMicros, 0);
  assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
});

test("hours follow the salary until the payslip is made; an amount typed over stays", () => {
  const { b, employee, type, row, post } = books("Follow LLC");
  const [ann, ben] = [employee(), employee()];
  type(FEB, ann, { [OVERTIME]: { hours: 6 } });
  type(FEB, ben, { [OVERTIME]: { hours: 6, amountMinor: 20_000 } });
  const raise = (employeeId: string) => saveSalary(b, u, { employeeId, fromPeriod: FEB, items: [{ itemId: BASIC, amountMinor: 600_000 }] });
  raise(ann);
  raise(ben);
  // 6,000 / 240 x 1.25 x 6 = 187.50.
  assert.deepEqual([ann, ben].map((id) => [row(FEB, id).items[OVERTIME], row(FEB, id).hours[OVERTIME]]), [[18_750, 6 * HOUR], [20_000, 6 * HOUR]]);
  const before = post(FEB, ann);
  saveSalary(b, u, { employeeId: ann, fromPeriod: MAR, items: [{ itemId: BASIC, amountMinor: 900_000 }] });
  assert.equal(getPayslipWithLines(b, u, before)!.payslip.netAmountMinor, 618_750, "posted: as it was");
  // The same amount typed is the sum again, and follows; no hours are none.
  type(MAR, ben, { [OVERTIME]: { hours: 0.5, amountMinor: 1_563 } });
  saveSalary(b, u, { employeeId: ben, fromPeriod: MAR, items: [{ itemId: BASIC, amountMinor: 500_000 }] });
  assert.equal(row(MAR, ben).items[OVERTIME], 1_302);
  type(MAR, ben, { [OVERTIME]: { hours: 0 } });
  assert.deepEqual([row(MAR, ben).items[OVERTIME], row(MAR, ben).hours], [undefined, {}]);
});

test("without a basic salary the amount is typed; an amount alone stays one", () => {
  const { employee, type, row, post, lines } = books("No basic LLC");
  const ann = employee(0, { payItems: [{ itemId: "item-housing-allowance", amountMinor: 200_000 }] });
  assert.throws(() => type(JAN, ann, { [OVERTIME]: { hours: 6 } }), /Ann has no basic salary for January 2026\. Enter the amount of Overtime\./);
  type(JAN, ann, { [OVERTIME]: { hours: 6, amountMinor: 9_000 } });
  assert.equal(row(JAN, ann).items[OVERTIME], 9_000);
  // Another amount leaves the hours; taking them out leaves the amount.
  type(JAN, ann, { [OVERTIME]: { amountMinor: 8_500 } });
  assert.deepEqual([row(JAN, ann).items[OVERTIME], row(JAN, ann).hours[OVERTIME]], [8_500, 6 * HOUR]);
  type(JAN, ann, { [OVERTIME]: { hours: 0, amountMinor: 8_000 } });
  assert.deepEqual(lines(post(JAN, ann)), [["Housing Allowance", 200_000, null], ["Overtime", 8_000, null]]);
  assert.throws(() => type(FEB, ann, { "item-bonus-commission": { hours: 2 } }), /is no overtime/);
  assert.throws(() => type(FEB, ann, { [OVERTIME]: { hours: 745, amountMinor: 1 } }), /at most 744 hours/);
});

test("hours on a payslip made by hand, on a posted one corrected, and on a final one", () => {
  const { b, employee, type, post, lines } = books("By hand LLC");
  const ann = employee();
  const [overtime] = listPayslipItems(b, u).filter((item) => item.id === OVERTIME);
  const line = (hours: number, amountMinor: number) => ({ itemId: OVERTIME, type: "earnings" as const, description: `Overtime, ${hours} hours`, accountId: overtime.accountId, amountMinor, quantityMicros: hours * HOUR });
  const january = post(JAN, ann);
  const [salary] = getPayslipWithLines(b, u, january)!.lines;
  const save = (hours: number, amountMinor: number) => savePayslip(b, u, { id: january, employeeId: ann, period: JAN, date: "2026-01-31", lines: [salary, line(hours, amountMinor)] } as never);
  // More than 31 is no mistake for hours.
  save(40, 104_167);
  assert.deepEqual(lines(january), [["Basic Salary", 500_000, null], ["Overtime, 40 hours", 104_167, 40]]);
  assert.throws(() => save(800, 100), /at most 744 hours/);
  // February's pay is not touched by it, and a final payslip takes the hours typed for its month.
  type(FEB, ann, { [REST]: { hours: 8 } });
  assert.deepEqual(getPayslipDefaults(b, u, ann, FEB).lines.map((entry) => [entry.description, entry.amountMinor]), [["Basic Salary", 500_000], ["Rest Day / Holiday Overtime, 8 hours", 25_000]]);
  const { form } = newPayslipFormData(b, u, { employeeId: ann, period: FEB, date: "2026-02-14", final: true, unusedDays: 0 });
  const rest = form.initial.lines.find((entry) => entry.itemId === REST)!;
  assert.deepEqual([rest.amount, rest.days, form.items.find((item) => item.id === REST)!.rateBasisPoints], ["250.00", "8", 15_000]);
});

test("another item on a line of hours: the unit changes, and hours never become days", () => {
  const { b, employee, post } = books("Other item LLC");
  const items = listPayslipItems(b, u);
  const line = { itemId: OVERTIME, type: "earnings" as const, description: "Overtime, 6 hours", accountId: "x", amount: "156.25", days: "6", advanceId: null };
  const as = (itemId: string, change: object = {}, basicMinor = 500_000) => { const { description, amount, days } = withItem({ ...line, ...change }, items, itemId, basicMinor, 2); return [description, amount, days]; };
  assert.deepEqual(as("item-leave-salary"), ["Unused leave", "", ""]);
  assert.deepEqual(as("item-bonus-commission"), ["Bonus / Commission", "", ""]);
  assert.deepEqual(as("", { description: "Overtime, 6 hours: Eid" }), ["Eid", "", ""]);
  // Between kinds of overtime it is worked out again, a note stays, and so do words of one's own.
  assert.deepEqual(as(NIGHT), ["Night Overtime, 6 hours", "187.50", "6"]);
  assert.deepEqual(as(NIGHT, { description: "Overtime, 6 hours: Eid", amount: "200" }), ["Night Overtime, 6 hours: Eid", "187.50", "6"]);
  assert.deepEqual(as("item-leave-salary", { description: "Overtime for the fair" }), ["Overtime for the fair", "", ""]);
  // Amounts alone stay.
  assert.deepEqual(as("item-other-allowance", { itemId: "item-bonus-commission", description: "Bonus / Commission", days: "", amount: "80" }), ["Other Allowance", "80", ""]);
  const ann = employee();
  const january = post(JAN, ann);
  const [salary] = getPayslipWithLines(b, u, january)!.lines;
  assert.throws(() => savePayslip(b, u, { id: january, employeeId: ann, period: JAN, date: "2026-01-31", lines: [{ ...salary, quantityMicros: 6 * HOUR }] } as never), /"Basic Salary" takes an amount only/);
});

test("hours of a month whose salary has no basic any more are said until an amount is there", () => {
  const { b, employee, type, row, post, lines } = books("Basic gone LLC");
  const ann = employee();
  type(FEB, ann, { [OVERTIME]: { hours: 6 } });
  assert.equal(row(FEB, ann).note, null);
  saveSalary(b, u, { employeeId: ann, fromPeriod: FEB, items: [{ itemId: "item-housing-allowance", amountMinor: 500_000 }] });
  assert.deepEqual([row(FEB, ann).netMinor, row(FEB, ann).note], [500_000, "Overtime, 6 hours: enter the amount."]);
  assert.deepEqual(getPayslipDefaults(b, u, ann, FEB).overtimeMissing, [{ itemId: OVERTIME, text: "Overtime, 6 hours: enter the amount." }]);
  // The screens send the amount alone; the hours stay beside it.
  type(FEB, ann, { [OVERTIME]: { amountMinor: 15_000 } });
  assert.deepEqual([row(FEB, ann).note, getPayslipDefaults(b, u, ann, FEB).overtimeMissing], [null, []]);
  assert.deepEqual(lines(post(FEB, ann))[1], ["Overtime, 6 hours", 15_000, 6]);
});

test("the salary window names posted months whose overtime stays as it was", () => {
  const { b, employee, type, post } = books("Old overtime LLC");
  const ann = employee();
  type(JAN, ann, { [OVERTIME]: { hours: 6 } });
  for (const period of [JAN, FEB]) post(period, ann);
  const preview = (fromPeriod: string, items: [string, number][]) => previewSalaryDifference(b, u, { employeeId: ann, fromPeriod, items: items.map(([itemId, amountMinor]) => ({ itemId, amountMinor })) }).overtime;
  assert.equal(preview(JAN, [[BASIC, 600_000]]), "January 2026");
  assert.deepEqual([preview(FEB, [[BASIC, 600_000]]), preview(JAN, [[BASIC, 500_000], ["item-housing-allowance", 100_000]])], [null, null], "no overtime in it, or the same basic");
});

test("the rate of a business: never below the law, and only for overtime", () => {
  const { b, employee, type, row } = books("Rates LLC");
  const ann = employee();
  const items = () => Object.fromEntries(listPayslipItems(b, u).map((item) => [item.id, item]));
  const save = (id: string, rateBasisPoints?: number, change: object = {}) => { const { name, type, accountId } = items()[id]; return savePayslipItem(b, u, { id, name, type, accountId, rateBasisPoints, ...change }); };
  assert.deepEqual([OVERTIME, NIGHT, REST].map((id) => [items()[id].name, items()[id].rateBasisPoints, items()[id].kind, items()[id].isVariable]), [["Overtime", 12_500, "overtime", true], ["Night Overtime", 15_000, "overtime", true], ["Rest Day / Holiday Overtime", 15_000, "overtime", true]]);
  type(JAN, ann, { [REST]: { hours: 8 } });
  save(REST, 25_000);
  assert.equal(row(JAN, ann).items[REST], 41_667, "20.8333 x 2.5 x 8");
  assert.throws(() => save(NIGHT, 14_999), /Night Overtime is at least 1\.5 times the basic hour/);
  assert.throws(() => save(OVERTIME, 12_000), /at least 1\.25 times/);
  save(REST, undefined, { name: "Fridays" });
  assert.deepEqual([items()[REST].name, items()[REST].rateBasisPoints], ["Fridays", 25_000], "renamed, it keeps its rate");
  save(BASIC, 20_000);
  assert.equal(items()[BASIC].rateBasisPoints, null);
});
