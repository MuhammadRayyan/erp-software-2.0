import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

/**
 * Months already posted whose leave, dates or salary change afterwards. The
 * rule: whatever is changed, deleted, voided or made again, and in any order,
 * people end up with what the records say.
 */
Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-corrections-")), BETTER_AUTH_SECRET: "payroll-corrections-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb, closeAllBusinessConnections } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");
const { daysInPeriod, periodEnd, shiftPeriod } = await import("../../src/modules/payroll/payroll-periods");
const { getEmployee, getEmployeeBalances, listEmployeesPaginated, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getSettlement, listEndOfService } = await import("../../src/modules/payroll/services/end-of-service-service");
const { postGratuityAccrual, previewGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { deleteLeave, saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { getMonthPay, getPayrollMonth, previewMonthGratuity, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { getPayslipDefaults, getPayslipWithLines, postPayslipToLedger, savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { listEmployeeSalaries, previewSalaryDifference, saveSalary } = await import("../../src/modules/payroll/services/salary-service");
const { createAndAddBusinessUser } = await import("../../src/core/permissions/membership-service");
const { saveAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { paySalaries } = await import("../../src/modules/payroll/services/salary-payment-service");
const { admin } = await seedDemoData();
const u = admin.id;
test.after(closeAllBusinessConnections);

const BASIC = "item-basic-salary", HOUSING = "item-housing-allowance", GRATUITY = "item-eosb-gratuity", UNPAID = "item-unpaid-leave", BONUS = "item-bonus-commission", DAY = 1_000_000;
const [JAN, FEB, MAR, APR] = ["2026-01", "2026-02", "2026-03", "2026-04"];
type Line = { itemId: string | null; type: "earnings" | "deduction"; description: string; amountMinor: number; quantityMicros: number | null };
const signed = (lines: readonly { type: string; amountMinor: number }[]) => lines.reduce((sum, line) => sum + (line.type === "earnings" ? line.amountMinor : -line.amountMinor), 0);

function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const account = (itemId: string) => sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(itemId) as string;
  const employee = (basicMinor = 900_000, extra: object = {}) => saveEmployee(b, u, { name: "Ann", joiningDate: "2023-01-01", payItems: [{ itemId: BASIC, amountMinor: basicMinor }], ...extra } as never);
  const edit = (id: string, change: object) => saveEmployee(b, u, { ...getEmployee(b, u, id)!, documents: [], ...change } as never);
  const rows = (period: string) => getPayrollMonth(b, u, period).rows;
  const row = (period: string, id: string) => rows(period).find((entry) => entry.employeeId === id && !entry.isExtra)!;
  const make = (id: string, period: string, post = true) => savePayrollMonth(b, u, { period, date: periodEnd(period), post, rows: [{ employeeId: id, netMinor: row(period, id).netMinor }] }).payslipIds[0];
  const post = (id: string, ...periods: string[]) => periods.map((period) => make(id, period));
  const unpaid = (employeeId: string, fromDate: string, toDate: string, id?: string, type = "unpaid") => saveLeave(b, u, { id, employeeId, type: type as "unpaid", fromDate, toDate, daysMicros: ((Date.parse(toDate) - Date.parse(fromDate)) / 86_400_000 + 1) * DAY });
  const raise = (employeeId: string, fromPeriod: string, items: number | [string, number][], payDifference = true) => saveSalary(b, u, {
    id: listEmployeeSalaries(b, u, employeeId).find((salary) => salary.fromPeriod === fromPeriod)?.id, employeeId, fromPeriod, payDifference,
    items: (typeof items === "number" ? [[BASIC, items] as [string, number]] : items).map(([itemId, amountMinor]) => ({ itemId, amountMinor })),
  });
  const line = (itemId: string, amountMinor: number, type: "earnings" | "deduction" = "earnings", days = 0) => ({ itemId, type, description: itemId, accountId: account(itemId), amountMinor, quantityMicros: days ? days * DAY : null });
  const byHand = (employeeId: string, period: string, lines: ReturnType<typeof line>[], extra: object = {}) => savePayslip(b, u, { employeeId, period, date: periodEnd(period), lines, autoPost: true, ...extra } as never);
  /** What "Make final payslip" on the settlement opens. */
  const finalForm = (employeeId: string, lastDay: string) => {
    const settlement = getSettlement(b, u, employeeId, lastDay)!;
    const { form, isBlocked } = newPayslipFormData(b, u, { employeeId, period: lastDay.slice(0, 7), date: lastDay, final: true, unpaidDays: settlement.leave.unpaidDays ?? 0, unusedDays: 0 });
    return { settlement, isBlocked, lines: (form.initialDefaults?.lines ?? []) as Line[] };
  };
  const final = (employeeId: string, lastDay: string, autoPost = true) => savePayslip(b, u, { employeeId, period: lastDay.slice(0, 7), date: lastDay, leavingDate: lastDay, lines: finalForm(employeeId, lastDay).lines, autoPost } as never);
  const paid = () => sqlite.prepare("SELECT COALESCE(SUM(net_amount_minor), 0) FROM payslips WHERE document_status = 'posted'").pluck().get() as number;
  const linesOf = (id: string) => getPayslipWithLines(b, u, id)!.lines.map((entry) => [entry.description, entry.type === "earnings" ? entry.amountMinor : -entry.amountMinor]);
  const clean = () => assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
  return { b, sqlite, employee, edit, rows, row, make, post, unpaid, raise, line, byHand, finalForm, final, paid, linesOf, clean };
}
const isGratuity = (line: Line) => line.itemId === GRATUITY;

test("a month voided and made again: days a later payslip already took come back, once", () => {
  const { b, employee, post, unpaid, paid, linesOf, clean } = books("Again LLC");
  const ann = employee();
  const [january] = post(ann, JAN);
  unpaid(ann, "2026-01-10", "2026-01-12");
  const [february] = post(ann, FEB);
  assert.deepEqual(linesOf(february), [["Basic Salary", 900_000], ["Unpaid leave, January 2026 (3 days)", -90_000]]);
  voidPayslip(b, u, january);
  assert.deepEqual(linesOf(post(ann, JAN)[0]), [["Basic Salary", 900_000], ["Unpaid leave already taken off on a later payslip (3 days)", 90_000], ["Unpaid Leave / Absence (3 days)", -90_000]]);
  post(ann, MAR, APR);
  assert.equal(paid(), 4 * 900_000 - 90_000);
  clean();
});

test("leave taken off and then deleted, shortened or made paid leave is given back with the next payslip", () => {
  const { b, employee, post, unpaid, row, paid, linesOf } = books("Given back LLC");
  const [gone, shorter, annual] = [employee(), employee(), employee()];
  const leave = [unpaid(gone, "2026-01-05", "2026-01-07"), unpaid(shorter, "2026-01-05", "2026-01-08"), unpaid(annual, "2026-01-05", "2026-01-09")];
  for (const id of [gone, shorter, annual]) post(id, JAN);
  deleteLeave(b, u, leave[0]);
  unpaid(shorter, "2026-01-05", "2026-01-06", leave[1]);
  unpaid(annual, "2026-01-05", "2026-01-09", leave[2], "annual");
  assert.deepEqual([gone, shorter, annual].map((id) => row(FEB, id).netMinor - 900_000), [90_000, 60_000, 150_000]);
  assert.deepEqual(linesOf(post(gone, FEB)[0])[1], ["Unpaid leave given back, January 2026 (3 days)", 90_000]);
  assert.deepEqual([row(MAR, gone).netMinor, row(MAR, gone).unpaidDaysMicros, row(FEB, shorter).unpaidDaysMicros], [900_000, 0, -2 * DAY]);
  assert.ok(paid() > 0);
});

test("leave recorded while the payslip is a draft, and days a payslip left out on purpose", () => {
  const { b, employee, make, post, unpaid, row } = books("Draft LLC");
  const ann = employee();
  const draft = make(ann, JAN, false);
  unpaid(ann, "2026-01-05", "2026-01-07");
  assert.match(row(JAN, ann).note!, /made before these changes/);
  postPayslipToLedger(b, u, draft);
  assert.deepEqual([row(FEB, ann).netMinor, row(FEB, ann).unpaidDaysMicros], [810_000, 3 * DAY]);
  // Five days recorded, none taken on purpose: another day later changes the pay by one day, not six.
  const ben = employee();
  unpaid(ben, "2026-02-02", "2026-02-06");
  saveEntries(b, u, { period: FEB, rows: [{ employeeId: ben, unpaidDaysMicros: 0 }] });
  post(ben, FEB);
  assert.equal(row(MAR, ben).netMinor, 900_000);
  unpaid(ben, "2026-02-09", "2026-02-09");
  assert.equal(row(MAR, ben).netMinor, 870_000);
});

test("each day is worth what its own month paid", () => {
  const { b, employee, post, unpaid, raise, row, linesOf } = books("Rates LLC");
  const ann = employee();
  post(ann, JAN);
  unpaid(ann, "2026-01-05", "2026-01-07");
  raise(ann, FEB, 1_200_000, false);
  assert.equal(row(FEB, ann).netMinor, 1_200_000 - 90_000);
  // The difference of a later raise is not cut by days of another month.
  const ben = employee();
  post(ben, JAN);
  unpaid(ben, "2026-01-05", "2026-01-07");
  post(ben, FEB);
  raise(ben, FEB, 1_200_000);
  assert.equal(getMonthPay(b, u, ben, MAR).boxes.find((box) => box.id === "item-salary-difference")!.amountMinor, 300_000);
  // A whole month away takes back that month's pay, however many days it had.
  for (const [month, from, to] of [[JAN, "2026-01-01", "2026-01-31"], [FEB, "2026-02-01", "2026-02-28"]]) {
    const away = employee();
    post(away, month);
    unpaid(away, from, to);
    // A fifth of the pay each month: five months of 180,000 are the whole of it.
    const periods = [1, 2, 3, 4, 5, 6].map((months) => shiftPeriod(month, months));
    assert.deepEqual(periods.map((period) => { const { netMinor } = row(period, away); post(away, period); return netMinor; }), [720_000, 720_000, 720_000, 720_000, 720_000, 900_000], month);
  }
  // More than a payslip can carry waits for the one after it.
  const cut = employee();
  post(cut, JAN);
  unpaid(cut, "2026-01-01", "2026-01-31");
  unpaid(cut, "2026-02-01", "2026-02-10");
  const [february] = post(cut, FEB);
  assert.deepEqual(linesOf(february).slice(1), [["Unpaid Leave / Absence (10 days)", -300_000], ["Part of: Unpaid leave, January 2026 (31 days)", -120_000]]);
  assert.deepEqual([row(MAR, cut).netMinor, linesOf(post(cut, MAR)[0])[1]], [720_000, ["Part of: Unpaid leave, January 2026 (26.87 days)", -180_000]]);
});

test("a last working day that moves: more days are paid, fewer are taken back, whatever was posted before", () => {
  const { employee, edit, post, finalForm, final, row, paid, clean } = books("Moved LLC");
  const salary = (lines: Line[]) => signed(lines.filter((line) => !isGratuity(line)));
  // On the employee when March was posted, and later after all.
  const later = employee(900_000, { leavingDate: "2026-03-20" });
  post(later, MAR);
  assert.equal(salary(finalForm(later, "2026-03-31").lines), 900_000 - 580_645);
  assert.equal(salary(finalForm(later, "2026-03-20").lines), 0);
  // Two final payslips.
  const twice = employee(1_000_000);
  post(twice, MAR);
  final(twice, "2026-03-15");
  const { lines } = finalForm(twice, "2026-03-25");
  assert.equal(salary(lines), 806_452 - 483_871);
  assert.ok(lines.filter(isGratuity).every((line) => line.amountMinor < 30_000), "only the ten days more of gratuity");
  final(twice, "2026-03-25");
  assert.deepEqual(finalForm(twice, "2026-03-25").lines, []);
  // Not leaving after all: the month after pays the rest.
  const stays = employee(900_000, { leavingDate: "2026-03-20" });
  post(stays, MAR);
  edit(stays, { leavingDate: null });
  assert.equal(row(APR, stays).netMinor, 900_000 + 900_000 - 580_645);
  assert.ok(paid() > 0);
  clean();
});

test("the salary of the leaving month made again after a final payslip took back a part of it", () => {
  const { b, employee, post, final, paid, linesOf } = books("Remade LLC");
  const ann = employee(1_000_000, { joiningDate: "2025-06-01" });
  const [march] = post(ann, MAR);
  savePayslip(b, u, { employeeId: ann, period: MAR, date: "2026-03-15", leavingDate: "2026-03-15", autoPost: true, lines: [...getPayslipDefaults(b, u, ann, MAR, { final: { lastDay: "2026-03-15", lines: [] } }).lines, { itemId: BONUS, type: "earnings", description: "Agreed", accountId: getPayslipWithLines(b, u, march)!.lines[0].accountId, amountMinor: 600_000 }] } as never);
  assert.equal(paid(), 483_871 + 600_000);
  voidPayslip(b, u, march);
  assert.deepEqual(linesOf(post(ann, MAR)[0]), [["Basic Salary (15 of 31 days)", 483_871], ["Already taken back on a later payslip", 516_129]]);
  assert.equal(paid(), 483_871 + 600_000);
  assert.ok(final);
});

test("a salary draft can't be posted beyond the last day a final payslip names", () => {
  const { b, employee, make, final, row, rows } = books("Two drafts LLC");
  const ann = employee(1_000_000);
  const salary = make(ann, MAR, false);
  final(ann, "2026-03-15", false);
  assert.match(row(MAR, ann).note!, /Basic Salary \(15 of 31 days\)/);
  const both = rows(MAR).map((entry) => ({ employeeId: ann, netMinor: entry.netMinor, ...(entry.isExtra ? { payslipId: entry.id } : {}) }));
  assert.equal(both.length, 2);
  assert.throws(() => savePayrollMonth(b, u, { period: MAR, date: "2026-03-31", rows: both }), /pays more than the days up to 15 Mar 2026/);
  assert.throws(() => postPayslipToLedger(b, u, salary), /Delete this draft/);
});

test("a month corrected by hand is not corrected again", () => {
  const { b, employee, post, unpaid, raise, line, byHand, finalForm, row } = books("By hand LLC");
  // Edited down to the days worked, as the settlement page asks for.
  const ann = employee(1_000_000, { joiningDate: "2025-06-01" });
  const [march] = post(ann, MAR);
  assert.ok(finalForm(ann, "2026-03-15").isBlocked);
  byHand(ann, MAR, [line(BASIC, 483_871)], { id: march, date: "2026-03-31" });
  assert.deepEqual(finalForm(ann, "2026-03-15").lines, []);
  // The late days entered on the payslip itself.
  const ben = employee();
  const [january] = post(ben, JAN);
  unpaid(ben, "2026-01-05", "2026-01-07");
  byHand(ben, JAN, [line(BASIC, 900_000), line(UNPAID, 90_000, "deduction", 3)], { id: january });
  assert.equal(row(FEB, ben).netMinor, 900_000);
  // The raise paid by hand before it was entered.
  const cid = employee(1_000_000);
  byHand(cid, JAN, [line(BASIC, 1_100_000)], { id: post(cid, JAN)[0] });
  assert.equal(previewSalaryDifference(b, u, { employeeId: cid, fromPeriod: JAN, items: [{ itemId: BASIC, amountMinor: 1_100_000 }], id: undefined } as never).difference, null);
  raise(cid, JAN, 1_100_000);
  assert.equal(row(FEB, cid).netMinor, 1_100_000);
  // An extra allowance paid once is no raise.
  const dan = employee(1_000_000);
  byHand(dan, JAN, [line(BASIC, 1_000_000), line("item-other-allowance", 50_000)]);
  raise(dan, JAN, 1_100_000);
  assert.equal(row(FEB, dan).netMinor, 1_200_000);
});

test("days typed on a payslip are not paid back because of leave in another month", () => {
  for (const other of [false, true]) {
    const { employee, post, unpaid, raise, line, byHand, finalForm } = books(`Typed ${other}`);
    const ann = employee(800_000);
    raise(ann, FEB, 900_000);
    if (other) unpaid(ann, "2026-02-10", "2026-02-10");
    post(ann, FEB);
    byHand(ann, MAR, [line(BASIC, 900_000), line(UNPAID, 90_000, "deduction", 3)]);
    assert.deepEqual(finalForm(ann, "2026-03-31").lines.filter((entry) => !isGratuity(entry)), [], String(other));
  }
});

test("a raise and an allowance left out on purpose; a new employment starts afresh", () => {
  const { employee, edit, post, raise, finalForm, final, line, byHand, row } = books("Afresh LLC");
  const ann = employee(1_000_000, { payItems: [{ itemId: BASIC, amountMinor: 1_000_000 }, { itemId: HOUSING, amountMinor: 200_000 }] });
  byHand(ann, MAR, [line(BASIC, 1_000_000)]);
  raise(ann, MAR, [[BASIC, 1_100_000], [HOUSING, 200_000]]);
  assert.equal(signed(finalForm(ann, "2026-03-31").lines.filter((entry) => !isGratuity(entry))), 100_000);
  const back = employee(1_000_000);
  post(back, JAN, FEB);
  raise(back, JAN, 1_100_000);
  post(back, MAR);
  final(back, "2026-06-30");
  edit(back, { joiningDate: "2026-09-01", leavingDate: null });
  post(back, "2026-09", "2026-10");
  raise(back, "2026-09", 1_200_000);
  assert.equal(row("2026-11", back).netMinor, 1_400_000);
});

test("no line of one unit where the parts of a month round differently", () => {
  const { employee, post, finalForm } = books("Rounding LLC");
  const items = [[BASIC, 500_050], [HOUSING, 166_733], ["item-transport-allowance", 33_377]].map(([itemId, amountMinor]) => ({ itemId, amountMinor }));
  for (let day = 1; day <= 31; day += 1) {
    const lastDay = `2026-03-${String(day).padStart(2, "0")}`;
    const ann = employee(0, { payItems: items, leavingDate: lastDay });
    post(ann, MAR);
    assert.deepEqual(finalForm(ann, lastDay).lines.filter((entry) => !isGratuity(entry)), [], lastDay);
  }
});

test("gratuity: paid on account before the last day settles nothing, and days after it are service of nobody", () => {
  const { b, employee, unpaid, line, byHand, finalForm, post } = books("On account LLC");
  const [known, unknown] = [employee(1_000_000, { leavingDate: "2026-03-31" }), employee(1_000_000)];
  for (const id of [known, unknown]) byHand(id, MAR, [line(GRATUITY, 500_000)], { date: "2026-03-05" });
  const [one, other] = [known, unknown].map((id) => finalForm(id, "2026-03-31").lines.filter(isGratuity).map((entry) => entry.amountMinor));
  assert.ok(one[0] > 1_500_000);
  assert.deepEqual(one, other);
  assert.equal(listEndOfService(b, u).find((entry) => entry.id === known)!.status, "left");
  // Unpaid leave from 16 to 25 March, and the last day is the 20th.
  const away = employee(1_000_000);
  unpaid(away, "2026-03-16", "2026-03-25");
  assert.equal(getSettlement(b, u, away, "2026-03-20")!.leave.unpaidDays, 5);
  post(away, MAR);
  assert.equal(getSettlement(b, u, away, "2026-03-20")!.leave.unpaidDays, 5);
  assert.equal(getSettlement(b, u, away, "2026-04-20")!.leave.unpaidDays, 10);
});

test("gratuity of someone who left goes by their last salary on every screen", () => {
  const { b, employee, raise } = books("Last salary LLC");
  const ann = employee(1_000_000, { leavingDate: "2026-10-31" });
  raise(ann, "2026-12", 1_200_000, false);
  const figures = [getEmployeeBalances(b, u, getEmployee(b, u, ann)!).gratuityMinor, listEmployeesPaginated(b, u, { status: "all" }).rows[0].gratuityMinor, listEndOfService(b, u)[0].gratuityMinor, previewGratuityAccrual(b, u, "2026-12").lines[0].liabilityMinor];
  assert.deepEqual(new Set(figures).size, 1, figures.join());
  assert.equal(getSettlement(b, u, ann)!.basicSalaryMinor, 1_000_000);
});

test("the gratuity shown before posting is what is booked, also beside a bonus payslip", () => {
  const { b, employee, make, unpaid, line, byHand } = books("Shown LLC");
  const ann = employee(1_000_000);
  unpaid(ann, "2026-03-01", "2026-03-20");
  byHand(ann, MAR, [line(BONUS, 10_000)], { autoPost: false });
  const { amountMinor } = previewMonthGratuity(b, u, MAR);
  make(ann, MAR);
  assert.equal(postGratuityAccrual(b, u, MAR).totalAmountMinor, amountMinor);
});

test("whoever may only approve posts the drafts of a month, and makes nothing", async () => {
  const { b, employee, make, row } = books("Approver LLC");
  const [drafted, open] = [employee(), employee()];
  make(drafted, JAN, false);
  const approver = (await createAndAddBusinessUser(b, u, { name: "Approver", email: "approver@corrections.test", password: "password123", role: "standard", capabilities: { payroll: ["view", "approve", "post"] } } as never)).userId;
  const post = (employeeId: string) => savePayrollMonth(b, approver, { period: JAN, date: "2026-01-31", rows: [{ employeeId, netMinor: row(JAN, employeeId).netMinor }] });
  assert.equal(post(drafted).posted, 1);
  assert.throws(() => post(open), /PERMISSION_DENIED/);
  assert.equal(row(JAN, open).status, "not_made");
});

test("the ledger names no employee: more people read it than may see salaries", () => {
  const { b, sqlite, employee, post, final } = books("Names LLC");
  const bankAccountId = saveBankAccount(b, u, { name: "Bank", currencyCode: "AED", isActive: true } as never) as string;
  const zebedee = employee(900_000, { name: "Zebedee" });
  saveAdvance(b, u, { employeeId: zebedee, date: "2026-01-05", amountMinor: 50_000, deductFrom: JAN, bankAccountId } as never, "post");
  const [payslipId] = post(zebedee, JAN);
  paySalaries(b, u, { date: "2026-02-01", groups: [{ bankAccountId, lines: [{ payslipId, amountMinor: 850_000 }] }] } as never);
  postGratuityAccrual(b, u, JAN);
  final(zebedee, "2026-02-15");
  const texts = sqlite.prepare("SELECT description FROM journal_lines UNION ALL SELECT description FROM journal_entries").pluck().all() as string[];
  assert.ok(texts.length > 15 && texts.some((text) => text.includes("PS-0001")));
  assert.deepEqual(texts.filter((text) => /Zebedee|EMP-/.test(text)), []);
});

test("money paid too much comes off by a fifth of the pay a month, an advance beside it up to half in all", () => {
  const { b, employee, post, unpaid, row, linesOf, make, finalForm, clean } = books("A fifth LLC");
  const bankAccountId = saveBankAccount(b, u, { name: "Bank", currencyCode: "AED", isActive: true } as never) as string;
  // 4,500.00 a month; 20 days of January entered once it is posted: 3,000.00.
  const ann = employee(450_000, { payMethod: "bank" });
  post(ann, JAN);
  unpaid(ann, "2026-01-01", "2026-01-20");
  saveAdvance(b, u, { employeeId: ann, date: "2026-02-01", amountMinor: 200_000, deductFrom: FEB, bankAccountId } as never, "post");
  // 900.00 of the days, and 1,350.00 of the 2,000.00 given: half of the pay.
  const february = make(ann, FEB, false);
  assert.deepEqual(linesOf(february), [["Basic Salary", 450_000], ["Part of: Unpaid leave, January 2026 (20 days)", -90_000], ["Advance ADV-0001", -135_000]]);
  assert.equal(row(FEB, ann).note, null, "the draft has all it can take by itself");
  postPayslipToLedger(b, u, february);
  assert.deepEqual([MAR, APR].map((period) => linesOf(post(ann, period)[0]).slice(1)), [
    [["Part of: Unpaid leave, January 2026 (14 days)", -90_000], ["Advance ADV-0001", -65_000]], [["Part of: Unpaid leave, January 2026 (8 days)", -90_000]],
  ]);
  assert.deepEqual([row("2026-05", ann).netMinor, row("2026-06", ann).netMinor], [420_000, 420_000], "300.00 are left, whichever month is made");
  // More can be typed on the payslip, and the final one takes all.
  assert.equal(signed(finalForm(ann, "2026-05-31").lines.filter((entry) => !isGratuity(entry))), 420_000);
  const { lines } = getPayslipDefaults(b, u, ann, "2026-05");
  savePayslip(b, u, { employeeId: ann, period: "2026-05", date: "2026-05-31", lines, autoPost: true } as never);
  assert.equal(row("2026-06", ann).netMinor, 450_000);
  const ben = employee(450_000, { payMethod: "bank" });
  post(ben, JAN);
  unpaid(ben, "2026-01-01", "2026-01-20");
  assert.equal(signed(finalForm(ben, "2026-02-28").lines.filter((entry) => !isGratuity(entry))), 150_000);
  const all = getPayslipDefaults(b, u, ben, FEB).lines.map((entry) => (entry.correctsPeriod ? { ...entry, amountMinor: 300_000, quantityMicros: 20 * DAY } : entry));
  const typed = savePayslip(b, u, { employeeId: ben, period: FEB, date: "2026-02-28", lines: all } as never);
  assert.equal(row(FEB, ben).note, "The deductions are more than half of the pay, the most the Labour Law allows.");
  postPayslipToLedger(b, u, typed);
  assert.equal(row(MAR, ben).netMinor, 450_000);
  clean();
});

test("nothing is left to take from in a month away; the rest is not forgotten after a year", () => {
  const { employee, post, unpaid, row } = books("Long LLC");
  const ann = employee(300_000, { payMethod: "bank" });
  post(ann, "2025-01", "2025-02", "2025-03");
  // Three months away, entered late: 9,000.00, at 600.00 a month.
  unpaid(ann, "2025-01-01", "2025-03-31");
  unpaid(ann, "2025-06-01", "2025-06-30");
  const net = Array.from({ length: 18 }, (_, index) => shiftPeriod("2025-04", index)).map((period) => { const { netMinor, status } = row(period, ann); if (status !== "no_salary") post(ann, period); return netMinor; });
  assert.deepEqual(net, [240_000, 240_000, 0, ...Array.from({ length: 13 }, () => 240_000), 300_000, 300_000]);
});

test("a salary lowered for months already posted is taken back only when it is asked for", () => {
  const { b, employee, post, raise, row, paid, clean, linesOf } = books("Lowered LLC");
  const lower = (employeeId: string, amountMinor: number, takeBack: boolean, fromPeriod = JAN) => saveSalary(b, u, {
    id: listEmployeeSalaries(b, u, employeeId).find((salary) => salary.fromPeriod === fromPeriod)?.id, employeeId, fromPeriod, payDifference: true, takeBack, items: [{ itemId: BASIC, amountMinor }],
  });
  const preview = (employeeId: string, amountMinor: number) => previewSalaryDifference(b, u, { id: listEmployeeSalaries(b, u, employeeId).find((salary) => salary.fromPeriod === JAN)!.id, employeeId, fromPeriod: JAN, items: [{ itemId: BASIC, amountMinor }] } as never).paidAbove;
  // 6,200 since 2023, posted for January and February; 7,000 from January with its difference; then 6,500 after all.
  const ann = employee(620_000, { payMethod: "bank" });
  post(ann, JAN, FEB);
  raise(ann, JAN, 700_000);
  assert.equal(row(MAR, ann).netMinor, 700_000 + 160_000);
  post(ann, MAR);
  assert.deepEqual(preview(ann, 650_000), { amountMinor: 150_000, label: "January 2026 to March 2026" });
  lower(ann, 650_000, false);
  assert.equal(row(APR, ann).netMinor, 650_000, "by itself nothing is taken back");
  lower(ann, 650_000, true);
  // 1,500.00 in all, 1,300.00 is a fifth of 6,500.00.
  assert.deepEqual(linesOf(post(ann, APR)[0]), [["Basic Salary", 650_000], ["Part of: Salary paid too much, March 2026", -130_000]]);
  assert.equal(row("2026-05", ann).netMinor, 630_000);
  post(ann, "2026-05", "2026-06");
  assert.equal(paid(), 6 * 650_000);
  // The tick taken out again, or 7,000 after all: it is paid back.
  lower(ann, 650_000, false);
  assert.equal(row("2026-07", ann).netMinor, 800_000);
  lower(ann, 650_000, true);
  assert.equal(row("2026-07", ann).netMinor, 650_000);
  clean();
});

test("what is taken back of a lowered salary goes by the days and the leave, and by what the payslip really paid", () => {
  const { b, employee, post, unpaid, row, line, byHand, finalForm } = books("Lowered parts LLC");
  const lower = (employeeId: string, amountMinor: number) => saveSalary(b, u, { employeeId, fromPeriod: JAN, takeBack: true, items: [{ itemId: BASIC, amountMinor }] });
  // Three unpaid days in January: 27 of 30 parts of 300.00.
  const ann = employee(900_000);
  unpaid(ann, "2026-01-05", "2026-01-07");
  post(ann, JAN);
  lower(ann, 870_000);
  assert.equal(row(FEB, ann).netMinor, 870_000 - 27_000);
  // Leave entered late as well: due are 24 of 30 parts of 8,700.00, paid were 27 of 9,000.00.
  unpaid(ann, "2026-01-12", "2026-01-14");
  assert.equal(row(FEB, ann).netMinor, 870_000 - (810_000 - 696_000));
  // Corrected on the payslip already.
  const ben = employee(900_000);
  byHand(ben, JAN, [line(BASIC, 870_000)], { id: post(ben, JAN)[0] });
  lower(ben, 870_000);
  assert.equal(row(FEB, ben).netMinor, 870_000);
  // An allowance that is gone from the salary counts as paid, one paid once beside it doesn't.
  const dan = employee(900_000, { payItems: [{ itemId: BASIC, amountMinor: 700_000 }, { itemId: HOUSING, amountMinor: 200_000 }] });
  post(dan, JAN);
  byHand(dan, JAN, [line(BONUS, 50_000)]);
  lower(dan, 800_000);
  assert.equal(row(FEB, dan).netMinor, 700_000);
  // A final payslip takes it all.
  const cid = employee(900_000);
  post(cid, JAN);
  lower(cid, 500_000);
  assert.equal(row(FEB, cid).netMinor, 400_000);
  assert.equal(signed(finalForm(cid, "2026-02-28").lines.filter((entry) => !isGratuity(entry))), 100_000);
});

/** Repeatable numbers from a seed. */
const randomOf = (seed: number) => () => { seed = (seed + 0x6d2b79f5) | 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04", "2026-05"];

test("whatever changes and in any order, the total paid is what the records say", () => {
  const rounds = Number(process.env.PAYROLL_ROUNDS ?? 24);
  const first = Number(process.env.PAYROLL_FIRST ?? 1);
  for (let seed = first; seed < first + rounds; seed += 1) {
    const random = randomOf(seed), pick = <T,>(list: readonly T[]) => list[Math.floor(random() * list.length)], int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
    // Even seeds raise the salary, odd ones void payslips: a difference already paid is never taken back by itself, so both together have no single right sum.
    const raises = seed % 2 === 0;
    const { b, employee, edit, unpaid, raise, row, make, paid, clean } = books(`Random ${seed}`);
    const salaries: [string, number][] = [["2020-01", int(300_000, 1_500_000)]];
    const ann = employee(salaries[0][1], { joiningDate: "2020-01-01" });
    const leave = new Map<string, [string, number]>();
    const slips = new Map<string, string>();
    let joined = "2020-01-01";
    const postOpen = () => { for (const period of MONTHS) if (!slips.has(period) && row(period, ann)) slips.set(period, make(ann, period)); };
    const steps: Record<string, () => void> = {
      post() { const period = pick(MONTHS); if (!slips.has(period) && row(period, ann)) slips.set(period, make(ann, period)); },
      leave() { const start = `${pick(MONTHS)}-${String(int(1, 28)).padStart(2, "0")}`, days = int(1, 35); try { leave.set(unpaid(ann, start, new Date(Date.parse(start) + (days - 1) * 86_400_000).toISOString().slice(0, 10)), [start, days]); } catch (error) { assert.match(String(error), /already leave|joined on|last working day of/); } },
      forget() { const id = pick([...leave.keys()]); if (id) { deleteLeave(b, u, id); leave.delete(id); } },
      dates() { joined = random() < 0.4 ? `2026-01-${String(int(1, 25)).padStart(2, "0")}` : "2020-01-01"; const left = `${pick(MONTHS)}-${String(int(1, 28)).padStart(2, "0")}`; edit(ann, { joiningDate: joined, leavingDate: random() < 0.5 && left >= joined ? left : null }); },
      ...(raises
        ? { raise() { const from = pick(MONTHS); if (salaries.some(([period]) => period === from)) return; const before = salaries.filter(([period]) => period < from).at(-1)![1], after = salaries.find(([period]) => period > from)?.[1] ?? 3_000_000; const amount = int(before, after); raise(ann, from, amount); salaries.push([from, amount]); salaries.sort(([x], [y]) => x.localeCompare(y)); } }
        : { voided() { const [period, id] = pick([...slips]) ?? []; if (period) { voidPayslip(b, u, id!); slips.delete(period); } } }),
    };
    for (let round = 0; round < 4; round += 1) {
      for (let step = 0; step < int(3, 9); step += 1) steps[pick(Object.keys(steps))]();
      // Employed again to the end, every month posted, and June worked out as the last payslip.
      edit(ann, { joiningDate: joined, leavingDate: null });
      postOpen();
      const june = getPayslipDefaults(b, u, ann, "2026-06", { final: { lastDay: "2026-06-30", lines: [] } }).lines;
      // Worked out here on its own: days counted one by one.
      const due = [...MONTHS, "2026-06"].reduce((sum, period) => {
        const all = daysInPeriod(period), dates = Array.from({ length: all }, (_, index) => `${period}-${String(index + 1).padStart(2, "0")}`).filter((date) => date >= joined);
        const away = dates.filter((date) => [...leave.values()].some(([start, days]) => date >= start && Date.parse(date) < Date.parse(start) + days * 86_400_000)).length;
        const monthly = salaries.filter(([from]) => from <= period).at(-1)![1];
        const pay = (monthly * dates.length) / all;
        return sum + (away >= dates.length ? 0 : Math.max(0, pay - (monthly * away) / 30));
      }, 0);
      const got = paid() + signed(june);
      assert.ok(Math.abs(got - due) <= 12, `seed ${seed}, round ${round}: paid ${got}, due ${Math.round(due)}; joined ${joined}; ${JSON.stringify([...leave.values()])}; ${JSON.stringify(salaries)}; June ${JSON.stringify(june.map((line) => [line.description, line.amountMinor]))}`);
    }
    clean();
  }
});
