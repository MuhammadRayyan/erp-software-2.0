import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-end-of-service-")), BETTER_AUTH_SECRET: "end-of-service-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { addDaysIso } = await import("../../src/core/dates");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { getEmployee, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { calculateUaeEosb } = await import("../../src/modules/payroll/services/eosb-calculator");
const { postGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { getSettlement, listEndOfService } = await import("../../src/modules/payroll/services/end-of-service-service");
const { serviceText } = await import("../../src/modules/payroll/components/end-of-service-text");
const { shiftPeriod } = await import("../../src/modules/payroll/payroll-periods");

const { admin } = await seedDemoData();
const u = admin.id;
const today = getBusinessTodayIso();
const BASIC = "item-basic-salary", GRATUITY = "item-eosb-gratuity";

/** Each test has books of its own. */
function books(name: string) {
  const b = createBusiness({ name, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const employee = (who: string, extra: object = {}, basic = 1_000_000) => saveEmployee(b, u, { name: who, joiningDate: "2020-01-01", payItems: basic ? [{ itemId: BASIC, amountMinor: basic }] : [], ...extra } as never);
  const payslip = (employeeId: string, date: string, itemId: string, amountMinor: number) => savePayslip(b, u, {
    employeeId, period: date.slice(0, 7), date, autoPost: true,
    lines: [{ itemId, type: "earnings", description: itemId, accountId: sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = ?").pluck().get(itemId) as string, amountMinor }],
  } as never);
  const row = (id: string) => listEndOfService(b, u).find((entry) => entry.id === id)!;
  return { b, sqlite, employee, payslip, row };
}
const gratuity = (joiningDate: string, terminationDate: string, basicSalaryMinor = 1_000_000) => calculateUaeEosb({ joiningDate, terminationDate, basicSalaryMinor }).gratuityMinor;

test("working: gratuity to today beside what the accounts hold; a payslip draws it down", () => {
  const { b, employee, payslip, row } = books("Working LLC");
  const ann = employee("Ann", { code: "E-1" });
  const leaving = employee("Leaving soon", { leavingDate: addDaysIso(today, 40) });
  const starter = employee("Starter", { joiningDate: addDaysIso(today, 10) });
  const month = shiftPeriod(today.slice(0, 7), -1);
  postGratuityAccrual(b, u, month);
  const last = addDaysIso(`${today.slice(0, 7)}-01`, -1);
  assert.deepEqual([row(ann).status, row(ann).gratuityMinor, row(ann).setAsideMinor, row(ann).code], ["working", gratuity("2020-01-01", today), gratuity("2020-01-01", last), "E-1"]);
  assert.deepEqual([row(leaving).status, row(leaving).servedUntil], ["working", today], "not gone before the day");
  assert.equal(row(starter), undefined, "not in the list before the first day");
  assert.equal(getSettlement(b, u, starter)!.status, "starting");
  assert.equal(getSettlement(b, u, starter)!.pay, null);
  assert.ok(row(employee("First day today", { joiningDate: today })), "from the first day on");
  assert.equal(getSettlement(b, u, leaving)!.lastDay, addDaysIso(today, 40));
  assert.equal(getSettlement(b, u, ann)!.lastDay, today);
  assert.equal(getSettlement(b, u, "nobody"), null);
  payslip(ann, today, GRATUITY, 100_000);
  assert.deepEqual([row(ann).status, row(ann).setAsideMinor], ["working", gratuity("2020-01-01", last) - 100_000]);
  assert.equal(getSettlement(b, u, ann)!.setAsideMinor, row(ann).setAsideMinor);
});

test("left: first in the list until the gratuity is paid, and again after that payslip is voided", () => {
  const { b, employee, payslip, row } = books("Leavers LLC");
  employee("Abe");
  const zoe = employee("Zoe", { leavingDate: "2026-03-15" });
  const owed = gratuity("2020-01-01", "2026-03-15");
  assert.equal(listEndOfService(b, u)[0].id, zoe);
  assert.deepEqual([row(zoe).status, row(zoe).gratuityMinor, row(zoe).servedUntil], ["left", owed, "2026-03-15"]);

  payslip(zoe, "2026-03-15", BASIC, 483_871);
  assert.equal(row(zoe).status, "left", "her last salary alone settles nothing");
  const id = payslip(zoe, "2026-03-15", GRATUITY, owed - 100_000);
  assert.deepEqual([row(zoe).status, row(zoe).gratuityMinor], ["settled", 0], "for what was agreed");
  assert.deepEqual(getSettlement(b, u, zoe)!.gratuityPaid, { amount: owed - 100_000, settled: true });
  voidPayslip(b, u, id);
  assert.deepEqual([row(zoe).status, row(zoe).gratuityMinor], ["left", owed]);
});

test("a final payslip dated ahead settles at once; gratuity paid while employed does not", () => {
  const { b, employee, payslip, row } = books("Ahead LLC");
  const day = addDaysIso(today, 5);
  const ahead = employee("Ahead", { leavingDate: day });
  payslip(ahead, day, GRATUITY, 3_000_000);
  assert.deepEqual([row(ahead).status, row(ahead).gratuityMinor], ["working", 0], "the last month is not paid yet");
  payslip(ahead, day, BASIC, 100_000);
  assert.deepEqual([row(ahead).status, row(ahead).gratuityMinor], ["settled", 0]);
  const early = employee("Early", { leavingDate: "2026-03-15" });
  payslip(early, "2024-01-31", GRATUITY, 700_000);
  assert.deepEqual([row(early).status, row(early).gratuityMinor], ["left", gratuity("2020-01-01", "2026-03-15") - 700_000]);
  assert.deepEqual(getSettlement(b, u, early)!.gratuityPaid, { amount: 700_000, settled: false });
});

test("nothing owed: settled by the last month's payslip, switched off or not", () => {
  const { employee, payslip, row } = books("Nothing owed LLC");
  const national = employee("National", { gratuityEligible: false });
  assert.deepEqual([row(national).status, row(national).gratuityMinor], ["working", null]);
  const goneNational = employee("Gone national", { gratuityEligible: false, leavingDate: "2026-03-15" });
  const short = employee("Short", { joiningDate: "2025-10-01", leavingDate: "2026-03-15" });
  assert.deepEqual([row(goneNational).status, row(short).status, row(short).gratuityMinor], ["left", "left", 0]);
  payslip(short, "2026-02-28", BASIC, 1_000_000);
  assert.equal(row(short).status, "left", "the month before is not the last one");
  for (const id of [goneNational, short]) payslip(id, "2026-03-31", BASIC, 483_871);
  assert.deepEqual([row(goneNational).status, row(short).status], ["settled", "settled"]);
  // The leaving date decides: switched off, the last month is still to be paid.
  const off = employee("Off", { joiningDate: "2025-10-01", leavingDate: "2026-03-15", isActive: false });
  assert.equal(row(off).status, "left");
  payslip(off, "2026-03-31", BASIC, 483_871);
  assert.equal(row(off).status, "settled");
  // Without a salary nothing is due.
  assert.equal(row(employee("Unpaid", { gratuityEligible: false, leavingDate: "2026-03-15" }, 0)).status, "settled");
});

test("what is missing leaves a dash, never a wrong amount", () => {
  const { b, employee, payslip, row } = books("Missing LLC");
  const undated = employee("Undated", { joiningDate: null });
  assert.deepEqual([row(undated).status, row(undated).gratuityMinor, row(undated).serviceDays], ["working", null, null]);
  assert.equal(getSettlement(b, u, undated)!.joiningDate, null);
  const unpaid = employee("No salary", {}, 0);
  assert.deepEqual([row(unpaid).gratuityMinor, row(unpaid).basicSalaryMinor, row(unpaid).servedUntil], [null, 0, today]);
  // Inactive without a leaving date: gone, but nobody knows since when.
  const vanished = employee("Vanished", { isActive: false });
  assert.deepEqual([row(vanished).status, row(vanished).gratuityMinor, row(vanished).servedUntil], ["left", null, null]);
  payslip(vanished, "2026-01-31", GRATUITY, 100_000);
  assert.equal(row(vanished).status, "settled");
  // Made inactive while the gratuity is still owed: it must not drop out of sight.
  assert.equal(row(employee("Hidden", { isActive: false, leavingDate: "2026-03-15" })).status, "left");
});

test("re-hired: working again, and gratuity counts from the new joining date", () => {
  const { b, employee, payslip, row } = books("Rehired LLC");
  const back = employee("Back", { leavingDate: "2023-12-31" });
  payslip(back, "2023-12-31", GRATUITY, 2_800_000);
  assert.equal(row(back).status, "settled");
  saveEmployee(b, u, { ...getEmployee(b, u, back)!, documents: [], joiningDate: "2024-06-01", leavingDate: null } as never);
  assert.deepEqual([row(back).status, row(back).gratuityMinor], ["working", gratuity("2024-06-01", today)]);
  assert.deepEqual(getSettlement(b, u, back)!.gratuityPaid, { amount: 0, settled: false });
});

test("service reads in years and months, the last day included", () => {
  assert.equal(serviceText("2020-01-01", "2025-12-31"), "6 years");
  assert.equal(serviceText("2020-01-01", "2025-11-30"), "5 years 11 months");
  assert.equal(serviceText("2025-12-01", "2025-12-01"), "1 day");
  assert.equal(serviceText("2024-02-29", "2025-02-28"), "1 year");
});

test("the number of queries does not grow with the number of employees", () => {
  const { b, sqlite, employee, payslip } = books("Many LLC");
  const statement = Object.getPrototypeOf(sqlite.prepare("SELECT 1")) as Record<"get" | "all" | "run", (...args: unknown[]) => unknown>;
  const queries = () => {
    const original = { get: statement.get, all: statement.all, run: statement.run };
    let count = 0;
    for (const method of ["get", "all", "run"] as const) statement[method] = function (...args) { count += 1; return original[method].apply(this, args); };
    try { listEndOfService(b, u); } finally { Object.assign(statement, original); }
    return count;
  };
  payslip(employee("First", { leavingDate: "2026-03-15" }), "2026-03-15", GRATUITY, 100_000);
  queries();
  const one = queries();
  for (let index = 0; index < 25; index += 1) {
    const id = employee(`Employee ${index}`, index % 2 ? { leavingDate: "2026-03-15" } : {});
    if (index % 5 === 0) payslip(id, "2026-03-15", GRATUITY, 100_000);
  }
  assert.ok(one > 0);
  assert.equal(queries(), one);
  assert.equal(listEndOfService(b, u).length, 26);
});

test("the old addresses lead to the new place, with the employee and the month", async () => {
  const { default: calculator } = await import("../../src/app/b/[businessId]/payroll/eosb-calculator/page");
  const { default: accruals } = await import("../../src/app/b/[businessId]/payroll/gratuity/page");
  const target = async (page: Promise<unknown>) => ((await page.catch((error: { digest?: string }) => error)) as { digest: string }).digest.split(";")[2];
  const params = Promise.resolve({ businessId: "b1" });
  assert.equal(await target(calculator({ params, searchParams: Promise.resolve({ employeeId: "e1" }) })), "/b/b1/payroll/end-of-service/e1");
  assert.equal(await target(calculator({ params, searchParams: Promise.resolve({}) })), "/b/b1/payroll/end-of-service");
  assert.equal(await target(accruals({ params, searchParams: Promise.resolve({ month: "2026-11" }) })), "/b/b1/payroll/end-of-service?tab=set-aside&month=2026-11");
});
