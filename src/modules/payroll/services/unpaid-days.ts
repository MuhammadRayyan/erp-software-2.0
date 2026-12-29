import type Database from "better-sqlite3";
import { getBusinessTodayIso } from "@/core/format";
import { employedDays } from "../payroll-periods";
import { recordedUnpaidLeave } from "./leave-service";

/**
 * Days of unpaid leave are no service (Labour Law, Article 51(4)), so gratuity
 * is worked out without them. Everything that shows or books gratuity counts
 * them here, each month once: what is recorded, or was typed for the month.
 */

const DAY = 1_000_000;

/** Whether a payslip line holds days of unpaid leave, taken off or given back. The days on any other line (unused leave paid out) are none. */
export const holdsUnpaidDays = (line: { itemKind: string | null; correctsPeriod?: string | null }) => line.itemKind === "unpaid_leave" || line.itemKind === "salary_difference" || Boolean(line.correctsPeriod);

/**
 * The days of unpaid leave that count in a month already posted, now that
 * `recordedNow` are recorded and `employed` days of it were worked. Days typed
 * for the month stand: only what was recorded, or taken out again, since then
 * changes them. Days without dates may all have been after a last day that
 * moved forward, or none of them, which leaves a range.
 */
export function countedLeave(month: { takenMicros: number; leaveMicros: number | null; days: number }, recordedNow: number, employed: number) {
  const { takenMicros: taken, leaveMicros: recordedThen, days } = month;
  const unpaidMicros = recordedThen === null ? taken
    : recordedNow >= recordedThen ? taken + Math.max(0, recordedNow - Math.max(recordedThen, taken)) : taken - Math.max(0, Math.min(recordedThen, taken) - recordedNow);
  if (employed === days && unpaidMicros === taken) return { unchanged: true, fewest: taken, most: taken };
  const undated = Math.min(Math.max(0, taken - (recordedThen ?? 0)), Math.max(0, days - employed) * DAY);
  const clamp = (micros: number) => Math.min(Math.max(0, micros), employed * DAY);
  return { unchanged: false, fewest: clamp(unpaidMicros - undated), most: clamp(unpaidMicros) };
}

type MonthRow = {
  employeeId: string;
  period: string;
  /** A payslip with the month's salary is posted; otherwise the month is still open. */
  isPosted: number;
  isDrafted: number;
  paidDays: number | null;
  leaveMicros: number | null;
  /** Days taken off for the month itself, not for one before it. */
  postedMicros: number;
  draftMicros: number;
};

/**
 * Days of unpaid leave since joining, up to a day (or the last working day of
 * who left before it), for everybody who has any. `leaving` stands in for the
 * leaving date of `employeeId`.
 */
export function unpaidDaysUntil(sqlite: Database.Database, day: string, { employeeId, leaving }: { employeeId?: string; leaving?: string } = {}): Map<string, number> {
  const params = { until: day.slice(0, 7), ...(employeeId ? { employee: employeeId } : {}) };
  const who = employeeId ? "AND p.employee_id = @employee" : "";
  const recorded = recordedUnpaidLeave(sqlite, { since: "0000-01", until: params.until, employeeId });
  const recordedMonths = recorded.employeeIds.flatMap((id) => recorded.periodsOf(id).map((period) => [id, period]));
  // Only the months that have any, on a payslip or recorded: they are few.
  const months = sqlite.prepare(`
    WITH own AS MATERIALIZED (
      SELECT l.payslip_id AS id, SUM(l.quantity_micros) AS micros FROM payslip_lines l INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'unpaid_leave' WHERE l.quantity_micros > 0 AND l.corrects_period IS NULL GROUP BY l.payslip_id
    ), some AS MATERIALIZED (
      SELECT p.employee_id, p.period FROM own INNER JOIN payslips p ON p.id = own.id WHERE p.document_status <> 'void' ${who}
      UNION SELECT value ->> 0, value ->> 1 FROM json_each(@recorded)
    )
    SELECT p.employee_id AS employeeId, p.period, MAX(p.document_status = 'posted' AND p.salary_minor > 0) AS isPosted, MAX(p.document_status = 'draft' AND p.salary_minor > 0) AS isDrafted,
      MAX(CASE WHEN p.document_status = 'posted' AND p.salary_minor > 0 THEN p.paid_days END) AS paidDays, MAX(CASE WHEN p.document_status = 'posted' AND p.salary_minor > 0 THEN p.leave_micros END) AS leaveMicros,
      COALESCE(SUM(CASE WHEN p.document_status = 'posted' THEN own.micros END), 0) AS postedMicros, COALESCE(SUM(CASE WHEN p.document_status = 'draft' THEN own.micros END), 0) AS draftMicros
    FROM some INNER JOIN payslips p ON p.employee_id = some.employee_id AND p.period = some.period AND p.document_status <> 'void' LEFT JOIN own ON own.id = p.id
    WHERE p.period <= @until GROUP BY p.employee_id, p.period
  `).all({ ...params, recorded: JSON.stringify(recordedMonths) }) as MonthRow[];
  const typed = sqlite.prepare(`
    SELECT x.employee_id AS employeeId, x.period, x.quantity_micros AS micros FROM payroll_entries x INNER JOIN payslip_items i ON i.id = x.item_id AND i.kind = 'unpaid_leave'
    WHERE x.period <= @until ${employeeId ? "AND x.employee_id = @employee" : ""}
  `).all(params) as { employeeId: string; period: string; micros: number | null }[];

  const byMonth = new Map(months.map((month) => [`${month.employeeId} ${month.period}`, month]));
  const typedFor = new Map(typed.map((entry) => [`${entry.employeeId} ${entry.period}`, entry.micros ?? 0]));
  const periodsOf = new Map<string, Set<string>>();
  const note = (id: string, period: string) => (periodsOf.get(id) ?? periodsOf.set(id, new Set()).get(id)!).add(period);
  for (const month of [...months, ...typed]) note(month.employeeId, month.period);
  for (const [id, period] of recordedMonths) note(id, period);
  const people = sqlite.prepare("SELECT id, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify([...periodsOf.keys()])) as { id: string; joiningDate: string | null; leavingDate: string | null }[];

  return new Map(people.flatMap(({ id, joiningDate, leavingDate }): [string, number][] => {
    const lastDay = leaving ?? (leavingDate && leavingDate < day ? leavingDate : day);
    let micros = 0;
    for (const period of periodsOf.get(id)!) {
      // Whoever is employed again starts afresh.
      if (period > lastDay.slice(0, 7) || (joiningDate && period < joiningDate.slice(0, 7))) continue;
      const [month, key] = [byMonth.get(`${id} ${period}`), `${id} ${period}`];
      // Days typed for a month stand while somebody works here: only a last working day may cut them, not the day it is asked on.
      const employed = employedDays(period, joiningDate, leaving ?? leavingDate);
      const soFar = employedDays(period, joiningDate, lastDay) * DAY;
      const recordedNow = recorded(id, period, lastDay);
      if (month?.isPosted) {
        const { fewest } = countedLeave({ takenMicros: month.postedMicros, leaveMicros: month.leaveMicros, days: month.paidDays ?? employedDays(period, joiningDate, leavingDate) }, recordedNow, employed);
        micros += Math.min(fewest, soFar);
        continue;
      }
      // Still open: a draft says its days, then what was typed, then what is recorded.
      const open = month?.isDrafted ? month.draftMicros : month?.postedMicros ? 0 : typedFor.get(key) ?? recordedNow;
      micros += Math.min((month?.postedMicros ?? 0) + open, soFar);
    }
    return micros > 0 ? [[id, micros / DAY]] : [];
  }));
}

/** The same for one person's settlement on a last working day. Today, of somebody who has none, is only the day it is asked on: the figure is the one of the lists. */
export const unpaidDaysOnLeaving = (sqlite: Database.Database, employee: { id: string; leavingDate: string | null }, lastDay: string) =>
  unpaidDaysUntil(sqlite, lastDay, { employeeId: employee.id, leaving: employee.leavingDate || lastDay !== getBusinessTodayIso() ? lastDay : undefined }).get(employee.id);
