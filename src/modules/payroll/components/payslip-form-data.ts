import "server-only";

import { recordVersion } from "@/modules/shared/record-version";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import { isPeriod, periodEnd } from "../payroll-periods";
import { getEmployee, listEmployeeOptions } from "../services/employee-service";
import { getSettlement } from "../services/end-of-service-service";
import { netOf } from "../services/pay-lines";
import { listPayslipAccounts } from "../services/payroll-accounts";
import { listPayslipItems } from "../services/payslip-item-service";
import { getPayslipDefaults, getPayslipWithLines } from "../services/payslip-service";
import { settlementAmounts } from "../settlement";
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
export function newPayslipFormData(businessId: string, userId: string, query: {
  employeeId?: string; period?: string; date?: string; final?: boolean;
  /** Final payslip: the days the settlement was worked out with, and from them the amounts, or the amounts themselves. */
  unpaidDays?: number; unusedDays?: number; gratuityMinor?: number; leaveMinor?: number;
}) {
  const data = shared(businessId, userId, query.employeeId ?? null);
  const period = isPeriod(query.period) ? query.period : getBusinessTodayIso().slice(0, 7);
  const employeeId = query.employeeId && data.employees.some((row) => row.value === query.employeeId) ? query.employeeId : "";
  const entitled = employeeId ? getEmployee(businessId, userId, employeeId)?.gratuityEligible : false;
  const settled = query.final && query.date && employeeId && query.unusedDays !== undefined ? getSettlement(businessId, userId, employeeId, query.date) : null;
  const amounts = settled?.joiningDate && settled.basicSalaryMinor && settled.joiningDate <= query.date!
    ? settlementAmounts({ ...settled, joiningDate: settled.joiningDate }, { lastDay: query.date!, unpaidDays: query.unpaidDays ?? 0, unusedDays: query.unusedDays! }) : null;
  const settlement = [["gratuity", entitled ? amounts?.gratuityMinor ?? query.gratuityMinor : 0], ["leave_salary", amounts?.leaveMinor ?? query.leaveMinor]].flatMap(([kind, amountMinor]) => {
    const item = data.items.find((row) => row.kind === kind);
    return item && typeof amountMinor === "number" && amountMinor > 0 ? [{ itemId: item.id, itemKind: item.kind, type: "earnings" as const, description: item.name, accountId: item.accountId, amountMinor, quantityMicros: null, advanceId: null }] : [];
  });
  const defaults = employeeId ? getPayslipDefaults(businessId, userId, employeeId, period, query.final && query.date ? { final: { lastDay: query.date, lines: settlement } } : {}) : null;
  const initial: PayslipFormValues = {
    employeeId, period, date: query.date || periodEnd(period), payslipNumber: "", notes: "",
    lines: defaults ? payslipFormLines(defaults.lines, data.minorUnit) : [],
  };
  // The month was posted for longer than they worked, and the settlement does not cover it: that payslip is the one to correct.
  const tooMuch = query.final && defaults && (netOf(defaults.lines) < 0 || !defaults.lines.some((line) => line.type === "earnings")) ? defaults.existing.find((payslip) => payslip.status === "posted") ?? null : null;
  return { form: { ...data, initial, initialDefaults: defaults }, correctInstead: tooMuch && { id: tooMuch.id, number: tooMuch.number } };
}

export function editPayslipFormData(businessId: string, userId: string, payslipId: string) {
  const record = getPayslipWithLines(businessId, userId, payslipId);
  if (!record) return null;
  const { payslip, lines } = record;
  const data = shared(businessId, userId, payslip.employeeId, new Set(lines.flatMap((line) => line.itemId ?? [])));
  const initial: PayslipFormValues = {
    version: recordVersion(businessId, userId, "payslips", payslipId),
    employeeId: payslip.employeeId, period: payslip.period, date: payslip.date, payslipNumber: payslip.payslipNumber, notes: payslip.notes ?? "",
    lines: payslipFormLines(lines, data.minorUnit),
  };
  return {
    record,
    form: { ...data, payslipId, posted: payslip.documentStatus === "posted", initial, initialDefaults: record.employee.createdAt ? getPayslipDefaults(businessId, userId, payslip.employeeId, payslip.period, { excludePayslipId: payslipId }) : null },
  };
}
