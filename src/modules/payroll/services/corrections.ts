import type { getBusinessDb } from "@/core/db/business";
import { addMinor, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { daysInPeriod, employedDays, periodLabel, shiftPeriod } from "../payroll-periods";
import { unpaidLeaveMinor } from "../payroll-rules";
import { NEXT_PAYSLIP } from "../payroll-text";
import { recordedUnpaidLeave } from "./leave-service";
import { basicOf, type MonthCorrection } from "./pay-lines";
import { groupByEmployee } from "./payroll-entries";
import { closedHolds, type VoidHold } from "./payroll-lock";
import { payslipPaidSql } from "./payroll-sql";
import { earned, readSalaries, salaryFor, type Salary } from "./salary-records";
import { countedLeave } from "./unpaid-days";

/**
 * What the next payslip makes up for.
 *
 * A payslip keeps what its salary was made from: the monthly salary, the days
 * employed and the unpaid leave recorded for the month. When one of these
 * changes after it is posted, the month is worked out again, compared with
 * what it was made from, and the difference goes on the next payslip:
 *  - a raise entered for months already paid, when it asks for its difference:
 *    one line for all of them.
 *  - a lower salary entered for months already paid, when it is to be taken
 *    back (`takeBack`): by itself it never is.
 *  - leave or a first or last day that changed: a line for each month, which
 *    names the month it corrects (payslip_lines.corrects_period).
 * Nothing of it is stored before a payslip has it, so correcting or deleting
 * the raise or the leave, voiding a payslip, or making months in another order
 * always comes out at what the records say.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];
const DAY = 1_000_000;

/** What raises asking for it still make up, in total and in words. */
export type SalaryDifference = { amountMinor: number; label: string };
export type Corrections = {
  difference: SalaryDifference & {
    /** A later payslip already made up for the month that is being made again. */
    overpaidMinor: number;
  };
  earlier: MonthCorrection[];
  /** Days of unpaid leave that count otherwise than the posted payslips say. */
  unpaidMicros: number;
};

type Person = { id: string; joiningDate: string | null; leavingDate: string | null };
/** A month whose salary is posted. */
type PostedMonth = {
  employeeId: string;
  period: string;
  salaryMinor: number;
  /** Null on a payslip from before this was kept. */
  paidDays: number | null;
  leaveMicros: number | null;
  /** Unpaid leave the payslip took off. */
  takenMicros: number;
  takenMinor: number;
};
type SalaryLine = { employeeId: string; period: string; itemId: string | null; kind: string | null; /** Not every month the same: no part of a salary. */ isVariable: number; amountMinor: number };
type Corrected = { employeeId: string; period: string; amountMinor: number; micros: number };
type Sources = {
  months: readonly PostedMonth[];
  lines: readonly SalaryLine[];
  corrected: readonly Corrected[];
  differences: readonly { period: string; amountMinor: number }[];
  /** Days of unpaid leave recorded in a month, up to a last day. */
  recorded: (period: string, lastDay: string | null) => number;
  /** For a final payslip: later months whose salary was paid out. Not worked, so it takes that back too; one still unpaid is voided instead. */
  paidLater?: ReadonlySet<string>;
};
export type CorrectionOptions = {
  employeeId?: string;
  /** Only these, where it is about a few. */
  employeeIds?: readonly string[];
  /** Left out, because it is the payslip being made. */
  exceptPayslipId?: string;
  /** A final payslip: the last working day stands in for the leaving date, and its own month, when posted already, is corrected too. */
  lastDay?: string;
  /** Months further back than the usual twelve. */
  since?: string;
};

/**
 * How far back of the usual twelve months somebody's corrections go: to a salary
 * that is taken back, and to a month the payslips of the last twelve were still
 * taking back in parts.
 */
function readReach(sqlite: Sqlite, since: string, employeeId?: string) {
  const who = employeeId ? "AND employee_id = @employee" : "";
  return new Map((sqlite.prepare(`
    SELECT employee_id AS id, MIN(period) AS period FROM (
      SELECT employee_id, from_period AS period FROM employee_salaries WHERE take_back = 1 ${who}
      UNION ALL SELECT p.employee_id, l.corrects_period FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id WHERE l.corrects_period < @since AND p.period >= @since AND p.document_status <> 'void' ${who.replace("employee_id", "p.employee_id")}
    ) GROUP BY employee_id HAVING MIN(period) < @since
  `).all({ since, ...(employeeId ? { employee: employeeId } : {}) }) as { id: string; period: string }[]).map((row) => [row.id, row.period]));
}

function readSources(sqlite: Sqlite, period: string, { employeeId, employeeIds, exceptPayslipId = "" }: CorrectionOptions, since: string, reach: ReadonlyMap<string, string> = new Map()) {
  const params = { except: exceptPayslipId, since, until: period, reach: JSON.stringify([...reach]), ...(employeeId ? { employee: employeeId } : employeeIds ? { employees: JSON.stringify(employeeIds) } : {}) };
  const who = employeeId ? "AND p.employee_id = @employee" : employeeIds ? "AND p.employee_id IN (SELECT value FROM json_each(@employees))" : "";
  // A raise can reach further back than the leave and the dates looked at, and so can what is taken back in parts.
  const window = "p.period <= @until AND (p.period >= @since OR p.period >= (SELECT MIN(s.from_period) FROM employee_salaries s WHERE s.employee_id = p.employee_id AND s.pay_difference = 1) OR p.period >= (SELECT r.value ->> 1 FROM json_each(@reach) r WHERE r.value ->> 0 = p.employee_id))";
  const months = sqlite.prepare(`
    SELECT p.employee_id AS employeeId, p.period, MAX(p.salary_minor) AS salaryMinor, MAX(CASE WHEN p.salary_minor > 0 THEN p.paid_days END) AS paidDays, MAX(CASE WHEN p.salary_minor > 0 THEN p.leave_micros END) AS leaveMicros,
      COALESCE(SUM(CASE WHEN i.kind = 'unpaid_leave' AND l.corrects_period IS NULL THEN l.quantity_micros END), 0) AS takenMicros, COALESCE(SUM(CASE WHEN i.kind = 'unpaid_leave' AND l.corrects_period IS NULL THEN l.amount_minor END), 0) AS takenMinor
    FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id LEFT JOIN payslip_items i ON i.id = l.item_id
    WHERE p.document_status = 'posted' AND p.id <> @except AND ${window} ${who} GROUP BY p.employee_id, p.period HAVING MAX(p.salary_minor) > 0 ORDER BY p.period
  `).all(params) as PostedMonth[];
  // What is on a draft is as good as paid: two payslips never offer the same money.
  const others = "p.document_status <> 'void' AND p.id <> @except";
  const corrected = sqlite.prepare(`
    SELECT p.employee_id AS employeeId, l.corrects_period AS period, SUM(CASE WHEN l.type = 'earnings' THEN l.amount_minor ELSE -l.amount_minor END) AS amountMinor, COALESCE(SUM(CASE WHEN l.type = 'deduction' THEN l.quantity_micros ELSE -l.quantity_micros END), 0) AS micros
    FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND ${others} WHERE l.corrects_period IS NOT NULL ${who} GROUP BY p.employee_id, l.corrects_period
  `).all(params) as Corrected[];
  const differences = sqlite.prepare(`
    SELECT p.employee_id AS employeeId, p.period, l.amount_minor AS amountMinor FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id AND l.corrects_period IS NULL INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'salary_difference'
    WHERE ${others} ${who} ORDER BY p.period
  `).all(params) as { employeeId: string; period: string; amountMinor: number }[];
  return { months, corrected, differences };
}

/** The salary lines of posted months: only for the few people whose raise or dates make them matter. */
const readSalaryLines = (sqlite: Sqlite, employeeIds: readonly string[], exceptPayslipId = "") => (employeeIds.length ? sqlite.prepare(`
  SELECT p.employee_id AS employeeId, p.period, l.item_id AS itemId, i.kind, COALESCE(i.is_variable, 0) AS isVariable, SUM(l.amount_minor) AS amountMinor
  FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id AND l.type = 'earnings' AND l.corrects_period IS NULL LEFT JOIN payslip_items i ON i.id = l.item_id
  WHERE p.document_status = 'posted' AND p.id <> ? AND p.employee_id IN (SELECT value FROM json_each(?)) GROUP BY p.employee_id, p.period, l.item_id
`).all(exceptPayslipId, JSON.stringify(employeeIds)) as SalaryLine[] : []);

/** A part of a monthly salary: the days of the month employed, less days of unpaid leave. */
function partOfMonth(monthlyMinor: number, period: string, days: number, unpaidMicros: number) {
  const all = daysInPeriod(period);
  const payMinor = days >= all ? monthlyMinor : roundMinorRatio(BigInt(monthlyMinor) * BigInt(days), BigInt(all));
  return payMinor - unpaidLeaveMinor({ monthlyMinor, payMinor, days }, unpaidMicros / DAY);
}

/** The monthly salary a posted month should have paid: the raise that asks for its difference, or less when the salary valid in the month is lower. */
function targetFor(salaries: readonly Salary[], period: string) {
  const asked = salaries.findLast((salary) => salary.payDifference && salary.fromPeriod <= period);
  return asked ? Math.min(earned(asked.items), earned(salaryFor(salaries, period)!.items)) : 0;
}

const labelOf = (months: readonly { period: string }[]) => {
  const [from, to] = [months[0]?.period, months.at(-1)?.period];
  return !from || !to ? "" : from === to ? periodLabel(from) : `${periodLabel(from)} to ${periodLabel(to)}`;
};

/** Posted months with overtime whose basic salary these salaries change: it is not worked out again. */
export function overtimeOnOldBasic(sqlite: Sqlite, employeeId: string, before: readonly Salary[], after: readonly Salary[]) {
  const months = sqlite.prepare(`
    SELECT DISTINCT p.period FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id AND l.amount_minor > 0 INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'overtime'
    WHERE p.employee_id = ? AND p.document_status = 'posted' ORDER BY p.period
  `).all(employeeId) as { period: string }[];
  const basic = (salaries: readonly Salary[], period: string) => basicOf(salaryFor(salaries, period)?.items ?? []);
  return labelOf(months.filter(({ period }) => basic(before, period) !== basic(after, period))) || null;
}

function correctionsOf(person: Person, salaries: readonly Salary[], sources: Sources, period: string, options: { lastDay?: string; since?: string; above?: string } = {}): Corrections & { above: SalaryDifference | null } {
  const { lastDay, since = "" } = options;
  // Whoever is employed again starts afresh.
  const joined = person.joiningDate?.slice(0, 7) ?? "";
  const months = sources.months.filter((month) => month.period >= joined && (lastDay ? month.period <= period || sources.paidLater?.has(month.period) : month.period < period));
  const normal = new Set(salaries.flatMap((salary) => salary.items.map((item) => item.itemId)));
  /** What the month's payslip paid as salary, before unpaid leave. A line without an item was written by hand or imported, and counts. */
  const paidFor = (month: PostedMonth) => addMinor(sources.lines.filter((line) => line.period === month.period && (!line.itemId || line.kind === "basic" || normal.has(line.itemId))).map((line) => line.amountMinor));

  const first = salaries.find((salary) => salary.payDifference)?.fromPeriod;
  const worked = months.map((month) => {
    const days = month.paidDays ?? employedDays(month.period, person.joiningDate, person.leavingDate);
    const target = first && month.period >= first && !(lastDay && month.period > lastDay.slice(0, 7)) ? targetFor(salaries, month.period) : 0;
    let made = month.salaryMinor;
    if (target > made && days > 0) {
      // Typed higher by hand already, before the raise was entered. Rounding alone, a unit on each line, says nothing.
      const paid = paidFor(month);
      if (paid > partOfMonth(made, month.period, days, 0) + 5) made = Math.max(made, roundMinorRatio(BigInt(paid) * BigInt(daysInPeriod(month.period)), BigInt(days)));
    }
    return { ...month, days, raise: Math.max(0, target - made), full: Math.max(made, target) };
  });

  // Raises: what the months fell short by, less the differences paid since.
  const short = worked.map((month) => ({ period: month.period, amountMinor: partOfMonth(month.raise, month.period, month.days, month.takenMicros) })).filter((month) => month.amountMinor > 0);
  const paidSince = first ? sources.differences.filter((line) => line.period >= first && line.period >= joined) : [];
  const left = addMinor(short.map((month) => month.amountMinor)) - addMinor(paidSince.map((line) => line.amountMinor));
  const difference = {
    amountMinor: Math.max(0, left),
    overpaidMinor: paidSince.some((line) => line.period > period) ? Math.max(0, -left) : 0,
    label: labelOf(short),
  };
  /** What a month was made for above the salary that is valid in it now, for days of it: never beyond what its payslip, perhaps corrected by hand, really paid. */
  const overOf = (month: PostedMonth, days: number, unpaid: number) => {
    const target = earned(salaryFor(salaries, month.period)?.items ?? []);
    // Also an allowance that is no part of any salary now.
    const paid = addMinor(sources.lines.filter((line) => line.period === month.period && !line.isVariable && (line.kind === null || line.kind === "basic")).map((line) => line.amountMinor));
    const paidDays = month.paidDays ?? employedDays(month.period, person.joiningDate, person.leavingDate);
    return month.salaryMinor <= target ? 0 : Math.min(partOfMonth(month.salaryMinor - target, month.period, days, unpaid), Math.max(0, paid - partOfMonth(target, month.period, paidDays, 0)));
  };
  // The other way round, for whoever is told before a salary is corrected: made for more than the salary now says, and differences paid beyond what was short.
  const touched = options.above === undefined ? [] : worked.filter((month) => month.period >= options.above! && month.days > 0);
  const made = touched.map((month) => ({ period: month.period, overMinor: overOf(month, month.days, month.takenMicros) }));
  /** A later payslip made up for the month, and by more than it was short. */
  const madeUp = (at: string) => left < 0 && at >= first! && paidSince.some((line) => line.period > at);
  const above = touched.length ? { amountMinor: addMinor(made.map((month) => month.overMinor)) - left, label: labelOf(made.filter((month) => month.overMinor > 0 || madeUp(month.period))) } : null;

  // Differences paid beyond what the months were short, once the raise was lowered to be taken back: they belong to the month that paid them last.
  const isTakenBack = (at: string) => salaryFor(salaries, at)?.takeBack === true;
  const payer = left < 0 && !difference.overpaidMinor ? worked.findLast((month) => paidSince.some((line) => line.period === month.period)) ?? worked.at(-1) : undefined;
  const beyond = payer && worked.some((month) => month.period >= first! && month.period <= payer.period && isTakenBack(month.period)) ? { period: payer.period, amountMinor: -left } : null;

  // Leave, dates and salaries taken back, month by month.
  const until = lastDay ?? person.leavingDate;
  let unpaidMicros = 0;
  const earlier: MonthCorrection[] = [];
  const add = (monthPeriod: string, timeMinor: number, days: { unpaidMicros: number; employed: number }, overMinor = 0) => {
    const owedMinor = timeMinor - overMinor;
    const done = sources.corrected.find((line) => line.period === monthPeriod);
    const amountMinor = owedMinor - (done?.amountMinor ?? 0);
    const micros = days.unpaidMicros - (done?.micros ?? 0);
    unpaidMicros += micros;
    if (!amountMinor) return;
    const reason = overMinor && !timeMinor && !micros && !days.employed ? (amountMinor < 0 ? "salary" as const : "other" as const) : days.employed === 0 ? (micros !== 0 && !overMinor && (micros > 0) === (amountMinor < 0) ? "leave" as const : "other" as const)
      : done || overMinor ? "other" as const
        : days.employed < 0 && amountMinor < 0 && micros <= 0 && until?.startsWith(monthPeriod) ? "after_last_day" as const : (days.employed > 0) === (amountMinor > 0) ? "days" as const : "other" as const;
    earlier.push({ period: monthPeriod, amountMinor, reason, micros: reason === "leave" ? Math.abs(micros) : reason === "days" ? Math.abs(days.employed) * DAY : null, lastDay: reason === "after_last_day" ? until : null });
  };
  for (const month of worked.filter((entry) => entry.period >= since)) {
    const { period: at, days, takenMicros: taken } = month;
    const now = employedDays(at, person.joiningDate, until);
    const { unchanged, fewest: few, most: many } = countedLeave(month, sources.recorded(at, until), now);
    const over = (days: number, unpaid: number) => (isTakenBack(at) ? overOf(month, days, unpaid) : 0) + (beyond?.period === at ? beyond.amountMinor : 0);
    if (unchanged) {
      add(at, 0, { unpaidMicros: 0, employed: 0 }, over(days, taken));
      continue;
    }
    const paid = partOfMonth(month.full, at, days, taken);
    const [most, least] = [few, many].map((micros) => partOfMonth(month.full, at, now, micros) - paid);
    const used = most < 0 ? few : least > 0 ? many : few;
    let owed = most < 0 ? most : Math.max(0, least);
    if (now !== days && owed) {
      // The payslip may have been corrected by hand for the days already: never beyond what it really paid.
      const gap = partOfMonth(month.full, at, now, used) - (paidFor(month) - month.takenMinor) - partOfMonth(month.raise, at, days, taken);
      owed = owed < 0 ? Math.min(0, Math.max(owed, gap)) : Math.max(0, Math.min(owed, gap));
    }
    add(at, owed, { unpaidMicros: used - taken, employed: now - days }, over(now, used));
  }
  // The month being made, when another payslip corrected it before (it was voided and is made again): that comes back here.
  if (period >= joined && !months.some((month) => month.period === period) && !sources.months.some((month) => month.period === period)) add(period, 0, { unpaidMicros: 0, employed: 0 });
  return { difference, earlier, unpaidMicros, above };
}

/** What a payslip of the month makes up for, per employee; those with nothing are left out. */
export function readCorrections(sqlite: Sqlite, period: string, options: CorrectionOptions = {}): Map<string, Corrections> {
  const since = options.since ?? shiftPeriod(period, -12);
  const reach = readReach(sqlite, since, options.employeeId);
  const paidLater = options.lastDay && options.employeeId ? new Set(sqlite.prepare(`SELECT p.period FROM payslips p WHERE p.employee_id = ? AND p.period > ? AND p.document_status = 'posted' AND p.salary_minor > 0 AND ${payslipPaidSql("p")} > 0`).pluck().all(options.employeeId, period) as string[]) : undefined;
  const { months, corrected, differences } = readSources(sqlite, paidLater?.size ? [...paidLater].sort().at(-1)! : period, options, since, reach);
  const ids = [...new Set([...months, ...corrected, ...differences].map((row) => row.employeeId))];
  if (!ids.length) return new Map();
  const people = sqlite.prepare("SELECT id, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify(ids)) as Person[];
  const salaries = readSalaries(sqlite, options.employeeId);
  const recorded = recordedUnpaidLeave(sqlite, { since: [since, ...reach.values()].sort()[0], until: period, employeeId: options.employeeId });
  const [monthsOf, correctedOf, differencesOf] = [groupByEmployee(months), groupByEmployee(corrected), groupByEmployee(differences)];
  const moved = (person: Person) => (monthsOf.get(person.id) ?? []).some((month) => month.paidDays !== null && month.paidDays !== employedDays(month.period, person.joiningDate, options.lastDay ?? person.leavingDate));
  const matters = people.filter((person) => options.lastDay || moved(person) || salaries.get(person.id)?.some((salary) => salary.payDifference || salary.takeBack));
  const linesOf = groupByEmployee(readSalaryLines(sqlite, matters.map((person) => person.id), options.exceptPayslipId));
  return new Map(people.flatMap((person): [string, Corrections][] => {
    const result = correctionsOf(person, salaries.get(person.id) ?? [], {
      months: monthsOf.get(person.id) ?? [], lines: linesOf.get(person.id) ?? [], corrected: correctedOf.get(person.id) ?? [], differences: differencesOf.get(person.id) ?? [],
      recorded: (month, lastDay) => recorded(person.id, month, lastDay), paidLater,
    }, period, { lastDay: options.lastDay, since: reach.get(person.id) ?? since });
    return result.difference.amountMinor || result.difference.overpaidMinor || result.earlier.length || result.unpaidMicros ? [[person.id, result]] : [];
  }));
}

/** What saving a salary would mean for the months already posted: what they fell short by, or paid above it. */
export type PostedDifference = { difference: SalaryDifference | null; paidAbove: SalaryDifference | null };

/** The same for these salaries, once saved. `since`: the month of the one that is entered or corrected. */
export function previewDifference(sqlite: Sqlite, employeeId: string, salaries: readonly Salary[], since: string): PostedDifference {
  const { months, differences } = readSources(sqlite, "9999-12", { employeeId }, "0000-01");
  const person = sqlite.prepare("SELECT id, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id = ?").get(employeeId) as Person;
  const { difference, above } = correctionsOf(person, salaries, { months, lines: readSalaryLines(sqlite, [employeeId]), corrected: [], differences, recorded: () => 0 }, "9999-12", { since: "9999-12", above: since });
  const paidAbove = above && above.amountMinor > 0 ? above : null;
  return { difference: difference.amountMinor > 0 ? { amountMinor: difference.amountMinor, label: difference.label } : null, paidAbove };
}

/** A posted payslip that pays days after the last working day. */
export type PaidTooMuch = {
  payslipId: string;
  number: string;
  period: string;
  lastDay: string;
  /** Days it paid, and days of the month they were employed; 0 in a month after they left. */
  paidDays: number;
  days: number;
  amountMinor: number;
  /** The net pay it should have. */
  dueMinor: number;
  /** On a salary payment: corrected, not voided. */
  isPaid: boolean;
  /** Why it can't be voided now, when it is not paid. */
  voidHold: VoidHold | null;
};

/**
 * What posted payslips paid for days after the last working day, per employee
 * and oldest first, as the corrections above work it out: nothing is left once
 * the payslip was voided or put right, or another one took it back.
 */
export function readPaidTooMuch(sqlite: Sqlite, { employeeId, lastDay }: { employeeId?: string; lastDay?: string } = {}): Map<string, PaidTooMuch[]> {
  const rows = (sqlite.prepare(`
    SELECT * FROM (
      SELECT p.id AS payslipId, p.payslip_number AS number, p.employee_id AS employeeId, p.date, p.period, p.paid_days AS paidDays, p.net_amount_minor AS netMinor, e.joining_date AS joiningDate, COALESCE(@lastDay, e.leaving_date) AS lastDay,
        p.settled_minor > 0 OR EXISTS (SELECT 1 FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status <> 'void' WHERE l.payslip_id = p.id) AS isPaid
      FROM payslips p INNER JOIN employees e ON e.id = p.employee_id
      WHERE p.document_status = 'posted' AND p.salary_minor > 0 AND p.paid_days > 0 AND p.period >= COALESCE(substr(e.joining_date, 1, 7), '') ${employeeId ? "AND p.employee_id = @employee" : ""}
    ) WHERE lastDay IS NOT NULL AND period >= substr(lastDay, 1, 7) ORDER BY period
  `).all({ lastDay: lastDay ?? null, ...(employeeId ? { employee: employeeId } : {}) }) as (Omit<PaidTooMuch, "amountMinor" | "dueMinor" | "days" | "isPaid" | "voidHold"> & { employeeId: string; date: string; netMinor: number; joiningDate: string | null; isPaid: number })[])
    .map((row) => ({ ...row, days: employedDays(row.period, row.joiningDate, row.lastDay) })).filter((row) => row.paidDays > row.days);
  if (!rows.length) return new Map();
  const last = rows.at(-1)!.period;
  const corrections = readCorrections(sqlite, lastDay ? last : shiftPeriod(last, 1), { employeeId, employeeIds: [...new Set(rows.map((row) => row.employeeId))], lastDay, since: rows[0].period });
  const holdOf = closedHolds(sqlite);
  return groupByEmployee(rows.flatMap(({ employeeId: id, payslipId, number, date, period, lastDay: until, paidDays, days, netMinor, isPaid }) => {
    const amountMinor = -(corrections.get(id)?.earlier.find((entry) => entry.period === period)?.amountMinor ?? 0);
    return amountMinor > 0 ? [{ employeeId: id, payslipId, number, period, lastDay: until, paidDays, days, amountMinor, dueMinor: netMinor - amountMinor, isPaid: Boolean(isPaid), voidHold: isPaid ? null : holdOf(date, NEXT_PAYSLIP) }] : [];
  }));
}
