import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBaseCurrency } from "@/modules/currency/currency";
import { getCustomFieldValuesForEntities, listCustomFieldDefinitions } from "@/modules/custom-fields/custom-field-service";
import { listDepartments } from "../services/department-service";
import { getEmployee, listEmployeeDocuments } from "../services/employee-service";
import { listPayslipItems } from "../services/payslip-item-service";
import type { EmployeeFormValues } from "./employee-form";
import { amountText } from "./money-text";

/** What the new and edit pages of an employee give the form. */
export function employeeFormData(businessId: string, userId: string, employeeId?: string) {
  const currency = getBaseCurrency(getBusinessDb(businessId, userId).sqlite);
  const employee = employeeId ? getEmployee(businessId, userId, employeeId) : null;
  if (employeeId && !employee) return null;
  const used = new Set(employee?.payItems.map((row) => row.itemId));
  // Gratuity, leave salary and advances are never part of a normal month.
  const items = listPayslipItems(businessId, userId)
    .filter((item) => used.has(item.id) || (item.isActive && !item.isVariable && !["gratuity", "leave_salary", "advance"].includes(item.kind ?? "")))
    .map(({ id, name, type }) => ({ id, name, type }));
  const first = ["item-basic-salary", "item-housing-allowance", "item-transport-allowance"].filter((id) => items.some((item) => item.id === id));
  const initial: EmployeeFormValues = {
    name: employee?.name ?? "", code: employee?.code ?? "", designation: employee?.designation ?? "", nationality: employee?.nationality ?? "", departmentId: employee?.departmentId ?? "",
    joiningDate: employee?.joiningDate ?? "", leavingDate: employee?.leavingDate ?? "", email: employee?.email ?? "", phone: employee?.phone ?? "", address: employee?.address ?? "",
    payMethod: employee?.payMethod ?? "wps", molPersonId: employee?.molPersonId ?? "", bankRoutingCode: employee?.bankRoutingCode ?? "", iban: employee?.iban ?? "",
    gratuityEligible: employee?.gratuityEligible ?? true, notes: employee?.notes ?? "", isActive: employee?.isActive ?? true,
    payItems: employee?.payItems.length
      ? employee.payItems.map((row) => ({ itemId: row.itemId, amount: amountText(row.amountMinor, currency.minor_unit) }))
      : first.map((itemId) => ({ itemId, amount: "" })),
    documents: employeeId ? listEmployeeDocuments(businessId, userId, employeeId).map((row) => ({ type: row.type, number: row.number ?? "", expiryDate: row.expiryDate ?? "" })) : [],
  };
  const customFields = listCustomFieldDefinitions(businessId, userId, "employee").map(({ id, name, fieldType, selectOptions, isRequired }) => ({ id, name, fieldType, selectOptions, isRequired }));
  return {
    employee,
    form: {
      businessId, employeeId, initial, items, customFields, currency: currency.code, minorUnit: currency.minor_unit,
      departments: listDepartments(businessId, userId).filter((row) => row.isActive || row.id === employee?.departmentId).map((row) => ({ value: row.id, label: row.name })),
      customFieldValues: employeeId && customFields.length ? getCustomFieldValuesForEntities(businessId, userId, "employee", [employeeId]).get(employeeId) ?? {} : {},
    },
  };
}
