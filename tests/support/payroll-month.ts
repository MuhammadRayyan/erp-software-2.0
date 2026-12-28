import { periodEnd } from "../../src/modules/payroll/payroll-periods";
import { getPayrollMonth, savePayrollMonth, type MonthResult } from "../../src/modules/payroll/services/payroll-month-service";

/** Posts the month's payslips of the given employees with the net pay the month shows, as its page does. Import it after setting ERP_DATA_DIR. */
export function saveMonth(businessId: string, userId: string, period: string, employeeIds: readonly string[], options: { date?: string; post?: boolean; setGratuityAside?: boolean } = {}): MonthResult {
  const shown = new Map(getPayrollMonth(businessId, userId, period).rows.filter((row) => !row.isExtra).map((row) => [row.employeeId, row.netMinor]));
  return savePayrollMonth(businessId, userId, { period, date: periodEnd(period), rows: employeeIds.map((employeeId) => ({ employeeId, netMinor: shown.get(employeeId) ?? 0 })), ...options });
}
