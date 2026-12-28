import { randomUUID } from "node:crypto";
import { addDaysIso } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { LEAVE_TYPE_LABELS, leaveInputSchema, type LeaveInput, type LeaveType } from "../payroll-input";
import { periodEnd, periodStart, shiftPeriod } from "../payroll-periods";
import { groupByEmployee } from "./payroll-entries";

/**
 * Days away, entered by whoever keeps payroll: no requests, no approvals. The
 * salary goes on during paid leave, so only unpaid days reach a payslip. What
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

type UnpaidRow = LeaveRow & { updatedAt: string; joiningDate: string | null; leavingDate: string | null };

/** Days of a leave that fall in a month, while employed. A leave over the end of a month fills the days before it first, up to the days entered. */
function daysInside(row: UnpaidRow, period: string, lastDay?: string) {
  const day = (...dates: (string | null | undefined)[]) => dates.filter((date): date is string => Boolean(date)).sort();
  const start = day(row.fromDate, row.joiningDate).at(-1)!;
  const from = day(start, periodStart(period)).at(-1)!;
  const until = day(row.toDate, periodEnd(period), lastDay ?? row.leavingDate)[0];
  if (from > until) return 0;
  const left = row.daysMicros - daysBetween(row.fromDate, from) * 1_000_000;
  return Math.max(0, Math.min(left, (daysBetween(from, until) + 1) * 1_000_000));
}

/**
 * Days of unpaid leave each employee's payslip for a month takes off: the
 * recorded days of that month, and those of posted months that were recorded
 * after the payslip was posted (`lateMicros`). Late days are worked out from
 * the days recorded less the days taken off since, so they come off once.
 * `lastDay` stands in for the leaving date on a final payslip.
 */
export function unpaidLeaveByEmployee(sqlite: Sqlite, period: string, options: { employeeId?: string; lastDay?: string } = {}): Map<string, { micros: number; lateMicros: number }> {
  const since = shiftPeriod(period, -12);
  const one = options.employeeId ? "AND l.employee_id = @employee" : "";
  const params = { last: periodEnd(period), since: periodStart(since), ...(options.employeeId ? { employee: options.employeeId } : {}) };
  const rows = groupByEmployee(sqlite.prepare(`
    SELECT ${COLUMNS}, l.updated_at AS updatedAt, e.joining_date AS joiningDate, e.leaving_date AS leavingDate
    FROM employee_leave l INNER JOIN employees e ON e.id = l.employee_id WHERE l.type = 'unpaid' AND l.from_date <= @last AND l.to_date >= @since ${one}
  `).all(params) as UnpaidRow[]);
  if (!rows.size) return new Map();
  const posted = groupByEmployee(sqlite.prepare(`
    SELECT p.employee_id AS employeeId, p.period, MIN(COALESCE(p.posted_at, p.created_at)) AS postedAt, COALESCE(SUM(CASE WHEN i.kind = 'unpaid_leave' THEN l.quantity_micros END), 0) AS takenMicros,
      EXISTS (SELECT 1 FROM payroll_entries x INNER JOIN payslip_items y ON y.id = x.item_id AND y.kind = 'unpaid_leave' WHERE x.employee_id = p.employee_id AND x.period = p.period) AS typed
    FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id LEFT JOIN payslip_items i ON i.id = l.item_id
    WHERE p.document_status = 'posted' AND p.period >= @from AND p.period < @before AND p.employee_id IN (SELECT value FROM json_each(@ids)) GROUP BY p.employee_id, p.period HAVING MAX(p.salary_minor) > 0 ORDER BY p.period
  `).all({ from: since, before: period, ids: JSON.stringify([...rows.keys()]) }) as { employeeId: string; period: string; postedAt: string; takenMicros: number; typed: number }[]);
  return new Map([...rows].map(([id, own]) => {
    const sum = (list: readonly UnpaidRow[], month: string) => list.reduce((days, row) => days + daysInside(row, month, options.lastDay), 0);
    let late: number | null = null;
    for (const month of posted.get(id) ?? []) {
      const [after, before] = [sum(own.filter((row) => row.updatedAt > month.postedAt), month.period), sum(own.filter((row) => row.updatedAt <= month.postedAt), month.period)];
      if (late === null && !after) continue;
      // Fewer days typed for the month than recorded were meant that way; more were days of an earlier month.
      late = (late ?? 0) + after + (month.typed ? Math.min(0, before - month.takenMicros) : before - month.takenMicros);
    }
    return [id, { micros: sum(own, period), lateMicros: Math.max(0, late ?? 0) }];
  }));
}

/** Unpaid days, of months whose payslip is not posted yet, up to the last working day. */
export function unpaidDaysToCome(sqlite: Sqlite, employeeId: string, lastDay: string) {
  const period = lastDay.slice(0, 7);
  const months = Array.from({ length: 12 }, (_, index) => shiftPeriod(period, -index));
  const done = new Set(sqlite.prepare("SELECT period FROM payslips WHERE employee_id = ? AND document_status = 'posted' AND salary_minor > 0").pluck().all(employeeId) as string[]);
  const of = (month: string) => unpaidLeaveByEmployee(sqlite, month, { employeeId, lastDay }).get(employeeId);
  return months.reduce((days, month) => (done.has(month) ? days : days + (of(month)?.micros ?? 0)), of(shiftPeriod(period, 1))?.lateMicros ?? 0);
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
    // `updated_at` says when the days changed: a corrected note does not make them late (unpaidLeaveByEmployee).
    if (data.id) sqlite.prepare("UPDATE employee_leave SET updated_at = CASE WHEN type = @type AND from_date = @from AND to_date = @to AND days_micros = @days THEN updated_at ELSE @now END, type = @type, from_date = @from, to_date = @to, days_micros = @days, notes = @notes WHERE id = @id")
      .run({ type: data.type, from: data.fromDate, to: toDate, days: data.daysMicros, notes: data.notes, now, id });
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
