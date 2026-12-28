import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { addMinor, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { raiseInputSchema, salaryInputSchema, type RaiseInput, type SalaryInput } from "../payroll-input";
import { unpaidLeaveMinor } from "../payroll-rules";
import { daysEmployed, daysInPeriod, periodLabel, shiftPeriod } from "../payroll-periods";
import { basicOf, daysText, type SalaryItem } from "./pay-lines";
import { groupByEmployee } from "./payroll-entries";

/**
 * What employees are paid every month. Each salary is valid from a month on,
 * so a raise keeps the one before it, can be entered ahead, and a payslip for
 * an older month still pays what was agreed then. Before the first one there
 * is no salary.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

export type Salary = {
  id: string;
  employeeId: string;
  /** The first month it is paid for, "2026-12". */
  fromPeriod: string;
  reason: string | null;
  /** What payslips already posted fall short of it is paid with the next one. */
  payDifference: boolean;
  createdAt: string;
  items: SalaryItem[];
};

export const thisPeriod = () => getBusinessTodayIso().slice(0, 7);
export const earned = (items: readonly SalaryItem[]) => addMinor(items.filter((item) => item.type === "earnings").map((item) => item.amountMinor));

/** Every salary of the given employee, or of all of them, oldest first, in two queries. */
export function readSalaries(sqlite: Sqlite, employeeId?: string) {
  const where = employeeId ? "WHERE s.employee_id = ?" : "";
  const params = employeeId ? [employeeId] : [];
  const salaries = sqlite.prepare(`SELECT s.id, s.employee_id AS employeeId, s.from_period AS fromPeriod, s.reason, s.pay_difference AS payDifference, s.created_at AS createdAt FROM employee_salaries s ${where} ORDER BY s.from_period`).all(...params) as (Omit<Salary, "items" | "payDifference"> & { payDifference: number })[];
  const items = sqlite.prepare(`
    SELECT pay.salary_id AS salaryId, pay.item_id AS itemId, i.name, i.type, i.kind, i.account_id AS accountId, pay.amount_minor AS amountMinor
    FROM employee_salary_items pay INNER JOIN payslip_items i ON i.id = pay.item_id ${employeeId ? "INNER JOIN employee_salaries s ON s.id = pay.salary_id" : ""} ${where}
    ORDER BY i.type DESC, pay.position, i.position
  `).all(...params) as (SalaryItem & { salaryId: string })[];
  const itemsOf = new Map<string, SalaryItem[]>();
  for (const { salaryId, ...item } of items) itemsOf.set(salaryId, [...(itemsOf.get(salaryId) ?? []), item]);
  const byEmployee = new Map<string, Salary[]>();
  for (const salary of salaries) byEmployee.set(salary.employeeId, [...(byEmployee.get(salary.employeeId) ?? []), { ...salary, payDifference: Boolean(salary.payDifference), items: itemsOf.get(salary.id) ?? [] }]);
  return byEmployee;
}

/** The salary valid in a month: the latest that has started; none before the first. */
export const salaryFor = (salaries: readonly Salary[], period: string): Salary | undefined => salaries.findLast((salary) => salary.fromPeriod <= period);

export type SalaryChange = Salary & {
  basicMinor: number;
  monthlyMinor: number;
  /** Against the salary before it; null on the first. */
  changeMinor: number | null;
  state: "past" | "current" | "coming";
};

/** An employee's salaries, newest first, each against the one before. */
export function listEmployeeSalaries(businessId: string, userId: string, employeeId: string): SalaryChange[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const salaries = readSalaries(getBusinessDb(businessId, userId).sqlite, employeeId).get(employeeId) ?? [];
  const period = thisPeriod();
  const current = salaryFor(salaries, period);
  return salaries.map((salary, index): SalaryChange => ({
    ...salary,
    basicMinor: basicOf(salary.items),
    monthlyMinor: earned(salary.items),
    changeMinor: index ? earned(salary.items) - earned(salaries[index - 1].items) : null,
    state: salary === current ? "current" : salary.fromPeriod > period ? "coming" : "past",
  })).reverse();
}

/** Writes the amounts of one salary; zeros are left out. Runs inside the caller's transaction. */
export function writeSalary(sqlite: Sqlite, userId: string, input: { id?: string; employeeId: string; fromPeriod: string; reason?: string | null; payDifference?: boolean; items: readonly { itemId: string; amountMinor: number }[] }) {
  const now = new Date().toISOString();
  const id = input.id ?? randomUUID();
  if (input.id) sqlite.prepare("UPDATE employee_salaries SET from_period = ?, reason = ?, pay_difference = ?, updated_at = ? WHERE id = ?").run(input.fromPeriod, input.reason ?? null, input.payDifference ? 1 : 0, now, id);
  else sqlite.prepare("INSERT INTO employee_salaries (id, employee_id, from_period, reason, pay_difference, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?)").run(id, input.employeeId, input.fromPeriod, input.reason ?? null, input.payDifference ? 1 : 0, userId, now, now);
  sqlite.prepare("DELETE FROM employee_salary_items WHERE salary_id = ?").run(id);
  const find = sqlite.prepare("SELECT kind FROM payslip_items WHERE id = ?");
  const add = sqlite.prepare("INSERT INTO employee_salary_items (id, salary_id, item_id, amount_minor, position) VALUES (?, ?, ?, ?, ?)");
  input.items.filter((row) => row.amountMinor > 0).forEach((row, index) => {
    const item = find.get(row.itemId) as { kind: string | null } | undefined;
    if (!item) throw new Error("A salary item no longer exists. Choose another one.");
    if (item.kind === "advance") throw new Error("Record an advance under Advances: it is then deducted from the salary by itself.");
    add.run(randomUUID(), id, row.itemId, row.amountMinor, index + 1);
  });
  return id;
}

type Person = { id: string; name: string; code: string | null; joiningDate: string | null; leavingDate: string | null };
const readPerson = (sqlite: Sqlite, id: string) => {
  const person = sqlite.prepare("SELECT id, name, code, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id = ?").get(id) as Person | undefined;
  if (!person) throw new Error("Employee not found.");
  return person;
};

/** What posted months fell short by, in total and in words. */
export type SalaryDifference = { amountMinor: number; label: string };
/** A month already paid: the monthly salary its payslip was made for, and the days of unpaid leave taken off. */
type PostedMonth = { employeeId: string; period: string; salaryMinor: number; unpaidMicros: number };
type PaidDifference = { employeeId: string; period: string; amountMinor: number };

/** What the difference is worked out from, for one employee or all who are to get one. */
function readForDifference(sqlite: Sqlite, employeeId?: string, exceptPayslipId = "") {
  const who = employeeId ? "p.employee_id = @employee" : "p.period >= (SELECT MIN(s.from_period) FROM employee_salaries s WHERE s.employee_id = p.employee_id AND s.pay_difference = 1)";
  const params = { except: exceptPayslipId, ...(employeeId ? { employee: employeeId } : {}) };
  const months = sqlite.prepare(`
    SELECT p.employee_id AS employeeId, p.period, MAX(p.salary_minor) AS salaryMinor, COALESCE(SUM(CASE WHEN i.kind = 'unpaid_leave' THEN l.quantity_micros END), 0) AS unpaidMicros
    FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id LEFT JOIN payslip_items i ON i.id = l.item_id
    WHERE p.document_status = 'posted' AND p.id <> @except AND ${who} GROUP BY p.employee_id, p.period HAVING MAX(p.salary_minor) > 0 ORDER BY p.period
  `).all(params) as PostedMonth[];
  // A difference on a draft is as good as paid: two payslips never offer the same money.
  const paid = sqlite.prepare(`
    SELECT p.employee_id AS employeeId, p.period, l.amount_minor AS amountMinor FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'salary_difference'
    WHERE p.document_status <> 'void' AND p.id <> @except AND ${who} ORDER BY p.period
  `).all(params) as PaidDifference[];
  return { months: groupByEmployee(months), paid: groupByEmployee(paid) };
}

/**
 * The monthly salary a posted month should have paid: the raise that asks for
 * its difference, or less when the salary valid in the month is lower.
 */
function targetFor(salaries: readonly Salary[], period: string) {
  const asked = salaries.findLast((salary) => salary.payDifference && salary.fromPeriod <= period);
  return asked ? Math.min(earned(asked.items), earned(salaryFor(salaries, period)!.items)) : null;
}

/** A part of a monthly salary: the days of the month worked, less days of unpaid leave. */
export function partOfMonth(monthlyMinor: number, person: Pick<Person, "joiningDate" | "leavingDate">, period: string, unpaidMicros: number) {
  const days = daysEmployed(period, person.joiningDate, person.leavingDate);
  const payMinor = days === null ? monthlyMinor : roundMinorRatio(BigInt(monthlyMinor) * BigInt(days), BigInt(daysInPeriod(period)));
  return payMinor - unpaidLeaveMinor({ monthlyMinor, payMinor, days: days ?? daysInPeriod(period) }, unpaidMicros / 1_000_000);
}

/**
 * What the raises that ask for it make up: for each month before `period`,
 * the raise against the salary its payslip was made for, less the differences
 * paid since. Worked out each time, so correcting or deleting the raise, or
 * making a month again, corrects it too. A month paid too much counts as
 * nothing: pay is never taken back by itself.
 */
function differenceOf(person: Pick<Person, "joiningDate" | "leavingDate">, salaries: readonly Salary[], period: string, months: readonly PostedMonth[] = [], paid: readonly PaidDifference[] = [], thisMonthMinor = 0): SalaryDifference & { overpaidMinor: number } {
  const first = salaries.find((salary) => salary.payDifference)?.fromPeriod;
  if (!first) return { amountMinor: 0, overpaidMinor: 0, label: "" };
  const short = [
    ...months.filter((month) => month.period < period).map((month) => ({ period: month.period, amountMinor: Math.max(0, (targetFor(salaries, month.period) ?? 0) - month.salaryMinor), unpaidMicros: month.unpaidMicros }))
      .map((month) => ({ period: month.period, amountMinor: partOfMonth(month.amountMinor, person, month.period, month.unpaidMicros) })),
    { period, amountMinor: thisMonthMinor },
  ].filter((month) => month.amountMinor > 0);
  const since = paid.filter((line) => line.period >= first);
  const left = addMinor(short.map((month) => month.amountMinor)) - addMinor(since.map((line) => line.amountMinor));
  const [from, to] = [short[0]?.period, short.at(-1)?.period];
  return {
    amountMinor: Math.max(0, left),
    // Only for a month made again after a later payslip had made up for it.
    overpaidMinor: since.some((line) => line.period > period) ? Math.max(0, -left) : 0,
    label: !from || !to ? "" : from === to ? periodLabel(from) : `${periodLabel(from)} to ${periodLabel(to)}`,
  };
}

/** The difference each employee is to get with a payslip of `period`. */
export function salaryDifferences(sqlite: Sqlite, period: string, options: { employeeId?: string; exceptPayslipId?: string; thisMonthMinor?: number } = {}) {
  const { months, paid } = readForDifference(sqlite, options.employeeId, options.exceptPayslipId);
  const ids = new Set([...months.keys(), ...paid.keys()]);
  if (!ids.size) return new Map<string, ReturnType<typeof differenceOf>>();
  const salaries = readSalaries(sqlite, options.employeeId);
  const people = sqlite.prepare("SELECT id, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id IN (SELECT value FROM json_each(?))").all(JSON.stringify([...ids])) as Person[];
  return new Map(people.map((person) => [person.id, differenceOf(person, salaries.get(person.id) ?? [], period, months.get(person.id), paid.get(person.id), options.thisMonthMinor)]));
}

/** What a payslip of the month should pay in salary: at the raise when that asks for its difference, otherwise at the salary it was made for. */
export const salaryOwedFor = (salaries: readonly Salary[], period: string, madeForMinor: number) => Math.max(madeForMinor, targetFor(salaries, period) ?? 0);

function planSalary(sqlite: Sqlite, input: SalaryInput) {
  const data = salaryInputSchema.parse(input);
  const person = readPerson(sqlite, data.employeeId);
  const before = readSalaries(sqlite, person.id).get(person.id) ?? [];
  const current = before.find((salary) => salary.id === data.id);
  if (data.id && !current) throw new Error("This salary no longer exists. Open the employee again.");
  if (before.some((salary) => salary.fromPeriod === data.fromPeriod && salary.id !== data.id)) throw new Error(`${person.name} already has a salary from ${periodLabel(data.fromPeriod)}. Edit that one instead.`);
  const items = new Map((sqlite.prepare("SELECT id AS itemId, name, type, kind, account_id AS accountId FROM payslip_items").all() as Omit<SalaryItem, "amountMinor">[]).map((item) => [item.itemId, item]));
  const next: Salary = {
    id: data.id ?? "new", employeeId: person.id, fromPeriod: data.fromPeriod, reason: null, payDifference: true, createdAt: "",
    items: data.items.flatMap((row) => (items.has(row.itemId) && row.amountMinor > 0 ? [{ ...items.get(row.itemId)!, amountMinor: row.amountMinor }] : [])),
  };
  return { data, person, isNew: !current, after: [...before.filter((salary) => salary !== current), next].sort((a, b) => a.fromPeriod.localeCompare(b.fromPeriod)) };
}

/** What saving this salary would leave to pay for months already posted. */
export function previewSalaryDifference(businessId: string, userId: string, input: SalaryInput): SalaryDifference | null {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const { person, after } = planSalary(sqlite, input);
  const { months, paid } = readForDifference(sqlite, person.id);
  const { amountMinor, label } = differenceOf(person, after, "9999-12", months.get(person.id), paid.get(person.id));
  return amountMinor > 0 ? { amountMinor, label } : null;
}

/** Enters a salary from a month on, or corrects one entered before. */
export const saveSalary = (businessId: string, userId: string, input: SalaryInput) => saveSalaries(businessId, userId, [input])[0];

export type RaiseBasis = {
  employeeId: string;
  name: string;
  /** Valid in the chosen month. */
  basicMinor: number;
  monthlyMinor: number;
  /** A salary of theirs that already starts in that month or later. */
  comingPeriod: string | null;
};

/** What a raise from a month on starts from, for the given employees by name. */
export function getRaiseBasis(businessId: string, userId: string, employeeIds: readonly string[], fromPeriod: string): RaiseBasis[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const salaries = readSalaries(sqlite);
  const people = sqlite.prepare("SELECT id, name FROM employees WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name COLLATE NOCASE").all(JSON.stringify(employeeIds)) as { id: string; name: string }[];
  return people.map(({ id, name }) => {
    const own = salaries.get(id) ?? [];
    const items = salaryFor(own, fromPeriod)?.items ?? [];
    return { employeeId: id, name, basicMinor: basicOf(items), monthlyMinor: earned(items), comingPeriod: own.find((salary, index) => index > 0 && salary.fromPeriod >= fromPeriod)?.fromPeriod ?? null };
  });
}

/** The first month none of these employees has a posted payslip for, this month at the earliest. */
export function nextOpenPeriod(sqlite: Sqlite, employeeId?: string) {
  const posted = sqlite.prepare(`SELECT MAX(period) FROM payslips WHERE document_status = 'posted' AND salary_minor > 0 ${employeeId ? "AND employee_id = ?" : ""}`).pluck().get(...(employeeId ? [employeeId] : [])) as string | null;
  const month = thisPeriod();
  return posted && posted >= month ? shiftPeriod(posted, 1) : month;
}

/** A new basic salary for several employees from one month on, all or none; their allowances stay. */
export function raiseSalaries(businessId: string, userId: string, input: RaiseInput) {
  const { fromPeriod, reason, payDifference, rows } = raiseInputSchema.parse(input);
  const salaries = readSalaries(getBusinessDb(businessId, userId).sqlite);
  return saveSalaries(businessId, userId, rows.map(({ employeeId, basicMinor }) => {
    const own = salaries.get(employeeId) ?? [];
    const now = salaryFor(own, fromPeriod);
    const basic = now?.items.find((item) => item.kind === "basic");
    if (!now || !basic) throw new Error("An employee has no basic salary yet. Enter their salary on their own page first.");
    // A salary already starting in that month is the one that changes.
    const id = now.fromPeriod === fromPeriod ? now.id : undefined;
    return { id, employeeId, fromPeriod, reason: reason ?? (id ? now.reason : null), payDifference, items: now.items.map((item) => ({ itemId: item.itemId, amountMinor: item === basic ? basicMinor : item.amountMinor })) };
  }));
}

function saveSalaries(businessId: string, userId: string, inputs: readonly SalaryInput[]): string[] {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => inputs.map((input) => {
    const { data, person, isNew } = planSalary(sqlite, input);
    const id = writeSalary(sqlite, userId, data);
    sqlite.prepare("UPDATE employees SET updated_at = ? WHERE id = ?").run(new Date().toISOString(), person.id);
    // Pay amounts stay in payroll, not in the log.
    recordActivity(businessId, {
      userId, action: "updated", entityType: "employee", entityId: person.id, entityNumber: person.code || person.name,
      summary: `${isNew ? "Set" : "Corrected"} the salary of "${person.name}" from ${periodLabel(data.fromPeriod)}${data.reason ? ` (${data.reason})` : ""}`, sqlite,
    });
    return id;
  })).immediate();
}

/** Payslips already made keep what they paid. */
export function deleteSalary(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const salary = sqlite.prepare("SELECT employee_id AS employeeId, from_period AS fromPeriod FROM employee_salaries WHERE id = ?").get(id) as { employeeId: string; fromPeriod: string } | undefined;
    if (!salary) throw new Error("This salary no longer exists.");
    const person = readPerson(sqlite, salary.employeeId);
    sqlite.prepare("DELETE FROM employee_salaries WHERE id = ?").run(id);
    recordActivity(businessId, { userId, action: "updated", entityType: "employee", entityId: person.id, entityNumber: person.code || person.name, summary: `Deleted the salary of "${person.name}" from ${periodLabel(salary.fromPeriod)}`, sqlite });
  }).immediate();
}

export type PayAdjustment = {
  id: string;
  period: string;
  item: string;
  /** What the payslip says when that is more than the item's name. */
  description: string | null;
  type: "earnings" | "deduction";
  /** Null for days of unpaid leave whose amount is not worked out yet. */
  amountMinor: number | null;
  payslipId: string | null;
  payslipNumber: string | null;
  status: "planned" | "draft" | "posted";
};

/** Everything an employee got or lost beside their salary and advances, newest first, with what is typed for months still to be made. */
export function listEmployeeAdjustments(businessId: string, userId: string, employeeId: string): PayAdjustment[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT l.id, p.period, COALESCE(i.name, l.description) AS item, l.description, l.type, l.amount_minor AS amountMinor, NULL AS plannedMicros, p.id AS payslipId, p.payslip_number AS payslipNumber, p.document_status AS status
    FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id LEFT JOIN payslip_items i ON i.id = l.item_id
    WHERE p.employee_id = @id AND p.document_status <> 'void' AND l.advance_id IS NULL AND COALESCE(i.kind, '') NOT IN ('basic', 'advance') AND l.amount_minor > 0
      AND (l.item_id IS NULL OR i.is_variable = 1 OR NOT EXISTS (SELECT 1 FROM employee_salaries s INNER JOIN employee_salary_items x ON x.salary_id = s.id WHERE s.employee_id = @id AND x.item_id = l.item_id))
    UNION ALL
    SELECT x.id, x.period, i.name, COALESCE(i.name || ': ' || x.note, i.name), i.type, x.amount_minor, x.quantity_micros, NULL, NULL, 'planned'
    FROM payroll_entries x INNER JOIN payslip_items i ON i.id = x.item_id
    WHERE x.employee_id = @id AND (x.amount_minor > 0 OR x.quantity_micros > 0)
      AND NOT EXISTS (SELECT 1 FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id WHERE p.employee_id = @id AND p.period = x.period AND p.document_status <> 'void'
        AND (l.item_id = x.item_id OR (p.document_status = 'posted' AND l.item_id IN (SELECT y.item_id FROM employee_salaries s INNER JOIN employee_salary_items y ON y.salary_id = s.id WHERE s.employee_id = @id))))
    ORDER BY period DESC, type DESC
  `).all({ id: employeeId }) as (Omit<PayAdjustment, "description"> & { description: string; plannedMicros: number | null })[];
  const own = rows.map(({ plannedMicros, ...row }): PayAdjustment => ({
    ...row,
    // Days are worth something once the month is worked out.
    amountMinor: plannedMicros ? null : row.amountMinor,
    description: plannedMicros ? `(${daysText(plannedMicros)})` : row.description.startsWith(row.item) ? row.description.slice(row.item.length).replace(/^: /, "").trim() || null : row.description,
  }));
  const last = sqlite.prepare("SELECT MAX(period) FROM payslips WHERE employee_id = ? AND document_status = 'posted'").pluck().get(employeeId) as string | null;
  const difference = last ? salaryDifferences(sqlite, shiftPeriod(last, 1), { employeeId }).get(employeeId) : undefined;
  return difference?.amountMinor ? [{ id: "difference", period: shiftPeriod(last!, 1), item: "Salary Difference", description: difference.label, type: "earnings", amountMinor: difference.amountMinor, payslipId: null, payslipNumber: null, status: "planned" }, ...own] : own;
}
