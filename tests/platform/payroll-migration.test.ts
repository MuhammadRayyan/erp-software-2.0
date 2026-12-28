import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";
import type Database from "better-sqlite3";

// v93 and v94 on a business that used the old payroll: nothing posted changes,
// no pay is lost, months are read from whatever was typed, payslips already
// paid by bank transactions show as paid, and the one salary kept until v93
// becomes the first of the dated ones.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-payroll-migration-")), BETTER_AUTH_SECRET: "payroll-migration-test-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { migrateBusinessDatabase, migrateDatedSalaries, migratePayrollRework } = await import("../../src/core/db/business-migrations");
const { postTransaction } = await import("../../src/modules/accounting/services/posting-service");
const { getEmployee, saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { getPayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { listEmployeeSalaries } = await import("../../src/modules/payroll/services/salary-service");
const { getPayslipWithLines, voidPayslip } = await import("../../src/modules/payroll/services/payslip-service");
const { listUnpaidPayslips } = await import("../../src/modules/payroll/services/salary-payment-service");
const { salariesDueByMonth } = await import("../../src/modules/payroll/services/salaries-due");

const { admin } = await seedDemoData();
const u = admin.id;
const b = createBusiness({ name: "Old payroll LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const at = "2026-12-01T00:00:00.000Z";

/** Everything v94 added taken away again. */
function downgradeToV93(db: Database.Database) {
  db.pragma("foreign_keys = OFF");
  db.exec(`
    DROP TABLE payroll_entries; DROP TABLE employee_leave; DROP TABLE employee_salary_items; DROP TABLE employee_salaries;
    ALTER TABLE employees DROP COLUMN annual_leave_days; ALTER TABLE employees DROP COLUMN date_of_birth;
    ALTER TABLE payslips DROP COLUMN salary_minor; ALTER TABLE payslips DROP COLUMN last_day;
    DELETE FROM payslip_items WHERE id = 'item-salary-difference';
    CREATE TABLE employee_pay_items (id TEXT PRIMARY KEY NOT NULL, employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE, item_id TEXT NOT NULL REFERENCES payslip_items(id),
      amount_minor INTEGER NOT NULL CHECK (amount_minor >= 0), position INTEGER NOT NULL DEFAULT 0);
    CREATE UNIQUE INDEX employee_pay_item_unique_idx ON employee_pay_items (employee_id, item_id);
    DELETE FROM schema_migrations WHERE version >= 94;
  `);
  db.pragma("foreign_keys = ON");
}

/** The payroll tables as v92 left them. */
function downgradeToV92(db: Database.Database) {
  downgradeToV93(db);
  db.pragma("foreign_keys = OFF");
  db.exec(`
    DROP TABLE salary_payment_lines; DROP TABLE salary_payments; DROP TABLE employee_advance_repayments; DROP TABLE employee_documents; DROP TABLE employee_pay_items;
    DROP TABLE payslip_lines; DROP TABLE employee_advances; DROP TABLE payslips; DROP TABLE employees; DROP TABLE departments;
    CREATE TABLE employees (id TEXT PRIMARY KEY NOT NULL, code TEXT, name TEXT NOT NULL, email TEXT, phone TEXT, address TEXT, designation TEXT, is_active INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL, updated_at TEXT NOT NULL, joining_date TEXT, department TEXT, basic_salary_minor INTEGER, housing_allowance_minor INTEGER, transport_allowance_minor INTEGER,
      other_allowances_minor INTEGER, mol_person_id TEXT, bank_routing_code TEXT, iban TEXT, wps_enabled INTEGER NOT NULL DEFAULT 1);
    CREATE TABLE payslips (id TEXT PRIMARY KEY NOT NULL, payslip_number TEXT NOT NULL UNIQUE, employee_id TEXT NOT NULL REFERENCES employees(id), date TEXT NOT NULL, period_description TEXT,
      gross_amount_minor INTEGER NOT NULL, deductions_minor INTEGER NOT NULL DEFAULT 0, net_amount_minor INTEGER NOT NULL,
      document_status TEXT NOT NULL DEFAULT 'posted' CHECK (document_status IN ('draft', 'posted', 'void')), notes TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL,
      posted_at TEXT, updated_at TEXT NOT NULL, journal_entry_id TEXT REFERENCES journal_entries(id));
    CREATE TABLE payslip_lines (id TEXT PRIMARY KEY NOT NULL, payslip_id TEXT NOT NULL REFERENCES payslips(id) ON DELETE CASCADE, item_id TEXT REFERENCES payslip_items(id),
      type TEXT NOT NULL CHECK (type IN ('earnings', 'deduction')), description TEXT NOT NULL, account_id TEXT NOT NULL REFERENCES accounts(id), amount_minor INTEGER NOT NULL, position INTEGER NOT NULL DEFAULT 0);
    DELETE FROM payslip_items WHERE id IN ('item-other-allowance', 'item-leave-salary');
    ALTER TABLE payslip_items DROP COLUMN kind; ALTER TABLE payslip_items DROP COLUMN is_variable;
    DELETE FROM schema_migrations WHERE version >= 93;
  `);
  for (const series of ["employee", "employee_advance", "salary_payment"]) for (const part of ["prefix", "next_number", "padding"]) db.exec(`ALTER TABLE business_accounting_settings DROP COLUMN ${series}_${part}`);
  db.pragma("foreign_keys = ON");
}

const SALARIES = "acct-salaries-expense-6100", PAYABLE = "acct-payroll-payable-2200", BANK = "acct-bank-1010";
downgradeToV92(sqlite);
const employee = (id: string, code: string | null, name: string, department: string | null, pay: (number | null)[], wps: number, iban: string | null) =>
  sqlite.prepare(`INSERT INTO employees (id, code, name, department, basic_salary_minor, housing_allowance_minor, transport_allowance_minor, other_allowances_minor, wps_enabled, iban, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, code, name, department, ...pay, wps, iban, at, at);
employee("e1", "EMP-001", "Ali", "Site", [500_000, 100_000, 50_000, 25_000], 1, "AE1");
employee("e2", "EMP-001", "Twin code", "  site ", [400_000, null, 0, 0], 0, "AE2");
employee("e3", null, "Sara", "SITE", [null, null, null, 70_000], 0, "  ");
employee("e4", "emp-012", "Omar", "   ", [0, 0, 0, 0], 1, null);

const journal = (sourceType: string, sourceId: string, date: string, debit: string, credit: string, amount: number) => postTransaction(sqlite, {
  sourceType, sourceId, date, description: sourceId, lines: [{ accountId: debit, description: sourceId, debitMinor: amount }, { accountId: credit, description: sourceId, creditMinor: amount }],
} as never).id;
function payslip(id: string, employeeId: string, date: string, text: string | null, amount: number, options: { notes?: string; draft?: boolean } = {}) {
  sqlite.prepare(`INSERT INTO payslips (id, payslip_number, employee_id, date, period_description, gross_amount_minor, net_amount_minor, document_status, notes, created_by, created_at, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)`).run(id, `PS-${id}`, employeeId, date, text, amount, amount, options.notes ?? null, u, at, at);
  sqlite.prepare("INSERT INTO payslip_lines VALUES (?, ?, 'item-basic-salary', 'earnings', 'Basic', ?, ?, 1)").run(`${id}-1`, id, SALARIES, amount);
  if (!options.draft) sqlite.prepare("UPDATE payslips SET document_status = 'posted', posted_at = ?, journal_entry_id = ? WHERE id = ?").run(at, journal("payslip", id, date, SALARIES, PAYABLE, amount), id);
}
payslip("1", "e1", "2026-09-30", "September 2026", 100_000);
payslip("2", "e1", "2026-11-02", "Sept 2026", 10_000);
payslip("3", "e1", "2026-11-03", "2026-10", 100_000);
payslip("4", "e2", "2026-12-02", "Salary for November 2026", 80_000, { notes: "Hand over in person" });
payslip("5", "e2", "2026-12-05", "Final settlement (3 yrs)", 50_000, { draft: true });
payslip("6", "e1", "2026-11-30", "November 2026", 100_000);
// The old way of paying: September, and part of October, by bank transactions to Payroll Payable.
journal("bank_transaction", "old-1", "2026-10-01", PAYABLE, BANK, 110_000);
journal("bank_transaction", "old-2", "2026-11-05", PAYABLE, BANK, 40_000);

const books = () => JSON.stringify([
  sqlite.prepare("SELECT * FROM journal_entries ORDER BY id").all(), sqlite.prepare("SELECT * FROM journal_lines ORDER BY id").all(),
  sqlite.prepare("SELECT id, payslip_number, employee_id, date, gross_amount_minor, deductions_minor, net_amount_minor, document_status, journal_entry_id, updated_at FROM payslips ORDER BY id").all(),
]);
const before = books();
migrateBusinessDatabase(sqlite, b);

test("nothing posted changes, and running it again changes nothing", () => {
  assert.equal(books(), before);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  const dump = () => JSON.stringify(["employees", "employee_salaries", "employee_salary_items", "departments", "payslips", "payslip_items", "business_accounting_settings"].map((table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
  const once = dump();
  sqlite.transaction(() => { migratePayrollRework(sqlite); migrateDatedSalaries(sqlite); })();
  assert.equal(dump(), once);
  assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
});

test("employees keep their pay, department, way of being paid and number", () => {
  const row = (id: string) => { const e = getEmployee(b, u, id)!; return [e.code, e.departmentName?.toLowerCase() ?? null, e.payMethod, e.payItems.map((item) => [item.itemId, item.amountMinor])]; };
  assert.deepEqual(row("e1"), ["EMP-001", "site", "wps", [["item-basic-salary", 500_000], ["item-housing-allowance", 100_000], ["item-transport-allowance", 50_000], ["item-other-allowance", 25_000]]]);
  assert.deepEqual(row("e2"), ["EMP-001", "site", "bank", [["item-basic-salary", 400_000]]]);
  assert.deepEqual(row("e3"), [null, "site", "cash", [["item-other-allowance", 70_000]]]);
  assert.deepEqual(row("e4"), ["emp-012", null, "wps", []]);
  assert.equal(sqlite.prepare("SELECT COUNT(*) FROM departments").pluck().get(), 1, "one department whatever its case and spaces");
  assert.equal(getEmployee(b, u, saveEmployee(b, u, { name: "Next" } as never))!.code, "EMP-013", "goes on after the last number, as wide as theirs");
});

test("the month comes from what was typed; other words stay as a note", () => {
  const rows = sqlite.prepare("SELECT id, period, notes FROM payslips ORDER BY id").all() as { id: string; period: string; notes: string | null }[];
  assert.deepEqual(rows.map((row) => [row.id, row.period, row.notes]), [
    ["1", "2026-09", null], ["2", "2026-09", null], ["3", "2026-10", null],
    ["4", "2026-11", "Salary for November 2026\nHand over in person"], ["5", "2026-12", "Final settlement (3 yrs)"], ["6", "2026-11", null],
  ]);
  assert.equal(getPayrollMonth(b, u, "2026-12").rows.find((row) => row.employeeId === "e1")!.payslip, null, "December is still to be made");
});

test("payslips paid by the old bank transactions show as paid, the newest are still owed", () => {
  // 390,000 posted less 150,000 paid: November (180,000) and 60,000 of October are owed.
  assert.deepEqual(listUnpaidPayslips(b, u).map((row) => [row.id, row.balanceMinor]).sort(), [["3", 60_000], ["4", 80_000], ["6", 100_000]]);
  assert.deepEqual(["1", "2", "3", "6"].map((id) => getPayslipWithLines(b, u, id)!.payslip.payStatus), ["paid", "paid", "partially_paid", "unpaid"]);
  assert.deepEqual(salariesDueByMonth(sqlite, "2026-12-31"), [{ period: "2026-11", dueOn: "2026-12-01", amountMinor: 180_000 }, { period: "2026-10", dueOn: "2026-11-01", amountMinor: 60_000 }]);
  assert.throws(() => voidPayslip(b, u, "1"), /paid before salary payments were kept here/);
});

test("v94: everyone's one salary becomes their first, from the month they joined or else the month they were entered", () => {
  const c = createBusiness({ name: "One salary LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
  const db = getBusinessDb(c, u).sqlite;
  const staff: [id: string, joined: string | null, pay: [item: string, amountMinor: number][]][] = [
    ["whole", "2024-03-15", [["item-basic-salary", 500_050], ["item-housing-allowance", 100_000], ["item-other-deduction", 2_500]]],
    ["undated", null, [["item-basic-salary", 300_000], ["item-transport-allowance", 0]]],
    ["ahead", "2027-02-01", [["item-basic-salary", 200_000]]],
    ["typed", "15/03/2024", [["item-other-allowance", 70_000]]],
    ["zeros", "2024-03-15", [["item-basic-salary", 0]]],
    ["nothing", "2024-03-15", []],
  ];
  downgradeToV93(db);
  for (const [id, joined, pay] of staff) {
    db.prepare("INSERT INTO employees (id, name, joining_date, created_at, updated_at) VALUES (?, ?, ?, ?, ?)").run(id, id, joined, at, at);
    pay.forEach(([itemId, amountMinor], index) => db.prepare("INSERT INTO employee_pay_items VALUES (?, ?, ?, ?, ?)").run(`${id}-${index}`, id, itemId, amountMinor, index + 1));
  }
  migrateBusinessDatabase(db, c);

  const salaries = (id: string) => listEmployeeSalaries(c, u, id).map((salary) => [salary.fromPeriod, Object.fromEntries(salary.items.map((item) => [item.itemId, item.amountMinor]))]);
  assert.deepEqual(staff.map(([id]) => salaries(id)), [
    [["2024-03", { "item-basic-salary": 500_050, "item-housing-allowance": 100_000, "item-other-deduction": 2_500 }]],
    [["2026-12", { "item-basic-salary": 300_000 }]],
    [["2027-02", { "item-basic-salary": 200_000 }]],
    [["2026-12", { "item-other-allowance": 70_000 }]],
    [], [],
  ]);
  assert.equal(db.prepare("SELECT 1 FROM sqlite_master WHERE name = 'employee_pay_items'").get(), undefined);
  assert.equal(db.prepare("SELECT kind FROM payslip_items WHERE id = 'item-salary-difference'").pluck().get(), "salary_difference");
  assert.deepEqual(db.prepare("SELECT DISTINCT annual_leave_days AS days, date_of_birth AS born FROM employees").all(), [{ days: 30, born: null }]);
  // March 2024, 17 of 31 days: 2,742.21 and 548.39, less 25.00.
  assert.deepEqual(getPayrollMonth(c, u, "2024-03").rows.filter((row) => row.employeeId === "whole").map((row) => row.netMinor), [274_221 + 54_839 - 2_500]);

  // A joining date that is no date would stop every list: it moves to the notes.
  assert.deepEqual(db.prepare("SELECT joining_date AS joined, notes FROM employees WHERE id = 'typed'").get(), { joined: null, notes: "Joining date: 15/03/2024" });

  const dump = () => JSON.stringify(["employees", "employee_salaries", "employee_salary_items", "payslip_items"].map((table) => db.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
  const once = dump();
  db.transaction(() => migrateDatedSalaries(db))();
  assert.equal(dump(), once, "running it again changes nothing");
  assert.deepEqual(db.pragma("foreign_key_check"), []);
});
