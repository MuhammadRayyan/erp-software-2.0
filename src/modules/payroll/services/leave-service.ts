import { randomUUID } from "node:crypto";
import { addDaysIso } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { LEAVE_TYPE_LABELS, leaveInputSchema, type LeaveInput, type LeaveType } from "../payroll-input";
import { periodEnd, periodStart } from "../payroll-periods";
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

const daysBetween = (from: string, to: string) => Math.round((Date.parse(to) - Date.parse(from)) / 86_400_000);
const addMonths = (date: string, months: number) => {
  const [year, month, day] = date.split("-").map(Number);
  const last = new Date(Date.UTC(year, month - 1 + months + 1, 0)).getUTCDate();
  return new Date(Date.UTC(year, month - 1 + months, Math.min(day, last))).toISOString().slice(0, 10);
};

/** Annual leave earned from joining up to and including a day, in millionths of a day. */
export function earnedLeaveMicros(joined: string, until: string, daysAYear: number) {
  const yearDone = addMonths(joined, 12);
  // Two days a month from the sixth month on (of 30 a year), then the whole first year at its end.
  if (until < addDaysIso(yearDone, -1)) {
    let months = 0;
    while (addDaysIso(addMonths(joined, months + 1), -1) <= until) months += 1;
    return months < 6 ? 0 : Math.round((months * 2 * daysAYear * 1_000_000) / 30);
  }
  return daysAYear * 1_000_000 + perDay(daysBetween(yearDone, until) + 1, daysAYear);
}
const perDay = (days: number, daysAYear: number) => Math.round((days * daysAYear * 1_000_000) / 365);

export type LeaveBalance = {
  /** The day the balance counts from: joining, or the day a balance was entered for. */
  since: string;
  openingMicros: number;
  earnedMicros: number;
  takenMicros: number;
  /** Entered for days still to come. */
  bookedMicros: number;
  leftMicros: number;
};
type LeaveEmployee = { id: string; joiningDate: string | null; leavingDate: string | null; annualLeaveDays: number; createdAt: string };

/**
 * The annual leave left of each employee, in one query. Someone who had worked
 * for over a year when they were entered here has no known balance until one
 * is entered: what they took before is not in the app.
 */
export function leaveBalances(sqlite: Sqlite, employees: readonly LeaveEmployee[], asOf = getBusinessTodayIso()): Map<string, LeaveBalance> {
  const rows = employees.length === 0 ? [] : sqlite.prepare(`SELECT ${COLUMNS} FROM employee_leave l WHERE l.type IN ('annual', 'balance') AND l.employee_id IN (SELECT value FROM json_each(?)) ORDER BY l.from_date, l.rowid`)
    .all(JSON.stringify(employees.map((employee) => employee.id))) as LeaveRow[];
  const byEmployee = groupByEmployee(rows);
  return new Map(employees.flatMap((employee): [string, LeaveBalance][] => {
    const own = byEmployee.get(employee.id) ?? [];
    const until = employee.leavingDate && employee.leavingDate < asOf ? employee.leavingDate : asOf;
    const opening = own.findLast((row) => row.type === "balance" && row.fromDate <= until);
    const joined = employee.joiningDate;
    const known = [until, own.find((row) => row.type === "annual")?.fromDate, employee.createdAt.slice(0, 10)].some((date) => date && joined && date < addMonths(joined, 12));
    if (!opening && (!joined || joined > until || !known)) return [];
    const since = opening?.fromDate ?? joined!;
    // A balance holds what was earned up to its day, and none of the leave from that day on.
    const earnedMicros = !joined || joined > since ? perDay(daysBetween(since, until), employee.annualLeaveDays)
      : earnedLeaveMicros(joined, until, employee.annualLeaveDays) - (opening ? earnedLeaveMicros(joined, since, employee.annualLeaveDays) : 0);
    // Leave entered for days after they left is not taken any more.
    const taken = own.filter((row) => row.type === "annual" && row.fromDate >= since && !(employee.leavingDate && row.fromDate > employee.leavingDate));
    const sum = (matches: (row: LeaveRow) => boolean) => taken.reduce((total, row) => (matches(row) ? total + row.daysMicros : total), 0);
    const [takenMicros, bookedMicros] = [sum((row) => row.fromDate <= asOf), sum((row) => row.fromDate > asOf)];
    const openingMicros = opening?.daysMicros ?? 0;
    return [[employee.id, { since, openingMicros, earnedMicros, takenMicros, bookedMicros, leftMicros: openingMicros + earnedMicros - takenMicros - bookedMicros }]];
  }));
}

type UnpaidRow = LeaveRow & { joiningDate: string | null };

/** Days of a leave that fall in a month, while employed. A leave over the end of a month fills the days before it first, up to the days entered. */
function daysInside(row: UnpaidRow, period: string, lastDay: string | null) {
  const day = (...dates: (string | null)[]) => dates.filter((date): date is string => Boolean(date)).sort();
  const start = day(row.fromDate, row.joiningDate).at(-1)!;
  const from = day(start, periodStart(period)).at(-1)!;
  const until = day(row.toDate, periodEnd(period), lastDay)[0];
  if (from > until) return 0;
  const left = row.daysMicros - daysBetween(row.fromDate, from) * 1_000_000;
  return Math.max(0, Math.min(left, (daysBetween(from, until) + 1) * 1_000_000));
}

/** Unpaid leave recorded for a range of months, read once: days of one employee in one of them, up to their last day. */
export function recordedUnpaidLeave(sqlite: Sqlite, { since, until, employeeId }: { since: string; until: string; employeeId?: string }) {
  const rows = groupByEmployee(sqlite.prepare(`
    SELECT ${COLUMNS}, e.joining_date AS joiningDate FROM employee_leave l INNER JOIN employees e ON e.id = l.employee_id
    WHERE l.type = 'unpaid' AND l.from_date <= @last AND l.to_date >= @first ${employeeId ? "AND l.employee_id = @employee" : ""}
  `).all({ last: periodEnd(until), first: periodStart(since), ...(employeeId ? { employee: employeeId } : {}) }) as UnpaidRow[]);
  return (id: string, period: string, lastDay: string | null) => (rows.get(id) ?? []).reduce((days, row) => days + daysInside(row, period, lastDay), 0);
}

/** An employee's leave, newest first, with what is left of the annual leave. */
export function getEmployeeLeave(businessId: string, userId: string, employee: LeaveEmployee) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  return {
    rows: sqlite.prepare(`SELECT ${COLUMNS} FROM employee_leave l WHERE l.employee_id = ? ORDER BY l.from_date DESC, l.rowid DESC`).all(employee.id) as LeaveRow[],
    balance: leaveBalances(sqlite, [employee]).get(employee.id) ?? null,
  };
}

const daysOf = (micros: number) => `${micros / 1_000_000} ${Math.abs(micros) === 1_000_000 ? "day" : "days"}`;
function log(businessId: string, userId: string, sqlite: Sqlite, employeeId: string, verb: string, leave: Pick<LeaveRow, "type" | "fromDate" | "daysMicros">) {
  const employee = sqlite.prepare("SELECT name, code FROM employees WHERE id = ?").get(employeeId) as { name: string; code: string | null };
  const what = leave.type === "balance" ? `a leave balance of ${daysOf(leave.daysMicros)} on` : `${LEAVE_TYPE_LABELS[leave.type].toLowerCase()} (${daysOf(leave.daysMicros)}) from`;
  recordActivity(businessId, { userId, action: "updated", entityType: "employee", entityId: employeeId, entityNumber: employee.code || employee.name, summary: `${verb} ${what} ${formatDate(leave.fromDate)} for "${employee.name}"`, sqlite });
}

export function saveLeave(businessId: string, userId: string, input: LeaveInput): string {
  assertSavePermission(businessId, userId, "payroll", input.id, "draft");
  const data = leaveInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = data.id ?? randomUUID();
  const toDate = data.type === "balance" ? data.fromDate : data.toDate;
  sqlite.transaction(() => {
    if (!sqlite.prepare("SELECT 1 FROM employees WHERE id = ?").get(data.employeeId)) throw new Error("Employee not found.");
    if (data.id && !sqlite.prepare("SELECT 1 FROM employee_leave WHERE id = ? AND employee_id = ?").get(id, data.employeeId)) throw new Error("This leave no longer exists. Open the employee again.");
    const other = data.type === "balance" ? undefined : sqlite.prepare("SELECT from_date AS fromDate, to_date AS toDate FROM employee_leave WHERE employee_id = ? AND type <> 'balance' AND id <> ? AND from_date <= ? AND to_date >= ? LIMIT 1")
      .get(data.employeeId, id, toDate, data.fromDate) as { fromDate: string; toDate: string } | undefined;
    if (other) throw new Error(`There is already leave from ${formatDate(other.fromDate)} to ${formatDate(other.toDate)}. Change that one, or choose other days.`);
    const now = new Date().toISOString();
    if (data.id) sqlite.prepare("UPDATE employee_leave SET type = ?, from_date = ?, to_date = ?, days_micros = ?, notes = ?, updated_at = ? WHERE id = ?").run(data.type, data.fromDate, toDate, data.daysMicros, data.notes, now, id);
    else sqlite.prepare("INSERT INTO employee_leave (id, employee_id, type, from_date, to_date, days_micros, notes, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, data.employeeId, data.type, data.fromDate, toDate, data.daysMicros, data.notes, userId, now, now);
    log(businessId, userId, sqlite, data.employeeId, data.id ? "Changed" : "Recorded", data);
  }).immediate();
  return id;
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
