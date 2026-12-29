import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// What the review of the second round found (2026-12-28): differences after a
// raise in every order of posting, leaving in a month already paid, unpaid leave
// recorded late or beyond the last day, and one gratuity figure everywhere.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-review-")), BETTER_AUTH_SECRET: "payroll-review-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { getEmployee, getEmployeeBalances, listEmployeesPaginated, recordLastWorkingDay, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { deleteDraftPayslip, getPayslipDefaults, getPayslipWithLines, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { saveSalary } = await import("../../src/modules/payroll/services/salary-service");
const { leaveBalances, saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { postGratuityAccrual, reverseGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { getSettlement, listEndOfService } = await import("../../src/modules/payroll/services/end-of-service-service");
const { periodEnd } = await import("../../src/modules/payroll/payroll-periods");

const { admin } = await seedDemoData();
const u = admin.id;
const BASIC = "item-basic-salary", HOUSING = "item-housing-allowance", GRATUITY = "item-eosb-gratuity", DAY = 1_000_000;
const JAN = "2026-01", FEB = "2026-02", MAR = "2026-03", APR = "2026-04";

/** Each test has books of its own. */
function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const items = (basic: number, housing = 0) => [{ itemId: BASIC, amountMinor: basic }, { itemId: HOUSING, amountMinor: housing }];
  const employee = (basic = 1_000_000, extra: object = {}) => saveEmployee(b, u, { name: "Ann", joiningDate: "2024-01-01", payItems: items(basic), ...extra } as never);
  const row = (period: string, id: string) => getPayrollMonth(b, u, period).rows.find((entry) => entry.employeeId === id && !entry.isExtra)!;
  const post = (id: string, ...periods: string[]) => periods.map((period) => savePayrollMonth(b, u, { period, date: periodEnd(period), rows: [{ employeeId: id, netMinor: row(period, id).netMinor }] }).payslipIds[0]);
  const raise = (employeeId: string, fromPeriod: string, basic: number, payDifference = true) => saveSalary(b, u, { employeeId, fromPeriod, payDifference, items: items(basic, getEmployee(b, u, employeeId)!.payItems.find((item) => item.itemId === HOUSING)?.amountMinor) });
  const unpaid = (employeeId: string, fromDate: string, toDate: string) => saveLeave(b, u, { employeeId, type: "unpaid", fromDate, toDate, daysMicros: ((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000 + 1) * DAY });
  const final = (id: string, lastDay: string) => getPayslipDefaults(b, u, id, lastDay.slice(0, 7), { final: { lastDay, lines: [] } }).lines;
  const signed = (lines: readonly { type: string; amountMinor: number }[]) => lines.reduce((sum, line) => sum + (line.type === "earnings" ? line.amountMinor : -line.amountMinor), 0);
  const account = (itemId: string) => sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(itemId) as string;
  const paid = () => sqlite.prepare("SELECT COALESCE(SUM(net_amount_minor), 0) FROM payslips WHERE document_status = 'posted'").pluck().get() as number;
  return { b, sqlite, items, employee, row, post, raise, unpaid, final, signed, account, paid };
}

test("a difference is paid once, whatever order the months are made in", () => {
  const { b, employee, row, post, raise, paid } = books("Order LLC");
  // A later month is posted before an earlier one.
  const ann = employee();
  post(ann, JAN); raise(ann, JAN, 1_200_000);
  post(ann, MAR); post(ann, FEB);
  assert.equal(paid(), 3_600_000);
  // Made again after a later payslip made up for it: it is said, and nothing is taken back by itself.
  const february = getPayrollMonth(b, u, FEB).rows[0].payslip!.id;
  voidPayslip(b, u, february);
  assert.equal(row(FEB, ann).netMinor, 1_200_000);
  assert.equal(row(FEB, ann).note, null, "March paid the difference of January only");
});

test("a month made again after its difference was paid says so", () => {
  const { b, employee, row, post, raise } = books("Again LLC");
  const ann = employee();
  const [january] = post(ann, JAN);
  raise(ann, JAN, 1_200_000);
  post(ann, FEB);
  voidPayslip(b, u, january);
  assert.equal(row(JAN, ann).netMinor, 1_200_000);
  assert.match(row(JAN, ann).note!, /already paid AED\s2,000\.00 of salary difference/);
  assert.equal(row(MAR, ann).note, null);
});

test("leaving in a month already paid in full, with a raise not made up yet: the same whether the day is on the employee or typed", () => {
  for (const stored of [true, false]) {
    const { b, employee, post, raise, final, signed } = books(`Leaving ${stored}`);
    const ann = employee();
    post(ann, JAN, FEB, MAR); raise(ann, JAN, 1_200_000);
    if (stored) saveEmployee(b, u, { ...getEmployee(b, u, ann)!, documents: [], leavingDate: "2026-03-10" } as never);
    // 12,000 + 12,000 + 10 of 31 days of 12,000, less the 30,000 paid.
    assert.equal(signed(final(ann, "2026-03-10")), 1_200_000 + 1_200_000 + 387_097 - 3_000_000, String(stored));
  }
});

test("unpaid leave counts only while employed", () => {
  const { b, employee, row, unpaid } = books("Clipped LLC");
  const ann = employee(1_000_000);
  unpaid(ann, "2026-03-16", "2026-04-15");
  recordLastWorkingDay(b, u, [ann], "2026-03-20");
  // 20 of 31 days, less 5 days of 333.33.
  assert.deepEqual([row(MAR, ann).unpaidDaysMicros, row(MAR, ann).netMinor], [5 * DAY, 645_161 - 166_667]);
  assert.equal(getPayslipDefaults(b, u, ann, MAR, { final: { lastDay: "2026-03-18", lines: [] } }).lines.find((line) => line.itemKind === "unpaid_leave")!.quantityMicros, 3 * DAY);
});

test("unpaid leave recorded after the payslip was posted comes off the next one, once", () => {
  const { b, sqlite, employee, row, post, unpaid } = books("Late LLC");
  const ann = employee(900_000);
  post(ann, JAN);
  sqlite.prepare("UPDATE payslips SET posted_at = '2026-01-25T08:00:00.000Z'").run();
  unpaid(ann, "2026-01-30", "2026-02-02");
  assert.deepEqual([row(FEB, ann).unpaidDaysMicros, row(FEB, ann).netMinor], [4 * DAY, 900_000 - 4 * 30_000]);
  const [february] = post(ann, FEB);
  assert.deepEqual(getPayslipWithLines(b, u, february)!.lines.filter((line) => line.type === "deduction").map((line) => [line.description, line.correctsPeriod, line.amountMinor]), [["Unpaid Leave / Absence (2 days)", null, 60_000], ["Unpaid leave, January 2026 (2 days)", JAN, 60_000]]);
  assert.equal(row(MAR, ann).unpaidDaysMicros, 0);
  // Fewer days typed for a month stand; those of January still come off, once.
  voidPayslip(b, u, february);
  saveEntries(b, u, { period: FEB, rows: [{ employeeId: ann, unpaidDaysMicros: 0 }] });
  assert.deepEqual([row(FEB, ann).unpaidDaysMicros, row(FEB, ann).netMinor], [2 * DAY, 900_000 - 60_000]);
  post(ann, FEB);
  assert.deepEqual([row(MAR, ann).unpaidDaysMicros, row(MAR, ann).netMinor], [0, 900_000]);
});

test("one gratuity figure on the employee, in the list and under End of service, and none once it is paid", () => {
  const { b, employee, post, unpaid, account } = books("One figure LLC");
  const ann = employee(1_000_000, { joiningDate: "2022-01-01" });
  unpaid(ann, "2026-01-01", "2026-01-31");
  post(ann, JAN);
  const figures = () => [getEmployeeBalances(b, u, getEmployee(b, u, ann)!).gratuityMinor, listEmployeesPaginated(b, u, { status: "all" }).rows[0].gratuityMinor, listEndOfService(b, u)[0].gratuityMinor];
  const [figure] = figures();
  assert.ok(figure! > 0);
  assert.deepEqual(figures(), [figure, figure, figure]);
  savePayslip(b, u, { employeeId: ann, period: MAR, date: "2026-03-31", leavingDate: "2026-03-31", autoPost: true, lines: [{ itemId: GRATUITY, type: "earnings", description: "Gratuity", accountId: account(GRATUITY), amountMinor: 2_900_000 }] } as never);
  assert.deepEqual(figures(), [0, 0, 0]);
});

test("the settlement goes by the last day asked for: salary, unused leave and unpaid days not on a payslip yet", () => {
  const { b, employee, raise, unpaid } = books("Settling LLC");
  const ann = employee(900_000, { joiningDate: "2024-01-01" });
  raise(ann, "2027-01", 945_000);
  saveLeave(b, u, { employeeId: ann, type: "balance", fromDate: "2026-12-01", toDate: "2026-12-01", daysMicros: 20 * DAY });
  unpaid(ann, "2026-11-01", "2026-11-30");
  const now = getSettlement(b, u, ann, "2026-12-01")!, later = getSettlement(b, u, ann, "2027-02-28")!;
  assert.deepEqual([now.basicSalaryMinor, later.basicSalaryMinor], [900_000, 945_000]);
  // 90 days at 30 a year.
  assert.deepEqual([now.leave.unusedDays, later.leave.unusedDays], [20, 27.5]);
  assert.equal(now.leave.unpaidDays, 30);
});

test("a month of gratuity a final payslip has drawn on can't be undone", () => {
  const { b, employee, account } = books("Undo LLC");
  const ann = employee(1_000_000, { joiningDate: "2023-01-01" });
  postGratuityAccrual(b, u, JAN);
  savePayslip(b, u, { employeeId: ann, period: FEB, date: "2026-02-15", leavingDate: "2026-02-15", autoPost: true, lines: [{ itemId: GRATUITY, type: "earnings", description: "Gratuity", accountId: account(GRATUITY), amountMinor: 2_161_370 }] } as never);
  assert.throws(() => reverseGratuityAccrual(b, u, JAN), /payslip of Ann already paid gratuity/);
});

test("the last working day reaches the employee when the final payslip is posted, not with a draft", async () => {
  const { b, employee, account } = books("Drafts LLC");
  const ann = employee();
  const clerk = await createAndAddBusinessUser(b, u, { name: "Clerk", email: "clerk@review.test", password: "password123", role: "standard", capabilities: { payroll: ["view", "create"] } } as never);
  const input = { employeeId: ann, period: FEB, date: "2026-02-10", leavingDate: "2026-02-10", lines: [{ itemId: BASIC, type: "earnings", description: "Basic", accountId: account(BASIC), amountMinor: 100_000 }] };
  const draft = savePayslip(b, clerk.userId, input as never);
  assert.equal(getEmployee(b, u, ann)!.leavingDate, null);
  deleteDraftPayslip(b, u, draft);
  const id = savePayslip(b, clerk.userId, input as never);
  savePayslip(b, u, { ...input, leavingDate: undefined, id, autoPost: true } as never);
  assert.equal(getEmployee(b, u, ann)!.leavingDate, "2026-02-10");
});

test("a raise makes up the raise, not what a month left out or paid too much", () => {
  const { b, items, employee, row, post, raise } = books("Exactly LLC");
  // Housing was left out of January on purpose.
  const left = employee(0, { payItems: items(1_000_000, 200_000) });
  saveEntries(b, u, { period: JAN, rows: [{ employeeId: left, items: { [HOUSING]: { amountMinor: 0 } } }] });
  post(left, JAN); raise(left, JAN, 1_100_000);
  assert.equal(row(FEB, left).additionsMinor, 100_000);
  // March was paid above its later salary: that does not eat the 2,000 of January and February.
  const more = employee();
  post(more, JAN, FEB, MAR); raise(more, JAN, 1_100_000); raise(more, MAR, 850_000);
  assert.equal(row(APR, more).additionsMinor, 200_000);
  // The second raise does not ask for its difference: only the first is made up.
  const second = employee();
  post(second, JAN, FEB); raise(second, JAN, 1_200_000); raise(second, FEB, 1_300_000, false);
  assert.equal(row(MAR, second).additionsMinor, 400_000);
});

test("unpaid days before the last day stay unpaid when the month is corrected", () => {
  const { employee, post, unpaid, final, signed } = books("Both LLC");
  const ann = employee(900_000);
  unpaid(ann, "2026-04-02", "2026-04-04");
  post(ann, APR);
  // Paid 8,100 for April. Due to 10 April: 10 days (3,000) less 3 days (900).
  assert.equal(signed(final(ann, "2026-04-10")), 210_000 - 810_000);
});

test("annual leave of someone entered when they joined goes on being known after their first year", () => {
  const { b, sqlite, employee } = books("Anniversary LLC");
  const ann = employee(1_000_000, { joiningDate: "2025-12-01" });
  sqlite.prepare("UPDATE employees SET created_at = '2025-12-03T08:00:00.000Z'").run();
  const left = (day: string) => leaveBalances(sqlite, [getEmployee(b, u, ann)!], day).get(ann)?.leftMicros;
  assert.deepEqual([left("2026-11-30"), left("2026-12-01")].map((micros) => Math.round(micros! / 10_000) / 100), [30, 30.08]);
  sqlite.prepare("UPDATE employees SET created_at = '2027-01-10T08:00:00.000Z'").run();
  assert.equal(left("2027-02-01"), undefined, "entered here after a year: ask");
});

test("nothing to pay in a month away, also with a part of the salary left out", () => {
  const { b, items, employee, row } = books("Zero LLC");
  const ann = employee(0, { payItems: items(1_000_000, 200_000) });
  saveEntries(b, u, { period: JAN, rows: [{ employeeId: ann, items: { [HOUSING]: { amountMinor: 0 } }, unpaidDaysMicros: 31 * DAY }] });
  assert.equal(row(JAN, ann).netMinor, 0);
});
