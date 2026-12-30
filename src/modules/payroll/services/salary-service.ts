import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { hoursText } from "../overtime";
import { raiseInputSchema, salaryInputSchema, type RaiseInput, type SalaryInput } from "../payroll-input";
import { periodLabel, shiftPeriod } from "../payroll-periods";
import { MAX_TAKE_BACK_SHARE, takeBackLimit } from "../payroll-rules";
import { overtimeOnOldBasic, previewDifference, readCorrections, type PostedDifference } from "./corrections";
import { basicOf, correctionText, daysText, type SalaryItem } from "./pay-lines";
import { earned, readSalaries, salaryFor, thisPeriod, type Salary } from "./salary-records";

/**
 * What employees are paid every month. Each salary is valid from a month on,
 * so a raise keeps the one before it, can be entered ahead, and a payslip for
 * an older month still pays what was agreed then. Before the first one there
 * is no salary.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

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
export function writeSalary(sqlite: Sqlite, userId: string, input: { id?: string; employeeId: string; fromPeriod: string; reason?: string | null; payDifference?: boolean; takeBack?: boolean; items: readonly { itemId: string; amountMinor: number }[] }) {
  const now = new Date().toISOString();
  const id = input.id ?? randomUUID();
  if (input.id) sqlite.prepare("UPDATE employee_salaries SET from_period = ?, reason = ?, pay_difference = ?, take_back = ?, updated_at = ? WHERE id = ?").run(input.fromPeriod, input.reason ?? null, input.payDifference ? 1 : 0, input.takeBack ? 1 : 0, now, id);
  else sqlite.prepare("INSERT INTO employee_salaries (id, employee_id, from_period, reason, pay_difference, take_back, created_by, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)").run(id, input.employeeId, input.fromPeriod, input.reason ?? null, input.payDifference ? 1 : 0, input.takeBack ? 1 : 0, userId, now, now);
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

function planSalary(sqlite: Sqlite, input: SalaryInput) {
  const data = salaryInputSchema.parse(input);
  const person = readPerson(sqlite, data.employeeId);
  const before = readSalaries(sqlite, person.id).get(person.id) ?? [];
  const current = before.find((salary) => salary.id === data.id);
  if (data.id && !current) throw new Error("This salary no longer exists. Open the employee again.");
  if (before.some((salary) => salary.fromPeriod === data.fromPeriod && salary.id !== data.id)) throw new Error(`${person.name} already has a salary from ${periodLabel(data.fromPeriod)}. Edit that one instead.`);
  const items = new Map((sqlite.prepare("SELECT id AS itemId, name, type, kind, account_id AS accountId FROM payslip_items").all() as Omit<SalaryItem, "amountMinor">[]).map((item) => [item.itemId, item]));
  const next: Salary = {
    id: data.id ?? "new", employeeId: person.id, fromPeriod: data.fromPeriod, reason: null, payDifference: true, takeBack: false, createdAt: "",
    items: data.items.flatMap((row) => (items.has(row.itemId) && row.amountMinor > 0 ? [{ ...items.get(row.itemId)!, amountMinor: row.amountMinor }] : [])),
  };
  return { data, person, before, isNew: !current, since: current && current.fromPeriod < data.fromPeriod ? current.fromPeriod : data.fromPeriod, after: [...before.filter((salary) => salary !== current), next].sort((a, b) => a.fromPeriod.localeCompare(b.fromPeriod)) };
}

/** `overtime`: the posted months whose overtime stays as it was worked out. */
export type SalaryPreview = PostedDifference & { overtime: string | null };

/** What saving this salary would leave to pay for months already posted, or what they paid above it. */
export function previewSalaryDifference(businessId: string, userId: string, input: SalaryInput): SalaryPreview {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const { person, before, after, since } = planSalary(sqlite, input);
  return { ...previewDifference(sqlite, person.id, after, since), overtime: overtimeOnOldBasic(sqlite, person.id, before, after) };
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
    return { id, employeeId, fromPeriod, reason: reason ?? (id ? now.reason : null), payDifference, takeBack: id ? now.takeBack : false, items: now.items.map((item) => ({ itemId: item.itemId, amountMinor: item === basic ? basicMinor : item.amountMinor })) };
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
      summary: `${isNew ? "Set" : "Corrected"} the salary of "${person.name}" from ${periodLabel(data.fromPeriod)}${data.reason ? ` (${data.reason})` : ""}${data.takeBack ? "; what was paid above it comes off the next payslips" : ""}`, sqlite,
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
    SELECT l.id, p.period, COALESCE(i.name, l.description) AS item, l.description, l.type, l.amount_minor AS amountMinor, NULL AS plannedMicros, i.kind, p.id AS payslipId, p.payslip_number AS payslipNumber, p.document_status AS status
    FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id LEFT JOIN payslip_items i ON i.id = l.item_id
    WHERE p.employee_id = @id AND p.document_status <> 'void' AND l.advance_id IS NULL AND COALESCE(i.kind, '') NOT IN ('basic', 'advance') AND l.amount_minor > 0
      AND (l.item_id IS NULL OR i.is_variable = 1 OR NOT EXISTS (SELECT 1 FROM employee_salaries s INNER JOIN employee_salary_items x ON x.salary_id = s.id WHERE s.employee_id = @id AND x.item_id = l.item_id))
    UNION ALL
    SELECT x.id, x.period, i.name, COALESCE(i.name || ': ' || x.note, i.name), i.type, x.amount_minor, x.quantity_micros, i.kind, NULL, NULL, 'planned'
    FROM payroll_entries x INNER JOIN payslip_items i ON i.id = x.item_id
    WHERE x.employee_id = @id AND (x.amount_minor > 0 OR x.quantity_micros > 0)
      AND NOT EXISTS (SELECT 1 FROM payslips p INNER JOIN payslip_lines l ON l.payslip_id = p.id WHERE p.employee_id = @id AND p.period = x.period AND p.document_status <> 'void'
        AND (l.item_id = x.item_id OR (p.document_status = 'posted' AND l.item_id IN (SELECT y.item_id FROM employee_salaries s INNER JOIN employee_salary_items y ON y.salary_id = s.id WHERE s.employee_id = @id))))
    ORDER BY period DESC, type DESC
  `).all({ id: employeeId }) as (Omit<PayAdjustment, "description"> & { description: string; plannedMicros: number | null; kind: string | null })[];
  const own = rows.map(({ plannedMicros, kind, ...row }): PayAdjustment => ({
    ...row,
    // Days and hours are worth something once the month is worked out.
    amountMinor: plannedMicros ? row.amountMinor || null : row.amountMinor,
    description: plannedMicros ? `(${kind === "overtime" ? hoursText(plannedMicros) : daysText(plannedMicros)})` : row.description.startsWith(row.item) ? row.description.slice(row.item.length).replace(/^[:,] /, "").trim() || null : row.description,
  }));
  const last = sqlite.prepare("SELECT MAX(period) FROM payslips WHERE employee_id = ? AND document_status = 'posted'").pluck().get(employeeId) as string | null;
  // What the next payslip makes up for by itself.
  const next = last ? shiftPeriod(last, 1) : "";
  const monthlyMinor = last ? earned(salaryFor(readSalaries(sqlite, employeeId).get(employeeId) ?? [], next)?.items ?? []) : 0;
  const { difference, earlier = [] } = (last ? readCorrections(sqlite, next, { employeeId }).get(employeeId) : undefined) ?? {};
  const planned = { period: next, payslipId: null, payslipNumber: null, status: "planned" as const };
  return [
    ...(difference?.amountMinor ? [{ ...planned, id: "difference", item: "Salary Difference", description: difference.label, type: "earnings" as const, amountMinor: difference.amountMinor }] : []),
    // The month takes a part of a large one; the rest waits for the ones after it.
    ...earlier.map((correction) => ({ ...planned, id: `correction-${correction.period}`, item: correctionText(correction), description: -correction.amountMinor > takeBackLimit(monthlyMinor) ? `At most ${MAX_TAKE_BACK_SHARE}% of the pay each month` : null, type: correction.amountMinor > 0 ? "earnings" as const : "deduction" as const, amountMinor: Math.abs(correction.amountMinor) })),
    ...own,
  ];
}
