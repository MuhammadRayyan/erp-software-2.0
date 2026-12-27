import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { addDaysIso } from "@/core/dates";
import { getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import type { ListSortDir } from "@/lib/list-query-params";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { saveCustomFieldValuesInTransaction } from "@/modules/custom-fields/custom-field-service";
import { runBatch } from "@/modules/shared/batch";
import { buildLikePattern, resolvePage, resolveSortSql } from "@/modules/shared/list-query-helpers";
import { employeeInputSchema, type EmployeeDocumentType, type EmployeeInput, type PayMethod } from "../payroll-input";
import { calculateUaeEosb } from "./eosb-calculator";
import { availableGratuityProvision } from "./gratuity-accrual-service";
import { EMPLOYEE_MONEY_CTE } from "./payroll-sql";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

/** One thing an employee is paid, or has deducted, every month. */
type EmployeePayItem = { itemId: string; name: string; type: "earnings" | "deduction"; kind: string | null; accountId: string; amountMinor: number };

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
  notes: string | null;
  isActive: boolean;
  createdAt: string;
  updatedAt: string;
  payItems: EmployeePayItem[];
  /** Basic salary: what gratuity and leave are worked out on. */
  basicSalaryMinor: number;
  /** Everything earned in a normal month. */
  monthlySalaryMinor: number;
}

const EMPLOYEE_COLUMNS = `
  e.id, e.code, e.name, e.email, e.phone, e.address, e.designation, e.nationality, e.department_id AS departmentId, d.name AS departmentName,
  e.joining_date AS joiningDate, e.leaving_date AS leavingDate, e.pay_method AS payMethod, e.mol_person_id AS molPersonId,
  e.bank_routing_code AS bankRoutingCode, e.iban, e.gratuity_eligible AS gratuityEligible, e.notes, e.is_active AS isActive, e.created_at AS createdAt, e.updated_at AS updatedAt`;

type EmployeeRow = Omit<EmployeeRecord, "isActive" | "gratuityEligible" | "payItems" | "basicSalaryMinor" | "monthlySalaryMinor"> & { isActive: number; gratuityEligible: number };

function withPay(row: EmployeeRow, payItems: EmployeePayItem[]): EmployeeRecord {
  const sum = (items: EmployeePayItem[]) => items.reduce((total, item) => total + item.amountMinor, 0);
  return {
    ...row,
    isActive: Boolean(row.isActive),
    gratuityEligible: Boolean(row.gratuityEligible),
    payItems,
    basicSalaryMinor: sum(payItems.filter((item) => item.kind === "basic")),
    monthlySalaryMinor: sum(payItems.filter((item) => item.type === "earnings")),
  };
}

/** The monthly pay of the given employees, or of all of them, in one query. */
function readPayItems(sqlite: Sqlite, employeeId?: string) {
  const rows = sqlite.prepare(`
    SELECT pay.employee_id AS employeeId, pay.item_id AS itemId, i.name, i.type, i.kind, i.account_id AS accountId, pay.amount_minor AS amountMinor
    FROM employee_pay_items pay INNER JOIN payslip_items i ON i.id = pay.item_id
    ${employeeId ? "WHERE pay.employee_id = ?" : ""}
    ORDER BY i.type DESC, pay.position, i.position
  `).all(...(employeeId ? [employeeId] : [])) as (EmployeePayItem & { employeeId: string })[];
  const byEmployee = new Map<string, EmployeePayItem[]>();
  for (const { employeeId: id, ...item } of rows) byEmployee.set(id, [...(byEmployee.get(id) ?? []), item]);
  return byEmployee;
}

export function readEmployee(sqlite: Sqlite, employeeId: string): EmployeeRecord | null {
  const row = sqlite.prepare(`SELECT ${EMPLOYEE_COLUMNS} FROM employees e LEFT JOIN departments d ON d.id = e.department_id WHERE e.id = ?`).get(employeeId) as EmployeeRow | undefined;
  return row ? withPay(row, readPayItems(sqlite, employeeId).get(employeeId) ?? []) : null;
}

export function getEmployee(businessId: string, userId: string, employeeId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return readEmployee(getBusinessDb(businessId, userId).sqlite, employeeId);
}

/** Every employee with their pay, by name. For the pay run and calculations, not for lists on a page. */
export function readEmployees(sqlite: Sqlite, options: { activeOnly?: boolean } = {}): EmployeeRecord[] {
  const pay = readPayItems(sqlite);
  return (sqlite.prepare(`
    SELECT ${EMPLOYEE_COLUMNS} FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    ${options.activeOnly ? "WHERE e.is_active = 1" : ""} ORDER BY e.name COLLATE NOCASE, e.id
  `).all() as EmployeeRow[]).map((row) => withPay(row, pay.get(row.id) ?? []));
}

export type EmployeeOption = { id: string; name: string; code: string | null; designation: string | null; isActive: boolean };

/** What an employee picker needs, nothing else. `include` keeps an inactive one that a document already names. */
export function listEmployeeOptions(businessId: string, userId: string, include?: string | null): EmployeeOption[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return (getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT id, name, code, designation, is_active AS isActive FROM employees WHERE is_active = 1 OR id = ? ORDER BY name COLLATE NOCASE, id
  `).all(include ?? "") as (Omit<EmployeeOption, "isActive"> & { isActive: number })[]).map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
}

/** What the end-of-service calculator starts from: every employee, those who left too. */
export function listEmployeesForSettlement(businessId: string, userId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return (getBusinessDb(businessId, userId).sqlite.prepare(`WITH ${EMPLOYEE_MONEY_CTE}
    SELECT e.id, e.name, e.code, e.joining_date AS joiningDate, e.leaving_date AS leavingDate, e.gratuity_eligible AS gratuityEligible, COALESCE(advanced.amount, 0) AS advanceBalanceMinor, COALESCE((
      SELECT SUM(pay.amount_minor) FROM employee_pay_items pay INNER JOIN payslip_items i ON i.id = pay.item_id AND i.kind = 'basic' WHERE pay.employee_id = e.id), 0) AS basicSalaryMinor
    FROM employees e LEFT JOIN advanced ON advanced.employee_id = e.id ORDER BY e.is_active DESC, e.name COLLATE NOCASE
  `).all() as { id: string; name: string; code: string | null; joiningDate: string | null; leavingDate: string | null; gratuityEligible: number; advanceBalanceMinor: number; basicSalaryMinor: number }[])
    .map((row) => ({ ...row, gratuityEligible: Boolean(row.gratuityEligible) }));
}

export type EmployeeListRow = {
  id: string;
  name: string;
  email: string | null;
  code: string | null;
  designation: string | null;
  department: string | null;
  payMethod: PayMethod;
  joiningDate: string | null;
  isActive: boolean;
  /** The first of the employee's documents to expire. */
  nextExpiry: string | null;
  monthlySalaryMinor: number;
  salaryDueMinor: number;
  advanceBalanceMinor: number;
};
export type EmployeeListQuery = { q?: string; status?: string; departmentId?: string; sort?: string; dir?: ListSortDir; page?: number; pageSize?: number };
/** A document counts as expiring this many days ahead: time to renew a visa or an Emirates ID. */
export const EXPIRY_NOTICE_DAYS = 60;
export type EmployeeListSummary = { unfilteredTotal: number; filteredTotal: number; activeCount: number; monthlySalaryMinor: number; salaryDueMinor: number; advanceBalanceMinor: number };

/** One page of employees, with what each is paid, owed and owes. */
export function listEmployeesPaginated(businessId: string, userId: string, query: EmployeeListQuery = {}) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const conditions: string[] = [];
  const values: unknown[] = [];
  if (query.status === "active" || query.status === "inactive") conditions.push(`e.is_active = ${query.status === "active" ? 1 : 0}`);
  if (query.status === "expiring") {
    conditions.push("e.is_active = 1 AND EXISTS (SELECT 1 FROM employee_documents x WHERE x.employee_id = e.id AND x.expiry_date <= ?)");
    values.push(addDaysIso(getBusinessTodayIso(), EXPIRY_NOTICE_DAYS));
  }
  if (query.departmentId) {
    conditions.push("e.department_id = ?");
    values.push(query.departmentId);
  }
  const pattern = buildLikePattern(query.q);
  if (pattern) {
    conditions.push("lower(CONCAT_WS(' ', e.name, e.code, e.designation, d.name, e.email, e.phone)) LIKE ? ESCAPE '\\'");
    values.push(pattern);
  }
  const from = `FROM employees e LEFT JOIN departments d ON d.id = e.department_id
    LEFT JOIN monthly ON monthly.employee_id = e.id LEFT JOIN due ON due.employee_id = e.id LEFT JOIN advanced ON advanced.employee_id = e.id
    ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}`;
  const summary = sqlite.prepare(`WITH ${EMPLOYEE_MONEY_CTE}
    SELECT COUNT(*) AS filteredTotal, COALESCE(SUM(e.is_active), 0) AS activeCount,
      COALESCE(SUM(CASE WHEN e.is_active = 1 THEN monthly.amount END), 0) AS monthlySalaryMinor,
      COALESCE(SUM(due.amount), 0) AS salaryDueMinor, COALESCE(SUM(advanced.amount), 0) AS advanceBalanceMinor ${from}`)
    .get(...values) as Omit<EmployeeListSummary, "unfilteredTotal">;
  const { offset, ...info } = resolvePage(summary.filteredTotal, query);
  const rows = (sqlite.prepare(`WITH ${EMPLOYEE_MONEY_CTE}
    SELECT e.id, e.name, e.email, e.code, e.designation, d.name AS department, e.pay_method AS payMethod, e.joining_date AS joiningDate, e.is_active AS isActive,
      (SELECT MIN(x.expiry_date) FROM employee_documents x WHERE x.employee_id = e.id) AS nextExpiry, COALESCE(monthly.amount, 0) AS monthlySalaryMinor, COALESCE(due.amount, 0) AS salaryDueMinor, COALESCE(advanced.amount, 0) AS advanceBalanceMinor
    ${from}
    ORDER BY ${resolveSortSql(query.sort, query.dir, {
      name: "e.name COLLATE NOCASE", code: "e.code COLLATE NOCASE", designation: "e.designation COLLATE NOCASE", department: "d.name COLLATE NOCASE",
      payMethod: "e.pay_method", joiningDate: "e.joining_date", salary: "COALESCE(monthly.amount, 0)", due: "COALESCE(due.amount, 0)", advances: "COALESCE(advanced.amount, 0)", status: "e.is_active",
      nextExpiry: "(SELECT MIN(x.expiry_date) FROM employee_documents x WHERE x.employee_id = e.id)",
    }, "e.name COLLATE NOCASE, e.id")}
    LIMIT ? OFFSET ?`).all(...values, info.pageSize, offset) as (Omit<EmployeeListRow, "isActive"> & { isActive: number })[]).map((row) => ({ ...row, isActive: Boolean(row.isActive) }));
  const { unfilteredTotal } = sqlite.prepare("SELECT COUNT(*) AS unfilteredTotal FROM employees").get() as { unfilteredTotal: number };
  return { rows, ...info, summary: { ...summary, unfilteredTotal } satisfies EmployeeListSummary };
}

export type EmployeeDocument = { id: string; type: EmployeeDocumentType; number: string | null; expiryDate: string | null };

/** The employee's documents (Emirates ID, visa…), in the order they were entered. */
export function listEmployeeDocuments(businessId: string, userId: string, employeeId: string): EmployeeDocument[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return getBusinessDb(businessId, userId).sqlite.prepare("SELECT id, type, number, expiry_date AS expiryDate FROM employee_documents WHERE employee_id = ? ORDER BY position, rowid").all(employeeId) as EmployeeDocument[];
}

/** The headline figures of an employee's page. */
export function getEmployeeFigures(businessId: string, userId: string, employeeId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const employee = readEmployee(sqlite, employeeId);
  if (!employee) throw new Error("Employee not found.");
  const money = sqlite.prepare(`WITH ${EMPLOYEE_MONEY_CTE}
    SELECT COALESCE((SELECT amount FROM due WHERE employee_id = @id), 0) AS salaryDueMinor, COALESCE((SELECT amount FROM advanced WHERE employee_id = @id), 0) AS advanceBalanceMinor`)
    .get({ id: employeeId }) as { salaryDueMinor: number; advanceBalanceMinor: number };
  const today = getBusinessTodayIso();
  const until = employee.leavingDate ?? today;
  const gratuity = employee.gratuityEligible && employee.joiningDate && employee.joiningDate <= until && employee.basicSalaryMinor > 0
    ? calculateUaeEosb({ joiningDate: employee.joiningDate, terminationDate: until, basicSalaryMinor: employee.basicSalaryMinor })
    : null;
  return { ...money, gratuity, gratuityProvisionMinor: availableGratuityProvision(sqlite, employeeId).availableMinor };
}

function assertCodeFree(sqlite: Sqlite, code: string, exceptId: string) {
  const taken = sqlite.prepare("SELECT name FROM employees WHERE lower(code) = lower(?) AND id <> ? LIMIT 1").get(code, exceptId) as { name: string } | undefined;
  if (taken) throw new Error(`Employee ID ${code} is already used by ${taken.name}.`);
}

/** Creates an employee, or saves all fields of one. */
export function saveEmployee(businessId: string, userId: string, input: EmployeeInput, customFieldValues?: Record<string, string>): string {
  assertSavePermission(businessId, userId, "payroll", input.id, "draft");
  const data = employeeInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = data.id || randomUUID();
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const current = data.id ? sqlite.prepare("SELECT code, department_id AS departmentId FROM employees WHERE id = ?").get(id) as { code: string | null; departmentId: string | null } | undefined : undefined;
    if (data.id && !current) throw new Error("Employee not found.");
    if (data.code && data.code !== current?.code) assertCodeFree(sqlite, data.code, id);
    const code = data.code ?? (current ? null : allocateNumber(sqlite, "employee"));
    if (data.departmentId && data.departmentId !== current?.departmentId) {
      const department = sqlite.prepare("SELECT is_active AS isActive FROM departments WHERE id = ?").get(data.departmentId) as { isActive: number } | undefined;
      if (!department) throw new Error("The department no longer exists. Choose another one.");
    }
    const values = [
      code, data.name, data.email, data.phone, data.address, data.designation, data.nationality, data.departmentId, data.joiningDate, data.leavingDate,
      data.payMethod, data.molPersonId, data.bankRoutingCode, data.iban?.replace(/\s+/g, "").toUpperCase() ?? null, data.gratuityEligible ? 1 : 0, data.notes, data.isActive ? 1 : 0, now,
    ];
    if (current) {
      sqlite.prepare(`UPDATE employees SET code = ?, name = ?, email = ?, phone = ?, address = ?, designation = ?, nationality = ?, department_id = ?, joining_date = ?, leaving_date = ?,
        pay_method = ?, mol_person_id = ?, bank_routing_code = ?, iban = ?, gratuity_eligible = ?, notes = ?, is_active = ?, updated_at = ? WHERE id = ?`).run(...values, id);
    } else {
      sqlite.prepare(`INSERT INTO employees (code, name, email, phone, address, designation, nationality, department_id, joining_date, leaving_date,
        pay_method, mol_person_id, bank_routing_code, iban, gratuity_eligible, notes, is_active, updated_at, id, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(...values, id, now);
    }
    sqlite.prepare("DELETE FROM employee_pay_items WHERE employee_id = ?").run(id);
    const itemExists = sqlite.prepare("SELECT kind FROM payslip_items WHERE id = ?");
    const addItem = sqlite.prepare("INSERT INTO employee_pay_items (id, employee_id, item_id, amount_minor, position) VALUES (?, ?, ?, ?, ?)");
    data.payItems.filter((row) => row.amountMinor > 0).forEach((row, index) => {
      const item = itemExists.get(row.itemId) as { kind: string | null } | undefined;
      if (!item) throw new Error("A salary item no longer exists. Choose another one.");
      if (item.kind === "advance") throw new Error("Record an advance under Advances: it is then deducted from the salary by itself.");
      addItem.run(randomUUID(), id, row.itemId, row.amountMinor, index + 1);
    });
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

/** Inactive employees are left out of the pay run and of pickers; their history stays. */
export function setEmployeesActive(businessId: string, userId: string, ids: readonly string[], active: boolean) {
  assertMutationPermission(businessId, userId, "payroll", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  const find = sqlite.prepare("SELECT name, code FROM employees WHERE id = ?");
  return runBatch(ids, (id) => {
    const employee = find.get(id) as { name: string; code: string | null } | undefined;
    if (!employee) throw new Error("Employee not found.");
    sqlite.prepare("UPDATE employees SET is_active = ?, updated_at = ? WHERE id = ?").run(active ? 1 : 0, new Date().toISOString(), id);
    recordActivity(businessId, {
      userId, action: "updated", entityType: "employee", entityId: id, entityNumber: employee.code || employee.name,
      summary: `${active ? "Activated" : "Deactivated"} employee "${employee.name}"`, sqlite,
    });
  }, (id) => (find.get(id) as { name: string } | undefined)?.name);
}
