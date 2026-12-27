import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Payroll in any order: pay runs, bonuses, final payslips, advances, payments,
// corrections and voids drawn at random. After every step the two accounts
// payroll keeps must equal what the screens say is owed, and the books balance.
// A failure names its seed and step; PAYROLL_STEPS=2000 looks longer.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-random-")), BETTER_AUTH_SECRET: "payroll-random-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { saveBankAccount } = await import("../../src/modules/banking/bank-account-service");
const { saveBankTransaction } = await import("../../src/modules/banking/bank-transaction-service");
const { listEmployeesPaginated, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const payslips = await import("../../src/modules/payroll/services/payslip-service");
const advances = await import("../../src/modules/payroll/services/advance-service");
const payments = await import("../../src/modules/payroll/services/salary-payment-service");
const { getPayRun, savePayRun } = await import("../../src/modules/payroll/services/pay-run-service");
const { newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");

const { admin } = await seedDemoData();
const u = admin.id;
const STEPS = Number(process.env.PAYROLL_STEPS ?? 200);
const PAYABLE = "acct-payroll-payable-2200", ADVANCES = "acct-employee-advances-1220";
const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04"];
/** On the advances account from before payroll kept it: a loan given earlier takes from it first. */
const BOOKED_BEFORE = 777_700;

for (const seed of [1, 2]) test(`payroll in random order, seed ${seed}`, () => {
  let state = seed * 7919;
  const random = () => { state = (state * 1_103_515_245 + 12_345) & 0x7fffffff; return state / 0x80000000; };
  const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)];
  const day = (month: string) => `${month}-${String(int(1, 28)).padStart(2, "0")}`;

  const b = createBusiness({ name: `Random ${seed}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const bankAccountId = saveBankAccount(b, u, { name: "Bank", currencyCode: "AED" } as never) as string;
  saveBankTransaction(b, u, { bankAccountId, date: "2026-01-01", type: "money_out", description: "Old loans", lines: [{ accountId: ADVANCES, taxCodeId: "tax-out-of-scope", description: "Old loans", amount: "7777" }] } as never, "post");
  const staff = Array.from({ length: 5 }, (_, index) => saveEmployee(b, u, { name: `Person ${index}`, joiningDate: pick(["2020-01-01", "2026-02-11"]), payItems: [{ itemId: "item-basic-salary", amountMinor: int(100_000, 900_000) }] } as never));
  const balance = (account: string) => sqlite.prepare("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?").pluck().get(account) as number;
  const any = (table: string, status: string) => pick(sqlite.prepare(`SELECT id FROM ${table} WHERE document_status ${status}`).pluck().all() as string[]);
  const salaries = sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = 'item-basic-salary'").pluck().get() as string;

  const steps: Record<string, () => void> = {
    run() {
      const period = pick(MONTHS);
      const rows = getPayRun(b, u, period).rows.filter((row) => (!row.payslip || row.payslip.status === "draft") && row.salaryMinor > 0 && random() < 0.7);
      if (rows.length) savePayRun(b, u, { period, date: day(period), post: random() < 0.6, rows: rows.map((row) => ({ employeeId: row.employeeId, seen: row.seen, newSalary: random() < 0.5, extras: random() < 0.3 ? { "item-overtime-pay": int(1, 50_000) } : {}, unpaidDaysMicros: random() < 0.3 ? int(0, 31) * 1_000_000 : 0, advances: Object.fromEntries(row.advances.map((advance) => [advance.id, advance.deductionMinor])) })) } as never);
    },
    bonus() { const period = pick(MONTHS); payslips.savePayslip(b, u, { employeeId: pick(staff), period, date: day(period), autoPost: random() < 0.8, lines: [{ itemId: "item-bonus-commission", type: "earnings", description: "Bonus", accountId: salaries, amountMinor: int(1, 90_000) }] } as never); },
    final() {
      const period = pick(MONTHS);
      const { initial, initialDefaults } = newPayslipFormData(b, u, { employeeId: pick(staff), period, date: day(period), final: true, gratuityMinor: int(0, 3_000_000), leaveMinor: int(0, 100_000) });
      payslips.savePayslip(b, u, { ...initial, payslipNumber: null, leavingDate: initialDefaults!.leavingDate, autoPost: random() < 0.7, lines: initial.lines.map((line) => ({ itemId: line.itemId || null, type: line.type, description: line.description, accountId: line.accountId, advanceId: line.advanceId, amountMinor: Math.round(Number(line.amount) * 100) })) } as never);
    },
    backAgain() { sqlite.prepare("UPDATE employees SET leaving_date = NULL WHERE id = ?").run(pick(staff)); },
    voidPayslip() { const id = any("payslips", "<> 'void'"); if (id) payslips.voidPayslip(b, u, id); },
    editPayslip() {
      const record = payslips.getPayslipWithLines(b, u, any("payslips", "<> 'void'") ?? "");
      if (record) payslips.savePayslip(b, u, { id: record.payslip.id, employeeId: record.payslip.employeeId, period: record.payslip.period, date: day(record.payslip.period), lines: record.lines.map((line) => ({ ...line, amountMinor: line.type === "earnings" ? line.amountMinor + int(-5_000, 5_000) : line.amountMinor })) } as never);
    },
    advance() { const month = pick(MONTHS); advances.saveAdvance(b, u, { employeeId: pick(staff), date: day(month), amountMinor: int(1, 400_000), monthlyDeductionMinor: random() < 0.5 ? int(1, 100_000) : null, deductFrom: month, bankAccountId: random() < 0.5 ? bankAccountId : null } as never, random() < 0.8 ? "post" : "draft"); },
    editAdvance() { const id = any("employee_advances", "<> 'void'"); if (!id) return; const { advance } = advances.getAdvance(b, u, id)!; advances.saveAdvance(b, u, { id, employeeId: advance.employeeId, date: advance.date, amountMinor: int(1, 500_000), deductFrom: advance.deductFrom, bankAccountId: random() < 0.5 ? bankAccountId : null } as never, "post"); },
    voidAdvance() { const id = any("employee_advances", "= 'posted'"); if (id) advances.voidAdvance(b, u, id); },
    repay() { const id = any("employee_advances", "= 'posted'"); if (id) advances.recordAdvanceRepayment(b, u, id, { date: day("2026-04"), amountMinor: int(1, advances.getAdvance(b, u, id)!.advance.balanceMinor), bankAccountId } as never); },
    voidRepayment() { const id = any("employee_advance_repayments", "= 'posted'"); if (id) advances.voidAdvanceRepayment(b, u, id); },
    pay() { const due = payments.listUnpaidPayslips(b, u).filter(() => random() < 0.5); if (due.length) payments.saveSalaryPayment(b, u, { date: day(pick(MONTHS)), bankAccountId, separately: random() < 0.3, lines: due.map((payslip) => ({ payslipId: payslip.id, amountMinor: random() < 0.5 ? payslip.balanceMinor : int(1, payslip.balanceMinor) })) } as never, random() < 0.85 ? "post" : "draft"); },
    editPayment() { const record = payments.getSalaryPayment(b, u, any("salary_payments", "<> 'void'") ?? ""); if (record) payments.saveSalaryPayment(b, u, { id: record.payment.id, date: record.payment.date, bankAccountId, lines: record.lines.map((line) => ({ payslipId: line.payslipId, amountMinor: int(1, line.payableMinor) })) } as never, "post"); },
    voidPayment() { const id = any("salary_payments", "= 'posted'"); if (id) payments.voidSalaryPayment(b, u, id); },
  };
  const names = [...Object.keys(steps), "run", "run", "pay", "pay", "advance"];
  const done: Record<string, number> = {};
  for (let step = 0; step < STEPS; step += 1) {
    const name = pick(names);
    const at = `seed ${seed}, step ${step}: ${name}`;
    // A refusal is fine (paid, taken back, over the pay…); what must hold is that it changed nothing by halves.
    try { steps[name](); done[name] = (done[name] ?? 0) + 1; } catch (error) { assert.ok(error instanceof Error && !/SQLITE|undefined|not a function/i.test(`${(error as { code?: string }).code} ${error.message}`.replace(/^undefined /, "")), `${at}: ${error}`); }
    const due = payments.listUnpaidPayslips(b, u).reduce((sum, payslip) => sum + payslip.balanceMinor, 0);
    const { summary } = listEmployeesPaginated(b, u, { pageSize: 50 });
    assert.equal(balance(PAYABLE) + due, 0, `${at}: Payroll Payable`);
    assert.equal(summary.salaryDueMinor, due, `${at}: the employees list`);
    const unassigned = balance(ADVANCES) - summary.advanceBalanceMinor;
    assert.ok(unassigned >= 0 && unassigned <= BOOKED_BEFORE, `${at}: Employee Advances holds ${unassigned} beyond the advances`);
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0), `${at}: ${JSON.stringify(reconcileBusinessDatabase(sqlite))}`);
  }
  assert.ok(Object.keys(steps).every((name) => done[name]), `every kind of step happened: ${JSON.stringify(done)}`);
});
