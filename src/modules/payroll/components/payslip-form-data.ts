import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import { isPeriod, periodEnd } from "../payroll-periods";
import { getEmployee, listEmployeeOptions } from "../services/employee-service";
import { listPayslipAccounts } from "../services/payroll-accounts";
import { listPayslipItems } from "../services/payslip-item-service";
import { getPayslipDefaults, getPayslipWithLines } from "../services/payslip-service";
import type { PayslipFormValues } from "./payslip-form";
import { payslipFormLines } from "./payslip-form-lines";

function shared(businessId: string, userId: string, employeeId: string | null, usedItems: ReadonlySet<string> = new Set()) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = getBaseCurrency(sqlite);
  return {
    businessId, currency: currency.code, minorUnit: currency.minor_unit,
    accounts: listPayslipAccounts(sqlite),
    // An inactive item stays on the payslip that already has it.
    items: listPayslipItems(businessId, userId).filter((item) => item.isActive || usedItems.has(item.id)).map(({ id, name, type, accountId, kind }) => ({ id, name, type, accountId, kind })),
    employees: listEmployeeOptions(businessId, userId, employeeId).map((row) => ({ value: row.id, label: row.name, description: [row.code, row.designation].filter(Boolean).join(" · ") || undefined })),
  };
}

/** A new payslip; opened from the end-of-service calculator it also pays gratuity and leave, and offers the whole of any advance. */
export function newPayslipFormData(businessId: string, userId: string, query: { employeeId?: string; period?: string; date?: string; final?: boolean; gratuityMinor?: number; leaveMinor?: number }) {
  const data = shared(businessId, userId, query.employeeId ?? null);
  const period = isPeriod(query.period) ? query.period : getBusinessTodayIso().slice(0, 7);
  const employeeId = query.employeeId && data.employees.some((row) => row.value === query.employeeId) ? query.employeeId : "";
  const entitled = employeeId ? getEmployee(businessId, userId, employeeId)?.gratuityEligible : false;
  const settlement = [["gratuity", entitled ? query.gratuityMinor : 0], ["leave_salary", query.leaveMinor]].flatMap(([kind, amountMinor]) => {
    const item = data.items.find((row) => row.kind === kind);
    return item && typeof amountMinor === "number" && amountMinor > 0 ? [{ itemId: item.id, itemKind: item.kind, type: "earnings" as const, description: item.name, accountId: item.accountId, amountMinor, quantityMicros: null, advanceId: null }] : [];
  });
  const defaults = employeeId ? getPayslipDefaults(businessId, userId, employeeId, period, query.final && query.date ? { final: { lastDay: query.date, lines: settlement } } : {}) : null;
  const initial: PayslipFormValues = {
    employeeId, period, date: query.date || periodEnd(period), payslipNumber: "", notes: "",
    lines: defaults ? payslipFormLines(defaults.lines, data.minorUnit) : [],
  };
  return { ...data, initial, initialDefaults: defaults };
}

export function editPayslipFormData(businessId: string, userId: string, payslipId: string) {
  const record = getPayslipWithLines(businessId, userId, payslipId);
  if (!record) return null;
  const { payslip, lines } = record;
  const data = shared(businessId, userId, payslip.employeeId, new Set(lines.flatMap((line) => line.itemId ?? [])));
  const initial: PayslipFormValues = {
    employeeId: payslip.employeeId, period: payslip.period, date: payslip.date, payslipNumber: payslip.payslipNumber, notes: payslip.notes ?? "",
    lines: payslipFormLines(lines, data.minorUnit),
  };
  return {
    record,
    form: { ...data, payslipId, posted: payslip.documentStatus === "posted", initial, initialDefaults: record.employee.createdAt ? getPayslipDefaults(businessId, userId, payslip.employeeId, payslip.period, { excludePayslipId: payslipId }) : null },
  };
}
