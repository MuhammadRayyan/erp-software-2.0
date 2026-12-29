import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// Payroll in any order: salaries raised and deleted, amounts typed, leave,
// months posted, bonuses, final payslips, advances, payments, corrections and
// voids drawn at random. After every step the accounts payroll keeps must equal
// what the screens say is owed, the books balance, and the month's list, the
// panel of one person and a new payslip all show the same pay. A failure names
// its seed and step; PAYROLL_STEPS=2000 looks longer, PAYROLL_SEEDS=3,4 elsewhere.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-random-")), BETTER_AUTH_SECRET: "payroll-random-secret", NODE_ENV: "test" });

const { addDaysIso } = await import("../../src/core/dates");
const { shiftPeriod } = await import("../../src/modules/payroll/payroll-periods");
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
const { getMonthPay, getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { deleteSalary, listEmployeeSalaries, previewSalaryDifference, saveSalary } = await import("../../src/modules/payroll/services/salary-service");
const { deleteLeave, saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { getGratuityProvisionBalances, listGratuityAccruals, reverseGratuityAccrual } = await import("../../src/modules/payroll/services/gratuity-accrual-service");
const { newPayslipFormData } = await import("../../src/modules/payroll/components/payslip-form-data");

const { admin } = await seedDemoData();
const u = admin.id;
const STEPS = Number(process.env.PAYROLL_STEPS ?? 200);
const SEEDS = (process.env.PAYROLL_SEEDS ?? "1,2").split(",").map(Number);
const BASIC = "item-basic-salary", OVERTIME = "item-overtime-pay";
const PAYABLE = "acct-payroll-payable-2200", ADVANCES = "acct-employee-advances-1220";
const MONTHS = ["2026-01", "2026-02", "2026-03", "2026-04"];
/** On the advances account from before payroll kept it: a loan given earlier takes from it first. */
const BOOKED_BEFORE = 777_700;
const signed = (lines: readonly { type: string; amountMinor: number }[]) => lines.reduce((sum, line) => sum + (line.type === "earnings" ? line.amountMinor : -line.amountMinor), 0);
/** How often each kind of step went through, in all seeds. */
const done: Record<string, number> = {};
let kinds: string[] = [];

for (const seed of SEEDS) test(`payroll in random order, seed ${seed}`, () => {
  let state = seed * 7919;
  const random = () => { state = (state * 1_103_515_245 + 12_345) & 0x7fffffff; return state / 0x80000000; };
  const int = (from: number, to: number) => from + Math.floor(random() * (to - from + 1));
  const pick = <T,>(values: readonly T[]) => values[Math.floor(random() * values.length)];
  const day = (month: string) => `${month}-${String(int(1, 28)).padStart(2, "0")}`;

  const b = createBusiness({ name: `Random ${seed}`, country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const { sqlite } = getBusinessDb(b, u);
  const bankAccountId = saveBankAccount(b, u, { name: "Bank", currencyCode: "AED" } as never) as string;
  saveBankTransaction(b, u, { bankAccountId, date: "2026-01-01", type: "money_out", description: "Old loans", lines: [{ accountId: ADVANCES, taxCodeId: "tax-out-of-scope", description: "Old loans", amount: "7777" }] } as never, "post");
  const staff = Array.from({ length: 5 }, (_, index) => saveEmployee(b, u, { name: `Person ${index}`, joiningDate: pick(["2020-01-01", "2026-02-11"]), payItems: [{ itemId: BASIC, amountMinor: int(100_000, 900_000) }] } as never));
  const balance = (account: string) => sqlite.prepare("SELECT COALESCE(SUM(debit_minor - credit_minor), 0) FROM journal_lines WHERE account_id = ?").pluck().get(account) as number;
  // In the order they were made: ids are random, and a seed must repeat itself.
  const any = (table: string, where = "1") => pick(sqlite.prepare(`SELECT id FROM ${table} WHERE ${where} ORDER BY rowid`).pluck().all() as string[]);
  const salaries = sqlite.prepare("SELECT account_id FROM payslip_items WHERE id = 'item-basic-salary'").pluck().get() as string;

  const post = (setGratuityAside: boolean) => {
    const period = pick(MONTHS);
    const rows = getPayrollMonth(b, u, period).rows.filter((row) => (row.status === "not_made" || row.status === "draft") && row.netMinor >= 0 && random() < 0.7);
    if (!rows.length) return;
    const { payslipIds } = savePayrollMonth(b, u, { period, date: day(period), post: setGratuityAside || random() < 0.8, setGratuityAside, rows: rows.map(({ id, isExtra, employeeId, netMinor }) => ({ employeeId, netMinor, ...(isExtra ? { payslipId: id } : {}) })) });
    for (const id of payslipIds) { const { payslip } = payslips.getPayslipWithLines(b, u, id)!; assert.ok(rows.some((row) => row.employeeId === payslip.employeeId && row.netMinor === payslip.netAmountMinor), "made as it was shown"); }
  };
  /** A salary from a month on, or another amount for one already entered; a difference asked for waits in the month after the last one posted. */
  const changeSalary = (payDifference: boolean) => {
    const employeeId = pick(staff), fromPeriod = pick(MONTHS);
    const input = { id: listEmployeeSalaries(b, u, employeeId).find((salary) => salary.fromPeriod === fromPeriod)?.id, employeeId, fromPeriod, payDifference, items: [{ itemId: BASIC, amountMinor: int(100_000, 900_000) }, { itemId: "item-housing-allowance", amountMinor: random() < 0.5 ? int(1, 200_000) : 0 }] };
    const { difference } = previewSalaryDifference(b, u, input);
    saveSalary(b, u, input);
    const last = sqlite.prepare("SELECT MAX(period) FROM payslips WHERE employee_id = ? AND document_status = 'posted'").pluck().get(employeeId) as string | null;
    const next = last && getPayrollMonth(b, u, shiftPeriod(last, 1)).rows.find((row) => row.employeeId === employeeId);
    if (!payDifference || !next || next.payslip || getPayrollMonth(b, u, shiftPeriod(last, 1)).rows.some((row) => row.isExtra && row.employeeId === employeeId)) return;
    assert.equal(getMonthPay(b, u, employeeId, shiftPeriod(last, 1)).boxes.find((box) => box.id === "item-salary-difference")?.amountMinor ?? 0, difference?.amountMinor ?? 0, "the difference promised is in the next pay");
  };
  const steps: Record<string, () => void> = {
    postMonth() { post(false); },
    postMonthWithGratuity() { post(true); },
    undoGratuity() { const [last] = listGratuityAccruals(b, u).filter((run) => run.status === "posted").sort((x, y) => y.period.localeCompare(x.period)); if (last) reverseGratuityAccrual(b, u, last.period); },
    raise() { changeSalary(false); },
    raiseWithDifference() { changeSalary(true); },
    deleteSalary() { const id = any("employee_salaries"); if (id) deleteSalary(b, u, id); },
    type() {
      const period = pick(MONTHS);
      const rows = getPayrollMonth(b, u, period).rows.filter((row) => !row.payslip && random() < 0.6);
      if (rows.length) saveEntries(b, u, { period, rows: rows.map(({ employeeId }) => ({
        employeeId,
        items: random() < 0.6 ? { [pick([OVERTIME, "item-bonus-commission", "item-other-deduction"])]: { amountMinor: random() < 0.2 ? 0 : int(1, 50_000) } } : {},
        unpaidDaysMicros: random() < 0.4 ? int(0, 62) * 500_000 : null,
        advances: Object.fromEntries(getMonthPay(b, u, employeeId, period).advances.filter(() => random() < 0.5).map((advance) => [advance.id, random() < 0.4 ? 0 : int(1, advance.balanceMinor)])),
      })) });
    },
    leave() { const month = pick(MONTHS), from = int(1, 28), days = int(1, 40), fromDate = `${month}-${String(from).padStart(2, "0")}`; saveLeave(b, u, { employeeId: pick(staff), type: random() < 0.8 ? "unpaid" : "annual", fromDate, toDate: addDaysIso(fromDate, days - 1), daysMicros: days * (random() < 0.3 ? 500_000 : 1_000_000) }); },
    deleteLeave() { const id = any("employee_leave"); if (id) deleteLeave(b, u, id); },
    bonus() { const period = pick(MONTHS); payslips.savePayslip(b, u, { employeeId: pick(staff), period, date: day(period), autoPost: random() < 0.8, lines: [{ itemId: "item-bonus-commission", type: "earnings", description: "Bonus", accountId: salaries, amountMinor: int(1, 90_000) }] } as never); },
    final() {
      const period = pick(MONTHS);
      const { isBlocked, form: { initial, initialDefaults } } = newPayslipFormData(b, u, { employeeId: pick(staff), period, date: day(period), final: true, gratuityMinor: int(0, 3_000_000), leaveMinor: int(0, 100_000) });
      if (isBlocked) return;
      payslips.savePayslip(b, u, { ...initial, payslipNumber: null, leavingDate: initialDefaults!.leavingDate, autoPost: random() < 0.7, lines: initial.lines.map((line) => ({ itemId: line.itemId || null, type: line.type, description: line.description, accountId: line.accountId, advanceId: line.advanceId, amountMinor: Math.round(Number(line.amount) * 100) })) } as never);
    },
    backAgain() { sqlite.prepare("UPDATE employees SET leaving_date = NULL WHERE id = ?").run(pick(staff)); },
    voidPayslip() { const id = any("payslips", "document_status <> 'void'"); if (id) payslips.voidPayslip(b, u, id); },
    editPayslip() {
      const record = payslips.getPayslipWithLines(b, u, any("payslips", "document_status <> 'void'") ?? "");
      if (record) payslips.savePayslip(b, u, { id: record.payslip.id, employeeId: record.payslip.employeeId, period: record.payslip.period, date: day(record.payslip.period), lines: record.lines.map((line) => ({ ...line, amountMinor: line.type === "earnings" ? line.amountMinor + int(-5_000, 5_000) : line.amountMinor })) } as never);
    },
    advance() { const month = pick(MONTHS); advances.saveAdvance(b, u, { employeeId: pick(staff), date: day(month), amountMinor: int(1, 400_000), monthlyDeductionMinor: random() < 0.5 ? int(1, 100_000) : null, deductFrom: month, bankAccountId: random() < 0.5 ? bankAccountId : null } as never, random() < 0.8 ? "post" : "draft"); },
    editAdvance() { const id = any("employee_advances", "document_status <> 'void'"); if (!id) return; const { advance } = advances.getAdvance(b, u, id)!; advances.saveAdvance(b, u, { id, employeeId: advance.employeeId, date: advance.date, amountMinor: int(1, 500_000), deductFrom: advance.deductFrom, bankAccountId: random() < 0.5 ? bankAccountId : null } as never, "post"); },
    voidAdvance() { const id = any("employee_advances", "document_status = 'posted'"); if (id) advances.voidAdvance(b, u, id); },
    repay() { const id = any("employee_advances", "document_status = 'posted'"); if (id) advances.recordAdvanceRepayment(b, u, id, { date: day("2026-04"), amountMinor: int(1, advances.getAdvance(b, u, id)!.advance.balanceMinor), bankAccountId } as never); },
    voidRepayment() { const id = any("employee_advance_repayments", "document_status = 'posted'"); if (id) advances.voidAdvanceRepayment(b, u, id); },
    pay() { const due = payments.listUnpaidPayslips(b, u).filter(() => random() < 0.5); if (due.length) payments.saveSalaryPayment(b, u, { date: day(pick(MONTHS)), bankAccountId, separately: random() < 0.3, lines: due.map((payslip) => ({ payslipId: payslip.id, amountMinor: random() < 0.5 ? payslip.balanceMinor : int(1, payslip.balanceMinor) })) } as never, random() < 0.85 ? "post" : "draft"); },
    editPayment() { const record = payments.getSalaryPayment(b, u, any("salary_payments", "document_status <> 'void'") ?? ""); if (record) payments.saveSalaryPayment(b, u, { id: record.payment.id, date: record.payment.date, bankAccountId, lines: record.lines.map((line) => ({ payslipId: line.payslipId, amountMinor: int(1, line.payableMinor) })) } as never, "post"); },
    voidPayment() { const id = any("salary_payments", "document_status = 'posted'"); if (id) payments.voidSalaryPayment(b, u, id); },
  };
  /** Three ways to one figure: the list, the panel of a person, and the form of a new payslip. */
  const checkMonths = (at: string) => {
    for (const period of MONTHS) for (const row of getPayrollMonth(b, u, period).rows.filter((entry) => !entry.isExtra)) {
      const who = `${at}: ${row.name}, ${period}`;
      const { row: own, lines, boxes, advances: taken } = getMonthPay(b, u, row.employeeId, period);
      assert.deepEqual(own, row, who);
      assert.equal(signed([...lines, ...boxes]) - taken.reduce((sum, advance) => sum + advance.deductionMinor, 0), row.netMinor, `${who}: the panel adds up to the net`);
      assert.equal(row.salaryMinor + row.additionsMinor - row.deductionsMinor, row.netMinor, `${who}: the columns add up to the net`);
      if (!row.payslip) assert.equal(signed(payslips.getPayslipDefaults(b, u, row.employeeId, period).lines), row.netMinor, `${who}: a new payslip offers the same`);
    }
  };
  const names = [...Object.keys(steps), "postMonth", "postMonth", "type", "pay", "pay", "advance"];
  for (let step = 0; step < STEPS; step += 1) {
    const name = pick(names);
    const at = `seed ${seed}, step ${step}: ${name}`;
    // A refusal is fine (paid, taken back, over the pay…), a failed check in a step is not; what must hold is that it changed nothing by halves.
    try { steps[name](); done[name] = (done[name] ?? 0) + 1; } catch (error) { assert.ok(error instanceof Error && !(error instanceof assert.AssertionError) && !/SQLITE|undefined|not a function/i.test(`${(error as { code?: string }).code} ${error.message}`.replace(/^undefined /, "")), `${at}: ${error}`); }
    const due = payments.listUnpaidPayslips(b, u).reduce((sum, payslip) => sum + payslip.balanceMinor, 0);
    const { summary } = listEmployeesPaginated(b, u, { pageSize: 50, status: "all" });
    assert.equal(balance(PAYABLE) + due, 0, `${at}: Payroll Payable`);
    assert.equal(summary.salaryDueMinor, due, `${at}: the employees list`);
    const unassigned = balance(ADVANCES) - summary.advanceBalanceMinor;
    assert.ok(unassigned >= 0 && unassigned <= BOOKED_BEFORE, `${at}: Employee Advances holds ${unassigned} beyond the advances`);
    const gratuity = getGratuityProvisionBalances(b, u);
    assert.equal(gratuity.subledgerMinor, gratuity.glMinor, `${at}: End of Service Benefits Provision`);
    assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0), `${at}: ${JSON.stringify(reconcileBusinessDatabase(sqlite))}`);
    checkMonths(at);
  }
  kinds = Object.keys(steps);
});

test("every kind of step went through", () => assert.deepEqual(kinds.filter((name) => !done[name]), [], JSON.stringify(done)));
