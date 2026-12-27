import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { getBaseCurrency } from "@/modules/currency/currency";
import { getAdvance } from "../services/advance-service";
import { listEmployeeOptions } from "../services/employee-service";
import { listPayrollBankAccounts } from "../services/payroll-accounts";
import type { AdvanceFormValues } from "./advance-form";
import { amountText } from "./money-text";

/** What the new and edit pages of an advance give the form. */
export function advanceFormData(businessId: string, userId: string, options: { advanceId?: string; employeeId?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = getBaseCurrency(sqlite);
  const advance = options.advanceId ? getAdvance(businessId, userId, options.advanceId)?.advance ?? null : null;
  if (options.advanceId && !advance) return null;
  const accounts = listPayrollBankAccounts(sqlite, advance?.bankAccountId);
  const today = getBusinessTodayIso();
  const initial: AdvanceFormValues = advance
    ? {
      employeeId: advance.employeeId, date: advance.date, amount: amountText(advance.amountMinor, currency.minor_unit), bankAccountId: advance.bankAccountId ?? "",
      repay: advance.monthlyDeductionMinor ? "monthly" : "next", monthly: amountText(advance.monthlyDeductionMinor, currency.minor_unit), deductFrom: advance.deductFrom,
      reference: advance.reference ?? "", notes: advance.notes ?? "",
    }
    : { employeeId: options.employeeId ?? "", date: today, amount: "", bankAccountId: accounts.length === 1 ? accounts[0].id : "", repay: "next", monthly: "", deductFrom: today.slice(0, 7), reference: "", notes: "" };
  return {
    advance,
    form: {
      businessId, advanceId: options.advanceId, status: advance?.status === "posted" ? "posted" as const : "draft" as const, initial, currency: currency.code, minorUnit: currency.minor_unit,
      employees: listEmployeeOptions(businessId, userId, advance?.employeeId ?? options.employeeId).map((row) => ({ value: row.id, label: row.name, description: [row.code, row.designation].filter(Boolean).join(" · ") || undefined })),
      bankAccounts: accounts.map((account) => ({ value: account.id, label: account.name })),
    },
  };
}
