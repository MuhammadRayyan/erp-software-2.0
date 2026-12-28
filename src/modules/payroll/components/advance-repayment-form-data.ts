import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBaseCurrency } from "@/modules/currency/currency";
import { listOpenAdvances } from "../services/advance-service";
import { listEmployeeOptions } from "../services/employee-service";
import { listPayrollBankAccounts } from "../services/payroll-accounts";

/** What the receipt form of an employee needs: whoever still owes an advance, active or not, then the other employees. */
export function advanceRepaymentFormData(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = getBaseCurrency(sqlite);
  const advances = listOpenAdvances(businessId, userId);
  const active = listEmployeeOptions(businessId, userId);
  const known = new Set(active.map((employee) => employee.id));
  const left = sqlite.prepare("SELECT id, name FROM employees WHERE id IN (SELECT value FROM json_each(?)) ORDER BY name COLLATE NOCASE")
    .all(JSON.stringify([...new Set(advances.map((advance) => advance.employeeId))].filter((id) => !known.has(id)))) as { id: string; name: string }[];
  return {
    currency: currency.code,
    minorUnit: currency.minor_unit,
    employees: [...active, ...left].map(({ id, name }) => ({ id, name })),
    advances: advances.map(({ id, advanceNumber, employeeId, date, amountMinor, balanceMinor }) => ({ id, advanceNumber, employeeId, date, amountMinor, balanceMinor })),
    bankAccounts: listPayrollBankAccounts(sqlite).map(({ id, name }) => ({ id, name })),
  };
}
