import type { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { addMinor } from "@/modules/accounting/calculations/money";
import type { SalaryItem } from "./pay-lines";

/** Reading what employees are paid every month; salary-service.ts changes it. */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

export type Salary = {
  id: string;
  employeeId: string;
  /** The first month it is paid for, "2026-12". */
  fromPeriod: string;
  reason: string | null;
  /** What payslips already posted fall short of it is paid with the next one. */
  payDifference: boolean;
  /** What payslips already posted paid above it comes off the next ones. */
  takeBack: boolean;
  createdAt: string;
  items: SalaryItem[];
};

export const thisPeriod = () => getBusinessTodayIso().slice(0, 7);
export const earned = (items: readonly SalaryItem[]) => addMinor(items.filter((item) => item.type === "earnings").map((item) => item.amountMinor));

/** Every salary of the given employee, or of all of them, oldest first, in two queries. */
export function readSalaries(sqlite: Sqlite, employeeId?: string) {
  const where = employeeId ? "WHERE s.employee_id = ?" : "";
  const params = employeeId ? [employeeId] : [];
  const salaries = sqlite.prepare(`SELECT s.id, s.employee_id AS employeeId, s.from_period AS fromPeriod, s.reason, s.pay_difference AS payDifference, s.take_back AS takeBack, s.created_at AS createdAt FROM employee_salaries s ${where} ORDER BY s.from_period`).all(...params) as (Omit<Salary, "items" | "payDifference" | "takeBack"> & { payDifference: number; takeBack: number })[];
  const items = sqlite.prepare(`
    SELECT pay.salary_id AS salaryId, pay.item_id AS itemId, i.name, i.type, i.kind, i.account_id AS accountId, pay.amount_minor AS amountMinor
    FROM employee_salary_items pay INNER JOIN payslip_items i ON i.id = pay.item_id ${employeeId ? "INNER JOIN employee_salaries s ON s.id = pay.salary_id" : ""} ${where}
    ORDER BY i.type DESC, pay.position, i.position
  `).all(...params) as (SalaryItem & { salaryId: string })[];
  const itemsOf = new Map<string, SalaryItem[]>();
  for (const { salaryId, ...item } of items) itemsOf.set(salaryId, [...(itemsOf.get(salaryId) ?? []), item]);
  const byEmployee = new Map<string, Salary[]>();
  for (const salary of salaries) byEmployee.set(salary.employeeId, [...(byEmployee.get(salary.employeeId) ?? []), { ...salary, payDifference: Boolean(salary.payDifference), takeBack: Boolean(salary.takeBack), items: itemsOf.get(salary.id) ?? [] }]);
  return byEmployee;
}

/** The salary valid in a month: the latest that has started; none before the first. */
export const salaryFor = (salaries: readonly Salary[], period: string): Salary | undefined => salaries.findLast((salary) => salary.fromPeriod <= period);
