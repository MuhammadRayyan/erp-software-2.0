import "server-only";

import { recordVersion } from "@/modules/shared/record-version";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { getBaseCurrency } from "@/modules/currency/currency";
import { shiftPeriod } from "../payroll-periods";
import { getAdvance } from "../services/advance-service";
import { listEmployeeOptions } from "../services/employee-service";
import { listPayrollBankAccounts } from "../services/payroll-accounts";
import type { AdvanceFormValues } from "./advance-form";
import { amountText } from "./money-text";

/** What the new and edit pages of an advance give the form. */
export function advanceFormData(businessId: string, userId: string, options: { advanceId?: string; employeeId?: string; /** Of a new one: what is known already, from a bank statement line. */ date?: string; amount?: string; bankAccountId?: string; reference?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = getBaseCurrency(sqlite);
  const advance = options.advanceId ? getAdvance(businessId, userId, options.advanceId)?.advance ?? null : null;
  if (options.advanceId && !advance) return null;
  const accounts = listPayrollBankAccounts(sqlite, advance?.bankAccountId);
  const today = getBusinessTodayIso();
  const deductFrom = advance?.deductFrom ?? today.slice(0, 7);
  const usual = advance ? undefined : accounts.length === 1 ? accounts[0].id
    : sqlite.prepare("SELECT bank_account_id FROM employee_advances WHERE document_status = 'posted' AND bank_account_id IS NOT NULL ORDER BY posted_at DESC, rowid DESC LIMIT 1").pluck().get();
  const initial: AdvanceFormValues = advance
    ? {
      version: recordVersion(businessId, userId, "employee_advances", advance.id),
      employeeId: advance.employeeId, date: advance.date, amount: amountText(advance.amountMinor, currency.minor_unit), bankAccountId: advance.bankAccountId ?? "",
      monthly: amountText(advance.monthlyDeductionMinor, currency.minor_unit), deductFrom: "", reference: advance.reference ?? "", notes: advance.notes ?? "",
    }
    : {
      employeeId: options.employeeId ?? "", date: options.date ?? today, amount: options.amount ?? "", bankAccountId: accounts.find((account) => account.id === (options.bankAccountId ?? usual))?.id ?? "",
      monthly: "", deductFrom: "", reference: options.reference ?? "", notes: "",
    };
  // A posted payslip takes nothing more, so the next deduction waits for the month after it.
  const paid = sqlite.prepare("SELECT employee_id AS id, MAX(period) AS period FROM payslips WHERE period >= ? AND document_status = 'posted' GROUP BY employee_id").all(deductFrom) as { id: string; period: string }[];
  return {
    advance,
    form: {
      businessId, advanceId: options.advanceId, status: advance?.status === "posted" ? "posted" as const : "draft" as const, initial, currency: currency.code, minorUnit: currency.minor_unit, approvalLimit: approvalLimit(businessId, userId, "supplier_payment"),
      deductFrom, recoveredMinor: advance ? advance.deductedMinor + advance.repaidMinor : 0, nextSalary: Object.fromEntries(paid.map((row) => [row.id, shiftPeriod(row.period, 1)])),
      employees: listEmployeeOptions(businessId, userId, advance?.employeeId ?? options.employeeId).map((row) => ({ value: row.id, label: row.name, description: [row.code, row.designation].filter(Boolean).join(" · ") || undefined })),
      bankAccounts: accounts.map((account) => ({ value: account.id, label: account.name })),
    },
  };
}
