import "server-only";

import { recordVersion } from "@/modules/shared/record-version";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import { getClosedUpTo } from "@/modules/accounting/services/financial-lock-service";
import { isPeriod, openDate, payslipDate } from "../payroll-periods";
import { NEXT_PAYSLIP, setLaterText } from "../payroll-text";
import { listEmployeeOptions } from "../services/employee-service";
import { workOutSettlement, type SettlementInput } from "../services/end-of-service-service";
import { listPayslipAccounts } from "../services/payroll-accounts";
import { closedNote } from "../services/payroll-lock";
import { listPayslipItems } from "../services/payslip-item-service";
import { getPayslipDefaults, getPayslipWithLines } from "../services/payslip-service";
import { canMakeFinalPayslip } from "../settlement";
import type { PayslipFormValues } from "./payslip-form";
import { payslipFormLines } from "./payslip-form-lines";

function shared(businessId: string, userId: string, employeeId: string | null, usedItems: ReadonlySet<string> = new Set()) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = getBaseCurrency(sqlite);
  return {
    businessId, currency: currency.code, minorUnit: currency.minor_unit, lockDate: getClosedUpTo(businessId, userId),
    accounts: listPayslipAccounts(sqlite),
    // An inactive item stays on the payslip that already has it.
    items: listPayslipItems(businessId, userId).filter((item) => item.isActive || usedItems.has(item.id)).map(({ id, name, type, accountId, kind, rateBasisPoints }) => ({ id, name, type, accountId, kind, rateBasisPoints })),
    employees: listEmployeeOptions(businessId, userId, employeeId).map((row) => ({ value: row.id, label: row.name, description: [row.code, row.designation].filter(Boolean).join(" · ") || undefined })),
  };
}

/** A new payslip. A final one starts with the lines its settlement shows (`workOutSettlement`). */
export function newPayslipFormData(businessId: string, userId: string, query: { employeeId?: string; period?: string; date?: string; final?: boolean } & SettlementInput) {
  const data = shared(businessId, userId, query.employeeId ?? null);
  const today = getBusinessTodayIso();
  const period = isPeriod(query.period) ? query.period : today.slice(0, 7);
  const employeeId = query.employeeId && data.employees.some((row) => row.value === query.employeeId) ? query.employeeId : "";
  const final = query.final && query.date && employeeId ? workOutSettlement(businessId, userId, employeeId, query.date, query) : null;
  const defaults = final ? final.defaults : employeeId ? getPayslipDefaults(businessId, userId, employeeId, period) : null;
  // An advance can only be taken back by a payslip of its day or later.
  const lastAdvance = defaults?.advances.filter((advance) => defaults.lines.some((line) => line.advanceId === advance.id)).map((advance) => advance.date).sort().at(-1);
  const initial: PayslipFormValues = {
    employeeId, period: final ? query.date!.slice(0, 7) : period, date: openDate(query.date || payslipDate(period, today, lastAdvance), today, data.lockDate), payslipNumber: "", notes: "",
    lines: defaults ? payslipFormLines(defaults.lines, data.minorUnit) : [],
  };
  // There is one already, or a posted month is to be put right first: the settlement page says which, and what to do.
  const isBlocked = Boolean(final && (!defaults || !canMakeFinalPayslip(final.settlement)));
  const leave = final?.settlement.leave;
  const leaveMissing = leave && leave.unusedDays === null && query.unusedDays === undefined && query.leaveMinor === undefined ? `${setLaterText(leave.setLater)} No unused leave is in this payslip.` : undefined;
  return { form: { ...data, today, initial, leaveMissing, initialDefaults: defaults, openedAt: final ? new Date().toISOString() : undefined }, isBlocked };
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
    form: { ...data, today: getBusinessTodayIso(), payslipId, posted: payslip.documentStatus === "posted", lastDay: payslip.lastDay, closed: payslip.documentStatus === "posted" ? closedNote(getBusinessDb(businessId, userId).sqlite, payslip.date, "Descriptions and notes", NEXT_PAYSLIP) : null, initial, initialDefaults: record.employee.createdAt ? getPayslipDefaults(businessId, userId, payslip.employeeId, payslip.period, { excludePayslipId: payslipId }) : null },
  };
}
