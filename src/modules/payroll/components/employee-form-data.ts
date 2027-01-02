import "server-only";

import { recordVersion } from "@/modules/shared/record-version";
import { getBusinessDb } from "@/core/db/business";
import { getBaseCurrency } from "@/modules/currency/currency";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listDepartments } from "../services/department-service";
import { getEmployee, listEmployeeDocuments } from "../services/employee-service";
import { listEmployeeSalaries } from "../services/salary-service";
import type { EmployeeFormValues } from "./employee-form";
import { salaryItemOptions } from "./salary-dialog-data";

/** The salary valid now and the next one entered ahead; `from`: its first month, of one still to come. */
function salariesNow(salaries: ReturnType<typeof listEmployeeSalaries>) {
  const [now, next] = [salaries.find((row) => row.state === "current"), salaries.findLast((row) => row.state === "coming")];
  return [now, next].flatMap((row) => (row ? [{ monthlyMinor: row.monthlyMinor, from: row === next ? row.fromPeriod : null }] : []));
}

/** What the new and edit pages of an employee give the form. */
export function employeeFormData(businessId: string, userId: string, employeeId?: string) {
  const currency = getBaseCurrency(getBusinessDb(businessId, userId).sqlite);
  const employee = employeeId ? getEmployee(businessId, userId, employeeId) : null;
  if (employeeId && !employee) return null;
  const items = salaryItemOptions(businessId, userId);
  const first = ["item-basic-salary", "item-housing-allowance", "item-transport-allowance"].filter((id) => items.some((item) => item.id === id));
  const initial: EmployeeFormValues = {
    version: employeeId && recordVersion(businessId, userId, "employees", employeeId),
    name: employee?.name ?? "", code: employee?.code ?? "", designation: employee?.designation ?? "", nationality: employee?.nationality ?? "", dateOfBirth: employee?.dateOfBirth ?? "", departmentId: employee?.departmentId ?? "",
    joiningDate: employee?.joiningDate ?? "", leavingDate: employee?.leavingDate ?? "", email: employee?.email ?? "", phone: employee?.phone ?? "", address: employee?.address ?? "",
    payMethod: employee?.payMethod ?? "wps", molPersonId: employee?.molPersonId ?? "", bankRoutingCode: employee?.bankRoutingCode ?? "", iban: employee?.iban ?? "",
    gratuityEligible: employee?.gratuityEligible ?? true, annualLeaveDays: String(employee?.annualLeaveDays ?? 30), notes: employee?.notes ?? "", isActive: employee?.isActive ?? true,
    // Later salaries are entered with "Change salary", so that the ones before stay.
    payItems: employee ? [] : first.map((itemId) => ({ itemId, amount: "" })),
    documents: employeeId ? listEmployeeDocuments(businessId, userId, employeeId).map((row) => ({ type: row.type, number: row.number ?? "", expiryDate: row.expiryDate ?? "" })) : [],
  };
  const customFields = listCustomFieldDefinitions(businessId, userId, "employee").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  return {
    employee,
    form: {
      businessId, employeeId, initial, items, salaries: employeeId ? salariesNow(listEmployeeSalaries(businessId, userId, employeeId)) : undefined, customFields, currency: currency.code, minorUnit: currency.minor_unit,
      departments: listDepartments(businessId, userId).filter((row) => row.isActive || row.id === employee?.departmentId).map((row) => ({ value: row.id, label: row.name })),
      customFieldValues: employeeId && customFields.length ? getCustomFieldValuesForEntities(businessId, userId, "employee", [employeeId]).get(employeeId) ?? {} : {},
    },
  };
}
