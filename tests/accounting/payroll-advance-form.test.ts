import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

Object.assign(process.env, {
  ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-advance-form-")),
  BETTER_AUTH_SECRET: "payroll-advance-form-secret",
  NODE_ENV: "test",
});

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { getBusinessTodayIso } = await import("../../src/core/format");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { savePayslip, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { getAdvance, openAdvances, recordAdvanceRepayment, saveAdvance, voidAdvance } = await import("../../src/modules/payroll/services/advance-service");
const { advanceFormData } = await import("../../src/modules/payroll/components/advance-form-data");
const { periodEnd, shiftPeriod } = await import("../../src/modules/payroll/payroll-periods");

const { admin } = await seedDemoData();
const userId = admin.id;
const { id: businessId } = createBusiness({ name: "Advance form", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, userId);
const { sqlite } = getBusinessDb(businessId, userId);
const form = (options: { advanceId?: string; employeeId?: string } = {}) => advanceFormData(businessId, userId, options)!.form;
const bankIds = () => form().bankAccounts.map((account) => account.value);
const today = getBusinessTodayIso();
const month = today.slice(0, 7);
const employee = (name: string) => saveEmployee(businessId, userId, { name, joiningDate: "2024-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 300_000 }] });
const payslip = (employeeId: string, period: string, autoPost: boolean, advanceId?: string) => savePayslip(businessId, userId, {
  employeeId, period, date: periodEnd(period), autoPost,
  lines: [
    { itemId: "item-basic-salary", type: "earnings", description: "Basic", accountId: "acct-salaries-expense-6100", amountMinor: 300_000 },
    ...(advanceId ? [{ itemId: "item-advance-deduction", type: "deduction" as const, description: "Advance", accountId: "acct-employee-advances-1220", amountMinor: 10_000, advanceId }] : []),
  ],
});

test("paid from: the only account, then none until one was used, then the one used last", () => {
  // It takes the place of the ready-made Bank; without the ready-made Cash it is the only one.
  saveBankAccount(businessId, userId, { name: "First", currencyCode: "AED", isActive: true } as never);
  sqlite.prepare("UPDATE bank_accounts SET is_active = 0 WHERE name = 'Cash'").run();
  const [first] = bankIds();
  assert.equal(form().initial.bankAccountId, first);

  saveBankAccount(businessId, userId, { name: "Second", currencyCode: "AED", isActive: true } as never);
  const second = bankIds().find((id) => id !== first)!;
  assert.equal(form().initial.bankAccountId, "");

  const worker = employee("Bank Picker");
  const give = (bankAccountId: string | null, intent: "draft" | "post", date = today) => saveAdvance(businessId, userId, { employeeId: worker, date, amountMinor: 1_000, deductFrom: month, bankAccountId }, intent);
  give(first, "draft");
  assert.equal(form().initial.bankAccountId, "", "a draft paid nothing yet");
  const used = give(second, "post");
  assert.equal(form().initial.bankAccountId, second);
  give(null, "post");
  assert.equal(form().initial.bankAccountId, second, "one given earlier came from no account");
  sqlite.prepare("UPDATE bank_accounts SET is_active = 0 WHERE id = ?").run(second);
  assert.equal(form().initial.bankAccountId, first, "an inactive account is not offered");
  sqlite.prepare("UPDATE bank_accounts SET is_active = 1 WHERE id = ?").run(second);
  voidAdvance(businessId, userId, used);
  assert.equal(form().initial.bankAccountId, "", "nor is that of a void advance");
});

test("deductions start this month, or after the last posted payslip", () => {
  const paid = employee("Paid Already"), waiting = employee("Draft Only");
  assert.deepEqual([form().deductFrom, form().initial.deductFrom, form().nextSalary[paid]], [month, "", undefined]);
  const posted = payslip(paid, month, true);
  payslip(waiting, month, false);
  assert.equal(form().nextSalary[paid], shiftPeriod(month, 1));
  assert.equal(form().nextSalary[waiting], undefined, "a draft payslip can still take it");
  voidPayslip(businessId, userId, posted);
  assert.equal(form().nextSalary[paid], undefined);
});

test("an edited advance keeps its month and knows what is already back", () => {
  const worker = employee("Edited Advance");
  const start = shiftPeriod(month, -2);
  const id = saveAdvance(businessId, userId, { employeeId: worker, date: `${start}-01`, amountMinor: 50_000, monthlyDeductionMinor: 10_000, deductFrom: start, bankAccountId: bankIds()[0], reference: "R1" }, "post");
  payslip(worker, start, true, id);
  recordAdvanceRepayment(businessId, userId, id, { date: today, amountMinor: 5_000, bankAccountId: bankIds()[0] });
  const { initial, ...rest } = form({ advanceId: id });
  assert.deepEqual([initial.amount, initial.monthly, initial.deductFrom, initial.reference], ["500.00", "100.00", "", "R1"]);
  assert.deepEqual([rest.status, rest.deductFrom, rest.recoveredMinor, rest.nextSalary[worker]], ["posted", start, 15_000, shiftPeriod(start, 1)]);
  assert.equal(getAdvance(businessId, userId, id)!.advance.balanceMinor, 35_000);
  assert.equal(openAdvances(sqlite, { period: shiftPeriod(start, 1), until: today, employeeId: worker })[0].proposedMinor, 10_000, "the month the form names is the month that deducts");
  assert.equal(advanceFormData(businessId, userId, { advanceId: "missing" }), null);
});
