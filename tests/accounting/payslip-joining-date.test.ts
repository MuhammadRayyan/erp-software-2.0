import assert from "node:assert/strict";
import test from "node:test";

// A posted payslip keeps the joining date it was made with, and a salary that
// posted payslips were made from stays where it is when the date changes.

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getEmployee, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayslipWithLines, savePayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { getPayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { getDocumentViewData } = await import("../../src/modules/document-templates/document-data-extractor");

const { admin } = await seedDemoData();
const u = admin.id;
const b = createBusiness({ name: "Joining LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const BASIC = "item-basic-salary", SALARIES = "acct-salaries-expense-6100";
const id = saveEmployee(b, u, { name: "Sample Person", joiningDate: "2026-02-01", payItems: [{ itemId: BASIC, amountMinor: 500_000 }] } as never);
const edit = (change: object) => saveEmployee(b, u, { ...getEmployee(b, u, id)!, documents: [], ...change } as never);
const payslip = (period: string, extra: object = {}) => savePayslip(b, u, {
  employeeId: id, period, date: `${period}-28`, notes: "", autoPost: true,
  lines: [{ itemId: BASIC, type: "earnings", description: "Basic", accountId: SALARIES, amountMinor: 500_000 }], ...extra,
} as never);
const printed = (payslipId: string) => /Joining date[^}]*?"value":"([^"]*)"/.exec(JSON.stringify(getDocumentViewData(b, u, "Joining LLC", "AED", "payslip", payslipId).data))?.[1] ?? null;
const firstSalary = () => sqlite.prepare("SELECT MIN(from_period) FROM employee_salaries WHERE employee_id = ?").pluck().get(id);

test("employed again, or the date taken out: the old payslip and the salary behind it stay", () => {
  const feb = payslip("2026-02");
  const was = printed(feb);
  assert.match(was!, /2026/);
  const month = JSON.stringify(getPayrollMonth(b, u, "2026-02"));

  edit({ joiningDate: "2027-03-01" });
  assert.equal(printed(feb), was);
  assert.equal(firstSalary(), "2026-02");
  assert.equal(JSON.stringify(getPayrollMonth(b, u, "2026-02")).includes("500000"), month.includes("500000"));

  edit({ joiningDate: null });
  assert.equal(getEmployee(b, u, id)!.joiningDate, null);
  assert.equal(printed(feb), was);

  // Corrected, the date reaches the payslip when that is edited, also an empty one.
  const record = getPayslipWithLines(b, u, feb)!.payslip as unknown as { payslipNumber: string };
  payslip("2026-02", { id: feb, payslipNumber: record.payslipNumber });
  assert.equal(printed(feb), null);
  edit({ joiningDate: "2026-01-15" });
  payslip("2026-02", { id: feb, payslipNumber: record.payslipNumber, notes: "Corrected" });
  assert.match(printed(feb)!, /15/);
});

test("before any payslip a corrected date still moves the salary", () => {
  const other = saveEmployee(b, u, { name: "Another Person", joiningDate: "2026-02-01", payItems: [{ itemId: BASIC, amountMinor: 100_000 }] } as never);
  saveEmployee(b, u, { ...getEmployee(b, u, other)!, documents: [], joiningDate: "2026-04-01" } as never);
  assert.equal(sqlite.prepare("SELECT MIN(from_period) FROM employee_salaries WHERE employee_id = ?").pluck().get(other), "2026-04");
});
