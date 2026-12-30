import assert from "node:assert/strict";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import path from "node:path";
import test from "node:test";

// v98 on a business that has paid people: the ledger and every payslip stay as
// they are, amounts of overtime typed before stay amounts, leave keeps its
// days, and running it again changes nothing.

Object.assign(process.env, { ERP_DATA_DIR: mkdtempSync(path.join(tmpdir(), "modern-erp-finish-employees-")), BETTER_AUTH_SECRET: "finish-employees-test-secret", NODE_ENV: "test" });

const { seedDemoData } = await import("../../src/core/db/seed");
const { createBusiness } = await import("../../src/core/businesses/business-service");
const { getBusinessDb } = await import("../../src/core/db/business");
const { reconcileBusinessDatabase } = await import("../../src/core/db/reconciliation");
const { finishEmployees, migrateBusinessDatabase } = await import("../../src/core/db/business-migrations");
const { saveEmployee } = await import("../../src/modules/payroll/services/employee-service");
const { saveLeave } = await import("../../src/modules/payroll/services/leave-service");
const { getPayrollMonth, saveEntries, savePayrollMonth } = await import("../../src/modules/payroll/services/payroll-month-service");
const { readPayslipItems } = await import("../../src/modules/payroll/services/payslip-item-service");

const { admin } = await seedDemoData();
const u = admin.id;
const b = createBusiness({ name: "Paid people LLC", country: "United Arab Emirates", currency: "AED", financialYearStartMonth: 1 }, u).id;
const { sqlite } = getBusinessDb(b, u);
const OVERTIME = "item-overtime-pay", DAY = 1_000_000;

const [ann, ben] = ["Ann", "Ben"].map((name) => saveEmployee(b, u, { name, joiningDate: "2025-01-01", payItems: [{ itemId: "item-basic-salary", amountMinor: 500_000 }] } as never));
const type = (period: string, employeeId: string, amountMinor: number) => saveEntries(b, u, { period, rows: [{ employeeId, items: { [OVERTIME]: { amountMinor } }, unpaidDaysMicros: 2 * DAY }] });
const net = (period: string, id: string) => getPayrollMonth(b, u, period).rows.find((row) => row.employeeId === id)!.netMinor;
for (const id of [ann, ben]) type("2026-01", id, 15_625);
savePayrollMonth(b, u, { period: "2026-01", date: "2026-01-31", rows: [ann, ben].map((employeeId) => ({ employeeId, netMinor: net("2026-01", employeeId) })) });
type("2026-02", ann, 80_000);
for (const [kind, from, to, days] of [["annual", "2026-03-01", "2026-03-05", 5], ["sick", "2026-04-01", "2026-04-02", 2], ["other", "2026-05-01", "2026-05-01", 1], ["balance", "2026-01-01", "2026-01-01", 12]] as const) saveLeave(b, u, { employeeId: ann, type: kind, fromDate: from, toDate: to, daysMicros: days * DAY });

/** What v98 added taken away again. */
sqlite.pragma("foreign_keys = OFF");
sqlite.exec(`
  ALTER TABLE employee_leave RENAME TO employee_leave_now;
  CREATE TABLE employee_leave (id TEXT PRIMARY KEY NOT NULL, employee_id TEXT NOT NULL REFERENCES employees(id) ON DELETE CASCADE, type TEXT NOT NULL CHECK (type IN ('annual', 'sick', 'unpaid', 'other', 'balance')),
    from_date TEXT NOT NULL, to_date TEXT NOT NULL, days_micros INTEGER NOT NULL, notes TEXT, created_by TEXT NOT NULL, created_at TEXT NOT NULL, updated_at TEXT NOT NULL);
  INSERT INTO employee_leave SELECT * FROM employee_leave_now;
  DROP TABLE employee_leave_now;
  DELETE FROM payslip_items WHERE id IN ('item-overtime-night', 'item-overtime-rest-day');
  UPDATE payslip_items SET name = 'Overtime Pay', position = 4 WHERE id = '${OVERTIME}';
  UPDATE payslip_items SET is_active = 0 WHERE id = '${OVERTIME}';
  UPDATE payslip_items SET position = position - 2 WHERE type = 'earnings' AND position > 6;
  ALTER TABLE payslip_items DROP COLUMN rate_basis_points;
  ALTER TABLE employee_salaries DROP COLUMN take_back;
  DELETE FROM schema_migrations WHERE version >= 98;
`);
sqlite.pragma("foreign_keys = ON");
const books = () => JSON.stringify(["journal_entries", "journal_lines", "payslips", "payslip_lines", "payroll_entries", "employee_leave", "employees"].map((table) => sqlite.prepare(`SELECT * FROM ${table} ORDER BY 1`).all()));
const order = () => sqlite.prepare("SELECT id FROM payslip_items WHERE type = 'earnings' ORDER BY position, name COLLATE NOCASE").pluck().all() as string[];
const [before, orderBefore] = [books(), order()];
migrateBusinessDatabase(sqlite, b);

test("the ledger, the payslips, what was typed and the leave are identical", () => {
  assert.equal(books(), before);
  assert.deepEqual(sqlite.pragma("foreign_key_check"), []);
  assert.ok(Object.values(reconcileBusinessDatabase(sqlite)).every((count) => count === 0));
  // 5,000.00 and the 800.00 typed, less two of thirty days.
  assert.equal(net("2026-02", ann), 500_000 + 80_000 - 33_333);
});

test("overtime has its rate, and its two new kinds stand after it, switched off as it was", () => {
  const items = readPayslipItems(sqlite).filter((item) => item.kind === "overtime");
  assert.deepEqual(items.map((item) => [item.name, item.rateBasisPoints, item.isVariable, item.isActive]), [["Overtime", 12_500, true, false], ["Night Overtime", 15_000, true, false], ["Rest Day / Holiday Overtime", 15_000, true, false]]);
  assert.equal(new Set(items.map((item) => item.accountId)).size, 1);
  assert.deepEqual(order().filter((id) => !id.startsWith("item-overtime-") || id === OVERTIME), orderBefore, "the others keep their order");
});

test("the new kinds of leave can be saved, others can't, and once more changes nothing", () => {
  saveLeave(b, u, { employeeId: ben, type: "maternity", fromDate: "2026-06-01", toDate: "2026-07-30", daysMicros: 60 * DAY });
  assert.throws(() => sqlite.prepare("UPDATE employee_leave SET type = 'holiday'").run(), /CHECK constraint/);
  assert.deepEqual(sqlite.prepare("SELECT DISTINCT take_back FROM employee_salaries").pluck().all(), [0]);
  const dump = () => books() + JSON.stringify([sqlite.prepare("SELECT * FROM payslip_items ORDER BY id").all(), sqlite.prepare("SELECT * FROM employee_salaries ORDER BY id").all()]);
  const once = dump();
  sqlite.transaction(() => finishEmployees(sqlite))();
  assert.equal(dump(), once);
});
