import { assertUnchanged } from "@/modules/shared/record-version";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { addDaysIso, isDateOnly } from "@/core/dates";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import type { ListSortDir } from "@/lib/list-query-params";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { saveCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { runBatch } from "@/modules/shared/batch";
import { buildLikePattern, resolvePage, resolveSortSql } from "@/modules/shared/list-query-helpers";
import { EMPLOYEE_DOCUMENT_TYPES, employeeInputSchema, type EmployeeDocumentType, type EmployeeInput, type PayMethod } from "../payroll-input";
import { employeeStatus, employeeStatusSql, type EmployeeStatus } from "../employee-status";
import { gratuityOwed, gratuityPaidByEmployee } from "./gratuity-accrual-service";
import { leaveBalances } from "./leave-service";
import type { SalaryItem } from "./pay-lines";
import { EMPLOYEE_MONEY_CTE } from "./payroll-sql";
import { readSalaries, salaryFor, thisPeriod, type Salary } from "./salary-records";
import { writeSalary } from "./salary-service";
import { unpaidDaysUntil } from "./unpaid-days";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

export interface EmployeeRecord {
  id: string;
  /** The Employee ID. */
  code: string | null;
  name: string;
  email: string | null;
  phone: string | null;
  address: string | null;
  designation: string | null;
  nationality: string | null;
  dateOfBirth: string | null;
  departmentId: string | null;
  departmentName: string | null;
  joiningDate: string | null;
  leavingDate: string | null;
  payMethod: PayMethod;
  molPersonId: string | null;
  bankRoutingCode: string | null;
  iban: string | null;
  /** Off: no gratuity is worked out or accrued. */
  gratuityEligible: boolean;
  annualLeaveDays: number;
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  /** The salary valid in the month asked for, this one unless said otherwise. */
  payItems: SalaryItem[];
  /** The month their first salary starts, while that is still to come. */
  firstSalary: string | null;
  /** Basic salary: what gratuity and leave are worked out on. */
  basicSalaryMinor: number;
  /** Everything earned in a normal month. */
  monthlySalaryMinor: number;
}

const EMPLOYEE_COLUMNS = `
  e.id, e.code, e.name, e.email, e.phone, e.address, e.designation, e.nationality, e.date_of_birth AS dateOfBirth, e.department_id AS departmentId, d.name AS departmentName,
  e.joining_date AS joiningDate, e.leaving_date AS leavingDate, e.pay_method AS payMethod, e.mol_person_id AS molPersonId,
  e.bank_routing_code AS bankRoutingCode, e.iban, e.gratuity_eligible AS gratuityEligible, e.annual_leave_days AS annualLeaveDays, e.notes, e.is_active AS isActive, e.created_at AS createdAt, e.updated_at AS updatedAt`;

type EmployeeRow = Omit<EmployeeRecord, "isActive" | "gratuityEligible" | "payItems" | "firstSalary" | "basicSalaryMinor" | "monthlySalaryMinor"> & { isActive: number; gratuityEligible: number };

function withPay(row: EmployeeRow, salaries: readonly Salary[] = [], period: string): EmployeeRecord {
  const payItems = salaryFor(salaries, period)?.items ?? [];
  const sum = (items: SalaryItem[]) => items.reduce((total, item) => total + item.amountMinor, 0);
  return {
    ...row,
    isActive: Boolean(row.isActive),
    gratuityEligible: Boolean(row.gratuityEligible),
    payItems,
    firstSalary: salaries[0] && salaries[0].fromPeriod > period ? salaries[0].fromPeriod : null,
    basicSalaryMinor: sum(payItems.filter((item) => item.kind === "basic")),
    monthlySalaryMinor: sum(payItems.filter((item) => item.type === "earnings")),
  };
}

/** The month whose salary counts today: this one, or for someone who left the last one they worked. */
const lastPeriod = (row: Pick<EmployeeRow, "leavingDate">) => { const now = thisPeriod(); return row.leavingDate && row.leavingDate < now ? row.leavingDate.slice(0, 7) : now; };

/** An employee with the salary of a month, today's unless said otherwise. */
export function readEmployee(sqlite: Sqlite, employeeId: string, period?: string): EmployeeRecord | null {
  const row = sqlite.prepare(`SELECT ${EMPLOYEE_COLUMNS} FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?`).get(employeeId) as EmployeeRow | undefined;
  return row ? withPay(row, readSalaries(sqlite, employeeId).get(employeeId), period ?? lastPeriod(row)) : null;
}

export function getEmployee(businessId: string, userId: string, employeeId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return readEmployee(getBusinessDb(businessId, userId).sqlite, employeeId);
}

/** Every employee with the salary of a month, by name. For the month's payslips and calculations, not for lists on a page. */
export function readEmployees(sqlite: Sqlite, options: { activeOnly?: boolean; period?: string } = {}): EmployeeRecord[] {
  const salaries = readSalaries(sqlite);
  return (sqlite.prepare(`
    SELECT ${EMPLOYEE_COLUMNS} FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    ${options.activeOnly ? "WHERE e.is_active = 1" : ""} ORDER BY e.name COLLATE NOCASE, e.id
  `).all() as EmployeeRow[]).map((row) => withPay(row, salaries.get(row.id), options.period ?? lastPeriod(row)));
}

export type EmployeeOption = { id: string; name: string; code: string | null; designation: string | null; payMethod: PayMethod; leavingDate: string | null; isActive: boolean };

/** What an employee picker needs, nothing else: who works here. `include` keeps somebody else that a document already names. */
export function listEmployeeOptions(businessId: string, userId: string, include?: string | null): EmployeeOption[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return (getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT id, name, code, designation, pay_method AS payMethod, leaving_date AS leavingDate, is_active AS isActive FROM employees e WHERE ${employeeStatusSql("e")} = 'active' OR id = @include ORDER BY name COLLATE NOCASE, id
  `).all({ include: include ?? "", today: getBusinessTodayIso() }) as (Omit<EmployeeOption, "isActive"> & { isActive: number })[]).map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
}

export type EmployeeListRow = {
  id: string;
  name: string;
  email: string | null;
  code: string | null;
  designation: string | null;
  department: string | null;
  nationality: string | null;
  dateOfBirth: string | null;
  phone: string | null;
  address: string | null;
  payMethod: PayMethod;
  iban: string | null;
  bankRoutingCode: string | null;
  molPersonId: string | null;
  joiningDate: string | null;
  leavingDate: string | null;
  notes: string | null;
  status: EmployeeStatus;
  /** Works here: `status` is active. */
  isActive: boolean;
  gratuityEligible: boolean;
  annualLeaveDays: number;
  documents: { type: EmployeeDocumentType; number: string | null; expiryDate: string | null }[];
  /** The first of the employee's documents to expire. */
  nextExpiry: string | null;
  basicSalaryMinor: number;
  monthlySalaryMinor: number;
  salaryDueMinor: number;
  advanceBalanceMinor: number;
  /** End-of-service gratuity earned so far; null when none is due. */
  gratuityMinor: number | null;
  /** Annual leave left, in millionths of a day; null when it can't be told. */
  leaveLeftMicros: number | null;
};
export type EmployeeListQuery = { q?: string; status?: string; departmentId?: string; sort?: string; dir?: ListSortDir; page?: number; pageSize?: number };
/** A document counts as expiring this many days ahead: time to renew a visa or an Emirates ID. */
export const EXPIRY_NOTICE_DAYS = 60;
export type EmployeeListSummary = { unfilteredTotal: number; filteredTotal: number; activeCount: number; monthlySalaryMinor: number; salaryDueMinor: number; advanceBalanceMinor: number };

/** One page of employees (all of them for a CSV), with what each is paid, owed and owes. Who left is listed only when the status asks for them. */
export function listEmployeesPaginated(businessId: string, userId: string, query: EmployeeListQuery = {}, options: { all?: boolean } = {}) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const conditions: string[] = [];
  const values: unknown[] = [];
  const status = employeeStatusSql("e");
  if (query.status !== "all") conditions.push(query.status === "left" || query.status === "inactive" ? `${status} = '${query.status}'` : `${status} = 'active'`);
  if (query.status === "expiring") {
    conditions.push("EXISTS (SELECT 1 FROM employee_documents x WHERE x.employee_id = e.id AND x.expiry_date <= ?)");
    values.push(addDaysIso(getBusinessTodayIso(), EXPIRY_NOTICE_DAYS));
  }
  if (query.departmentId) {
    conditions.push("e.department_id = ?");
    values.push(query.departmentId);
  }
  const pattern = buildLikePattern(query.q);
  if (pattern) {
    conditions.push(`lower(CONCAT_WS(' ', e.name, e.code, e.designation, d.name, e.nationality, e.email, e.phone, e.iban, e.mol_person_id,
      (SELECT group_concat(x.number, ' ') FROM employee_documents x WHERE x.employee_id = e.id))) LIKE ? ESCAPE '\\'`);
    values.push(pattern);
  }
  const from = `FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN monthly ON monthly.employee_id = e.id LEFT JOIN due ON due.employee_id = e.id LEFT JOIN advanced ON advanced.employee_id = e.id
    ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}`;
  const now = { period: thisPeriod(), today: getBusinessTodayIso() };
  const summary = sqlite.prepare(`WITH ${EMPLOYEE_MONEY_CTE}
    SELECT COUNT(*) AS filteredTotal, COALESCE(SUM(${status} = 'active'), 0) AS activeCount,
      COALESCE(SUM(CASE WHEN ${status} = 'active' THEN monthly.amount END), 0) AS monthlySalaryMinor,
      COALESCE(SUM(due.amount), 0) AS salaryDueMinor, COALESCE(SUM(advanced.amount), 0) AS advanceBalanceMinor ${from}`)
    .get(...values, now) as Omit<EmployeeListSummary, "unfilteredTotal">;
  const { offset, ...info } = resolvePage(summary.filteredTotal, query);
  const text = (column: string) => `e.${column} COLLATE NOCASE`;
  const found = sqlite.prepare(`WITH ${EMPLOYEE_MONEY_CTE}
    SELECT e.id, e.name, e.email, e.code, e.designation, d.name AS department, e.nationality, e.date_of_birth AS dateOfBirth, e.phone, e.address, e.pay_method AS payMethod, e.iban, e.bank_routing_code AS bankRoutingCode, e.mol_person_id AS molPersonId,
      e.joining_date AS joiningDate, e.leaving_date AS leavingDate, e.gratuity_eligible AS gratuityEligible, e.annual_leave_days AS annualLeaveDays, e.created_at AS createdAt, e.notes, ${status} AS status,
      (SELECT json_group_array(json_object('type', x.type, 'number', x.number, 'expiryDate', x.expiry_date) ORDER BY x.position, x.rowid) FROM employee_documents x WHERE x.employee_id = e.id) AS documents,
      (SELECT MIN(x.expiry_date) FROM employee_documents x WHERE x.employee_id = e.id) AS nextExpiry,
      COALESCE(monthly.basic, 0) AS basicSalaryMinor, COALESCE(monthly.amount, 0) AS monthlySalaryMinor, COALESCE(due.amount, 0) AS salaryDueMinor, COALESCE(advanced.amount, 0) AS advanceBalanceMinor
    ${from}
    ORDER BY ${resolveSortSql(query.sort, query.dir, {
      name: text("name"), code: text("code"), designation: text("designation"), department: "d.name COLLATE NOCASE", nationality: text("nationality"), dateOfBirth: "e.date_of_birth", phone: "e.phone", email: text("email"), address: text("address"),
      payMethod: "e.pay_method", iban: "e.iban", bankRoutingCode: "e.bank_routing_code", molPersonId: "e.mol_person_id", joiningDate: "e.joining_date", leavingDate: "e.leaving_date", notes: text("notes"),
      basic: "COALESCE(monthly.basic, 0)", allowances: "COALESCE(monthly.amount, 0) - COALESCE(monthly.basic, 0)", salary: "COALESCE(monthly.amount, 0)", annualLeaveDays: "e.annual_leave_days", gratuityEligible: "e.gratuity_eligible", due: "COALESCE(due.amount, 0)", advances: "COALESCE(advanced.amount, 0)", status,
      nextExpiry: "(SELECT MIN(x.expiry_date) FROM employee_documents x WHERE x.employee_id = e.id)",
      ...Object.fromEntries(EMPLOYEE_DOCUMENT_TYPES.map((type) => [`document-${type}`, `(SELECT x.number FROM employee_documents x WHERE x.employee_id = e.id AND x.type = '${type}' ORDER BY x.position, x.rowid LIMIT 1) COLLATE NOCASE`])),
    }, "e.name COLLATE NOCASE, e.id")}
    ${options.all ? "" : "LIMIT ? OFFSET ?"}`).all(...values, ...(options.all ? [] : [info.pageSize, offset]), now) as (Omit<EmployeeListRow, "isActive" | "gratuityEligible" | "documents" | "gratuityMinor" | "leaveLeftMicros"> & { gratuityEligible: number; createdAt: string; documents: string })[];
  const leave = leaveBalances(sqlite, found);
  const gratuity = gratuityToDate(sqlite, found.map((row) => ({ ...row, gratuityEligible: Boolean(row.gratuityEligible) })));
  const rows = found.map(({ gratuityEligible, documents, ...row }): EmployeeListRow => ({
    ...row,
    isActive: row.status === "active",
    gratuityEligible: Boolean(gratuityEligible),
    documents: JSON.parse(documents) as EmployeeListRow["documents"],
    gratuityMinor: gratuity.get(row.id) ?? null,
    leaveLeftMicros: leave.get(row.id)?.leftMicros ?? null,
  }));
  const { unfilteredTotal } = sqlite.prepare("SELECT COUNT(*) AS unfilteredTotal FROM employees").get() as { unfilteredTotal: number };
  return { rows, ...info, summary: { ...summary, unfilteredTotal } satisfies EmployeeListSummary };
}

export type EmployeeDocument = { id: string; type: EmployeeDocumentType; number: string | null; expiryDate: string | null };

/** The employee's documents (Emirates ID, visa…), in the order they were entered. */
export function listEmployeeDocuments(businessId: string, userId: string, employeeId: string): EmployeeDocument[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return getBusinessDb(businessId, userId).sqlite.prepare("SELECT id, type, number, expiry_date AS expiryDate FROM employee_documents WHERE employee_id = ? ORDER BY position, rowid").all(employeeId) as EmployeeDocument[];
}

/** The gratuity each employee is owed today, as End of service has it; those who get none, or whose it can't be told, are left out. */
function gratuityToDate(sqlite: Sqlite, employees: readonly Pick<EmployeeRecord, "id" | "gratuityEligible" | "joiningDate" | "leavingDate" | "basicSalaryMinor">[]) {
  const today = getBusinessTodayIso();
  const paid = gratuityPaidByEmployee(sqlite, "9999-12-31");
  const unpaidDays = unpaidDaysUntil(sqlite, today, employees.length === 1 ? { employeeId: employees[0].id } : {});
  return new Map(employees.flatMap(({ id, gratuityEligible, joiningDate, leavingDate, basicSalaryMinor }) => (gratuityEligible && joiningDate && joiningDate <= today && basicSalaryMinor > 0
    ? [[id, gratuityOwed({ joiningDate, leavingDate, basicSalaryMinor, unpaidDays: unpaidDays.get(id) }, today, paid.get(id)).owedMinor] as const] : [])));
}

/** What is still to be settled with an employee: salary, advances, leave, gratuity. */
export function getEmployeeBalances(businessId: string, userId: string, employee: EmployeeRecord) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const money = sqlite.prepare(`WITH ${EMPLOYEE_MONEY_CTE}
    SELECT COALESCE((SELECT amount FROM due WHERE employee_id = @id), 0) AS salaryDueMinor, COALESCE((SELECT amount FROM advanced WHERE employee_id = @id), 0) AS advanceBalanceMinor`)
    .get({ id: employee.id, period: thisPeriod() }) as { salaryDueMinor: number; advanceBalanceMinor: number };
  return { ...money, gratuityMinor: gratuityToDate(sqlite, [employee]).get(employee.id) ?? null, leaveLeftMicros: leaveBalances(sqlite, [employee]).get(employee.id)?.leftMicros ?? null };
}

function assertCodeFree(sqlite: Sqlite, code: string, exceptId: string) {
  const taken = sqlite.prepare("SELECT name FROM employees WHERE lower(code) = lower(?) AND id <> ? LIMIT 1").get(code, exceptId) as { name: string } | undefined;
  if (taken) throw new Error(`Employee ID ${code} is already used by ${taken.name}.`);
}

/** Creates an employee with a first salary, or saves all fields of one; later salaries are entered with saveSalary. */
export function saveEmployee(businessId: string, userId: string, input: EmployeeInput, customFieldValues?: Record<string, string>): string {
  assertSavePermission(businessId, userId, "payroll", input.id, "draft");
  const data = employeeInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = data.id || randomUUID();
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const current = data.id ? sqlite.prepare("SELECT code, department_id AS departmentId, joining_date AS joiningDate FROM employees WHERE id = ?").get(id) as { code: string | null; departmentId: string | null; joiningDate: string | null } | undefined : undefined;
    if (data.id && !current) throw new Error("Employee not found.");
    if (current) assertUnchanged(sqlite, "employees", id, data.version, "employee");
    if (data.code && data.code !== current?.code) assertCodeFree(sqlite, data.code, id);
    const code = data.code ?? (current ? null : allocateNumber(sqlite, "employee"));
    if (data.departmentId && data.departmentId !== current?.departmentId) {
      const department = sqlite.prepare("SELECT is_active AS isActive FROM departments WHERE id = ?").get(data.departmentId) as { isActive: number } | undefined;
      if (!department) throw new Error("The department no longer exists. Choose another one.");
    }
    const values = [
      code, data.name, data.email, data.phone, data.address, data.designation, data.nationality, data.dateOfBirth, data.departmentId, data.joiningDate, data.leavingDate,
      data.payMethod, data.molPersonId, data.bankRoutingCode, data.iban?.replace(/\s+/g, "").toUpperCase() ?? null, data.gratuityEligible ? 1 : 0, data.annualLeaveDays, data.notes, data.isActive ? 1 : 0, now,
    ];
    if (current) {
      sqlite.prepare(`UPDATE employees SET code = ?, name = ?, email = ?, phone = ?, address = ?, designation = ?, nationality = ?, date_of_birth = ?, department_id = ?, joining_date = ?, leaving_date = ?,
        pay_method = ?, mol_person_id = ?, bank_routing_code = ?, iban = ?, gratuity_eligible = ?, annual_leave_days = ?, notes = ?, is_active = ?, updated_at = ? WHERE id = ?`).run(...values, id);
    } else {
      sqlite.prepare(`INSERT INTO employees (code, name, email, phone, address, designation, nationality, date_of_birth, department_id, joining_date, leaving_date,
        pay_method, mol_person_id, bank_routing_code, iban, gratuity_eligible, annual_leave_days, notes, is_active, updated_at, id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values, id, now);
    }
    // A corrected joining date moves the salary they started with, but not past a payslip that was made from it.
    if (current && data.joiningDate && current.joiningDate !== data.joiningDate) {
      sqlite.prepare(`UPDATE employee_salaries SET from_period = @to WHERE employee_id = @id AND from_period = (SELECT MIN(from_period) FROM employee_salaries WHERE employee_id = @id)
        AND from_period = COALESCE(@from, from_period) AND NOT EXISTS (SELECT 1 FROM employee_salaries WHERE employee_id = @id AND from_period <= @to AND from_period <> COALESCE(@from, ''))
        AND NOT EXISTS (SELECT 1 FROM payslips p WHERE p.employee_id = @id AND p.document_status = 'posted' AND p.salary_minor > 0 AND p.period >= from_period AND p.period < @to)`)
        .run({ id, to: data.joiningDate.slice(0, 7), from: current.joiningDate?.slice(0, 7) ?? null });
    }
    if (!current && data.payItems.some((row) => row.amountMinor > 0)) writeSalary(sqlite, userId, { employeeId: id, fromPeriod: data.joiningDate?.slice(0, 7) ?? thisPeriod(), items: data.payItems });
    sqlite.prepare("DELETE FROM employee_documents WHERE employee_id = ?").run(id);
    const addDocument = sqlite.prepare("INSERT INTO employee_documents (id, employee_id, type, number, expiry_date, position) VALUES (?, ?, ?, ?, ?, ?)");
    data.documents.filter((row) => row.number || row.expiryDate).forEach((row, index) => addDocument.run(randomUUID(), id, row.type, row.number, row.expiryDate, index + 1));
    if (customFieldValues) saveCustomFieldValuesInTransaction(sqlite, "employee", id, customFieldValues);
    // Pay amounts stay in payroll, not in the log.
    recordActivity(businessId, {
      userId, action: current ? "updated" : "created", entityType: "employee", entityId: id, entityNumber: code || data.name,
      summary: `${current ? "Updated" : "Created"} employee "${data.name}"`, sqlite,
    });
  }).immediate();
  return id;
}

const findPerson = (sqlite: Sqlite, id: string) => {
  const employee = sqlite.prepare("SELECT name, code, is_active AS isActive, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id = ?").get(id) as { name: string; code: string | null; isActive: number; joiningDate: string | null; leavingDate: string | null } | undefined;
  if (!employee) throw new Error("Employee not found.");
  return employee;
};
const nameOf = (sqlite: Sqlite) => (id: string) => sqlite.prepare("SELECT name FROM employees WHERE id = ?").pluck().get(id) as string | undefined;
const logStatus = (businessId: string, userId: string, sqlite: Sqlite, id: string, employee: { name: string; code: string | null }, summary: string) =>
  recordActivity(businessId, { userId, action: "updated", entityType: "employee", entityId: id, entityNumber: employee.code || employee.name, summary, sqlite });

/** Their last working day. From the day after it they have left: out of the lists, the totals and the months to come, while the month they left in is still paid. */
export function recordLastWorkingDay(businessId: string, userId: string, ids: readonly string[], lastDay: string) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  if (!isDateOnly(lastDay)) throw new Error("Enter the last working day.");
  const { sqlite } = getBusinessDb(businessId, userId);
  return runBatch(ids, (id) => {
    const employee = findPerson(sqlite, id);
    if (employee.joiningDate && lastDay < employee.joiningDate) throw new Error(`The last working day is before the joining date, ${formatDate(employee.joiningDate)}.`);
    if (employee.leavingDate === lastDay) return;
    sqlite.prepare("UPDATE employees SET leaving_date = ?, updated_at = ? WHERE id = ?").run(lastDay, new Date().toISOString(), id);
    logStatus(businessId, userId, sqlite, id, employee, `Set the leaving date of "${employee.name}" to ${formatDate(lastDay)}`);
  }, nameOf(sqlite));
}

/** Working here again, or still: takes back the leaving date. Not once the final payslip is posted: who comes back then starts afresh. */
export function activateEmployees(businessId: string, userId: string, ids: readonly string[]) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  return runBatch(ids, (id) => {
    const employee = findPerson(sqlite, id);
    const hasLeft = employeeStatus({ isActive: true, leavingDate: employee.leavingDate }, getBusinessTodayIso()) === "left";
    const final = hasLeft ? sqlite.prepare("SELECT payslip_number FROM payslips WHERE employee_id = ? AND document_status = 'posted' AND last_day >= ? LIMIT 1").pluck().get(id, employee.joiningDate ?? "") as string | undefined : undefined;
    if (final) throw new Error(`The final payslip, ${final}, is posted. Employed again: edit the employee, take out the leaving date and enter the new joining date.`);
    sqlite.prepare("UPDATE employees SET is_active = 1, leaving_date = ?, updated_at = ? WHERE id = ?").run(hasLeft ? null : employee.leavingDate, new Date().toISOString(), id);
    logStatus(businessId, userId, sqlite, id, employee, `Activated employee "${employee.name}"${hasLeft ? ` and took out the leaving date, ${formatDate(employee.leavingDate)}` : ""}`);
  }, nameOf(sqlite));
}
