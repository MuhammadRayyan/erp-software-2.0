import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { earnedLeaveMicros, leaveBalanceOf, leaveDaysBetween, outsideEmployment, type LeaveBalance, type LeaveEmployee, type LeavePaidOut } from "../leave-balance";
import { monthLeaveNote } from "../leave-rules";
import { LEAVE_TYPE_LABELS, leaveInputSchema, type LeaveInput, type LeaveType } from "../payroll-input";
import { periodEnd, periodStart, shiftPeriod } from "../payroll-periods";
import { groupByEmployee } from "./payroll-entries";

/**
 * Days away, entered by whoever keeps payroll: no requests, no approvals. The
 * salary goes on during paid leave, so only unpaid days reach a payslip; days
 * of a month already posted reach the next one (corrections.ts). What
 * is left of the annual leave is worked out: Labour Law, Article 29, gives 30
 * calendar days a year, and two a month between six and twelve months of
 * service; public holidays inside a leave count (checked 28 Dec 2026).
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

export type LeaveRow = { id: string; employeeId: string; type: LeaveType | "balance"; fromDate: string; toDate: string; daysMicros: number; notes: string | null };
const COLUMNS = "l.id, l.employee_id AS employeeId, l.type, l.from_date AS fromDate, l.to_date AS toDate, l.days_micros AS daysMicros, l.notes";

export { earnedLeaveMicros };
export type { LeaveBalance };

/** Days of annual leave paid out on posted payslips, per employee: since they joined, of someone employed again. */
function leavePaidOut(sqlite: Sqlite, employeeIds: readonly string[]) {
  return groupByEmployee((sqlite.prepare(`
    SELECT p.employee_id AS employeeId, COALESCE(p.last_day, p.date) AS date, l.quantity_micros AS micros, p.last_day IS NOT NULL AS isFinal FROM payslips p
    INNER JOIN employees e ON e.id = p.employee_id INNER JOIN payslip_lines l ON l.payslip_id = p.id AND l.quantity_micros > 0 INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'leave_salary'
    WHERE p.document_status = 'posted' AND p.employee_id IN (SELECT value FROM json_each(?)) AND COALESCE(p.last_day, p.date) >= COALESCE(e.joining_date, '')
  `).all(JSON.stringify(employeeIds)) as (Omit<LeavePaidOut, "isFinal"> & { employeeId: string; isFinal: number })[]).map((row): LeavePaidOut & { employeeId: string } => ({ ...row, isFinal: Boolean(row.isFinal) })));
}

/**
 * The annual leave left of each employee, in two queries. Someone who had worked
 * for over a year when they were entered here has no known balance until one
 * is entered: what they took before is not in the app. One entered for a day
 * still to come counts at once (leave-balance.ts).
 */
export function leaveBalances(sqlite: Sqlite, employees: readonly LeaveEmployee[], asOf = getBusinessTodayIso()): Map<string, LeaveBalance> {
  if (!employees.length) return new Map();
  const ids = employees.map((employee) => employee.id);
  const entries = groupByEmployee(sqlite.prepare(`SELECT ${COLUMNS} FROM employee_leave l WHERE l.type IN ('annual', 'balance', 'unpaid') AND l.employee_id IN (SELECT value FROM json_each(?)) ORDER BY l.from_date, l.rowid`)
    .all(JSON.stringify(ids)) as LeaveRow[]);
  const paidOut = leavePaidOut(sqlite, ids);
  return new Map(employees.flatMap((employee): [string, LeaveBalance][] => {
    const balance = leaveBalanceOf(employee, entries.get(employee.id) ?? [], paidOut.get(employee.id) ?? [], asOf);
    return balance ? [[employee.id, balance]] : [];
  }));
}

/** The first balance entered for a day after this one: it says nothing about the days before it. */
export const nextBalance = (sqlite: Sqlite, employeeId: string, day: string) =>
  (sqlite.prepare("SELECT from_date AS day, days_micros AS micros FROM employee_leave WHERE employee_id = ? AND type = 'balance' AND from_date > ? ORDER BY from_date LIMIT 1").get(employeeId, day) as { day: string; micros: number } | undefined) ?? null;

type UnpaidRow = LeaveRow & { joiningDate: string | null };

/** Days of a leave that fall in a month, while employed. */
function daysInside(row: UnpaidRow, period: string, lastDay: string | null) {
  const [first, last] = [periodStart(period), periodEnd(period)];
  return leaveDaysBetween(row, row.joiningDate && row.joiningDate > first ? row.joiningDate : first, lastDay && lastDay < last ? lastDay : last);
}

/** Unpaid leave recorded for a range of months, read once: days of one employee in one of them, up to their last day; and `periodsOf`, the months that have any. */
export function recordedUnpaidLeave(sqlite: Sqlite, { since, until, employeeId }: { since: string; until: string; employeeId?: string }) {
  const rows = groupByEmployee(sqlite.prepare(`
    SELECT ${COLUMNS}, e.joining_date AS joiningDate FROM employee_leave l INNER JOIN employees e ON e.id = l.employee_id
    WHERE l.type = 'unpaid' AND l.from_date <= @last AND l.to_date >= @first ${employeeId ? "AND l.employee_id = @employee" : ""}
  `).all({ last: periodEnd(until), first: periodStart(since), ...(employeeId ? { employee: employeeId } : {}) }) as UnpaidRow[]);
  const daysIn = (id: string, period: string, lastDay: string | null) => (rows.get(id) ?? []).reduce((days, row) => days + daysInside(row, period, lastDay), 0);
  const periodsOf = (id: string) => (rows.get(id) ?? []).flatMap((row) => {
    const periods: string[] = [];
    for (let period = row.fromDate.slice(0, 7); period <= until && period <= row.toDate.slice(0, 7); period = shiftPeriod(period, 1)) periods.push(period);
    return periods;
  });
  return Object.assign(daysIn, { periodsOf, employeeIds: [...rows.keys()] });
}

/** What the law says about the sick and maternity leave in a month's pay, read once: of one employee, null when it is all at full pay. */
export function leaveNotesOf(sqlite: Sqlite, period: string, employeeId?: string) {
  const rows = groupByEmployee(sqlite.prepare(`SELECT ${COLUMNS} FROM employee_leave l WHERE l.type IN ('sick', 'maternity') AND l.from_date <= @last AND l.to_date >= @first ${employeeId ? "AND l.employee_id = @employee" : ""}`)
    .all({ first: `${period.slice(0, 4)}-01-01`, last: periodEnd(period), ...(employeeId ? { employee: employeeId } : {}) }) as LeaveRow[]);
  return (id: string) => { const own = rows.get(id); return own ? monthLeaveNote(own, period) : null; };
}

/** Days of unpaid leave typed on a payslip, beyond those recorded here for its month. */
export type TypedLeave = { payslipId: string; number: string; period: string; daysMicros: number };
function typedLeave(sqlite: Sqlite, employeeId: string, rows: readonly LeaveRow[]): TypedLeave[] {
  const payslips = sqlite.prepare(`
    SELECT p.id AS payslipId, p.payslip_number AS number, p.period, SUM(l.quantity_micros) AS daysMicros, COALESCE(p.leave_micros, 0) AS recordedThen
    FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id AND l.corrects_period IS NULL AND l.quantity_micros > 0 INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'unpaid_leave'
    WHERE p.employee_id = ? AND p.document_status <> 'void' GROUP BY p.id
  `).all(employeeId) as (TypedLeave & { recordedThen: number })[];
  const recordedNow = (period: string) => rows.reduce((days, row) => (row.type === "unpaid" ? days + leaveDaysBetween(row, periodStart(period), periodEnd(period)) : days), 0);
  return payslips.map(({ recordedThen, ...row }) => ({ ...row, daysMicros: row.daysMicros - Math.max(recordedThen, recordedNow(row.period)) })).filter((row) => row.daysMicros > 0);
}

/** An employee's leave, newest first, with what is left of the annual leave. */
export function getEmployeeLeave(businessId: string, userId: string, employee: LeaveEmployee & { name: string }) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const { id, name, joiningDate, leavingDate, annualLeaveDays, createdAt } = employee;
  const rows = sqlite.prepare(`SELECT ${COLUMNS} FROM employee_leave l WHERE l.employee_id = ? ORDER BY l.from_date DESC, l.rowid DESC`).all(id) as LeaveRow[];
  return {
    rows, typed: typedLeave(sqlite, id, rows),
    balance: leaveBalances(sqlite, [employee]).get(id) ?? null,
    /** What the window that sets a balance works it out from. */
    employee: { id, name, joiningDate, leavingDate, annualLeaveDays, createdAt }, paidOut: leavePaidOut(sqlite, [id]).get(id) ?? [],
  };
}

const daysOf = (micros: number) => `${micros / 1_000_000} ${Math.abs(micros) === 1_000_000 ? "day" : "days"}`;
function log(businessId: string, userId: string, sqlite: Sqlite, employeeId: string, verb: string, leave: Pick<LeaveRow, "type" | "fromDate" | "daysMicros">) {
  const employee = sqlite.prepare("SELECT name, code FROM employees WHERE id = ?").get(employeeId) as { name: string; code: string | null };
  const what = leave.type === "balance" ? `a leave balance of ${daysOf(leave.daysMicros)} on` : `${LEAVE_TYPE_LABELS[leave.type].toLowerCase()} (${daysOf(leave.daysMicros)}) from`;
  recordActivity(businessId, { userId, action: "updated", entityType: "employee", entityId: employeeId, entityNumber: employee.code || employee.name, summary: `${verb} ${what} ${formatDate(leave.fromDate)} for "${employee.name}"`, sqlite });
}

type StoredLeave = Pick<LeaveRow, "type" | "fromDate" | "toDate" | "daysMicros" | "notes">;
export function saveLeave(businessId: string, userId: string, input: LeaveInput): string {
  assertSavePermission(businessId, userId, "payroll", input.id, "draft");
  const data = leaveInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const { employeeId } = data;
  const store = (leave: StoredLeave, id?: string) => {
    const now = new Date().toISOString();
    if (id) sqlite.prepare("UPDATE employee_leave SET type = ?, from_date = ?, to_date = ?, days_micros = ?, notes = ?, updated_at = ? WHERE id = ?").run(leave.type, leave.fromDate, leave.toDate, leave.daysMicros, leave.notes, now, id);
    const saved = id ?? randomUUID();
    if (!id) sqlite.prepare("INSERT INTO employee_leave (id, employee_id, type, from_date, to_date, days_micros, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(saved, employeeId, leave.type, leave.fromDate, leave.toDate, leave.daysMicros, leave.notes, userId, now, now);
    log(businessId, userId, sqlite, employeeId, id ? "Changed" : "Recorded", leave);
    return saved;
  };
  /** One balance a day: another one for the same day takes the place of the first. */
  const storeBalance = (fromDate: string, daysMicros: number, notes: string | null, id?: string) => {
    const same = sqlite.prepare("SELECT id FROM employee_leave WHERE employee_id = ? AND type = 'balance' AND from_date = ? AND id <> ? ORDER BY rowid DESC").pluck().all(employeeId, fromDate, id ?? "") as string[];
    if (same.length) assertMutationPermission(businessId, userId, "payroll", "edit");
    const kept = id ?? same.shift();
    for (const old of same) sqlite.prepare("DELETE FROM employee_leave WHERE id = ?").run(old);
    return store({ type: "balance", fromDate, toDate: fromDate, daysMicros, notes }, kept);
  };
  return sqlite.transaction(() => {
    const employee = sqlite.prepare("SELECT name, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id = ?").get(employeeId) as { name: string; joiningDate: string | null; leavingDate: string | null } | undefined;
    if (!employee) throw new Error("Employee not found.");
    const current = data.id ? sqlite.prepare("SELECT from_date AS fromDate, to_date AS toDate FROM employee_leave WHERE id = ? AND employee_id = ?").get(data.id, employeeId) as { fromDate: string; toDate: string } | undefined : undefined;
    if (data.id && !current) throw new Error("This leave no longer exists. Open the employee again.");
    const { type, fromDate, daysMicros, notes } = data;
    const toDate = type === "balance" ? fromDate : data.toDate;
    // Leave entered before the joining or leaving date was changed (somebody employed again) keeps its days.
    if (!(current?.fromDate === fromDate && current.toDate === toDate)) {
      const outside = outsideEmployment(employee, fromDate, toDate);
      if (outside.fromDate ?? outside.toDate) throw new Error(outside.fromDate ?? outside.toDate);
    }
    if (type === "balance") return storeBalance(fromDate, daysMicros, notes, data.id);
    const other = sqlite.prepare("SELECT from_date AS fromDate, to_date AS toDate FROM employee_leave WHERE employee_id = ? AND type <> 'balance' AND id <> ? AND from_date <= ? AND to_date >= ? LIMIT 1")
      .get(employeeId, data.id ?? "", toDate, fromDate) as { fromDate: string; toDate: string } | undefined;
    if (other) throw new Error(`There is already leave from ${formatDate(other.fromDate)} to ${formatDate(other.toDate)}. Change that one, or choose other days.`);
    if (type === "annual" && data.leftBeforeMicros != null) storeBalance(fromDate, data.leftBeforeMicros, null);
    return store({ type, fromDate, toDate, daysMicros, notes }, data.id);
  }).immediate();
}

export function deleteLeave(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const leave = sqlite.prepare(`SELECT ${COLUMNS} FROM employee_leave l WHERE l.id = ?`).get(id) as LeaveRow | undefined;
    if (!leave) throw new Error("This leave no longer exists.");
    sqlite.prepare("DELETE FROM employee_leave WHERE id = ?").run(id);
    log(businessId, userId, sqlite, leave.employeeId, "Deleted", leave);
  }).immediate();
}
