import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import type { EmployeeRecord } from "../services/employee-service";
import { gratuityPaidByEmployee } from "../services/gratuity-accrual-service";
import { listPayslipItems } from "../services/payslip-item-service";
import { readSalaries } from "../services/salary-records";
import { nextOpenPeriod } from "../services/salary-service";
import { unpaidDaysUntil } from "../services/unpaid-days";

/** The payslip items a monthly salary can be made of: gratuity, leave salary and advances never are. */
export function salaryItemOptions(businessId: string, userId: string, used: ReadonlySet<string> = new Set()) {
  return listPayslipItems(businessId, userId)
    .filter((item) => used.has(item.id) || (item.isActive && !item.isVariable && !["gratuity", "leave_salary", "salary_difference", "advance"].includes(item.kind ?? "")))
    .map(({ id, name, type, kind }) => ({ id, name, type, kind }));
}

/** What the salary dialog of an employee starts from. A new salary starts in the first month without a posted payslip. */
export function salaryDialogData(businessId: string, userId: string, employee: EmployeeRecord) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = getBaseCurrency(sqlite);
  const today = getBusinessTodayIso();
  const usedItems = sqlite.prepare("SELECT DISTINCT x.item_id FROM employee_salaries s INNER JOIN employee_salary_items x ON x.salary_id = s.id WHERE s.employee_id = ?").pluck().all(employee.id) as string[];
  const until = employee.leavingDate && employee.leavingDate < today ? employee.leavingDate : today;
  const paid = gratuityPaidByEmployee(sqlite, "9999-12-31").get(employee.id);
  const gratuity = { until, unpaidDays: unpaidDaysUntil(sqlite, today, { employeeId: employee.id }).get(employee.id) ?? 0, paidMinor: paid?.amount ?? 0, isSettled: paid?.settled ?? false };
  return {
    businessId, currency: currency.code, minorUnit: currency.minor_unit,
    employee: { id: employee.id, name: employee.name, joiningDate: employee.joiningDate, gratuityEligible: employee.gratuityEligible, gratuity },
    items: salaryItemOptions(businessId, userId, new Set(usedItems)),
    salaries: (readSalaries(sqlite, employee.id).get(employee.id) ?? []).map(({ id, fromPeriod, reason, payDifference, takeBack, items }) => ({ id, fromPeriod, reason, payDifference, takeBack, items })),
    fromPeriod: !employee.payItems.length && !employee.firstSalary && employee.joiningDate ? employee.joiningDate.slice(0, 7) : nextOpenPeriod(sqlite, employee.id),
  };
}
