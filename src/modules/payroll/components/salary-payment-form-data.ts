import "server-only";

import { cashInHand } from "@/modules/banking/cash-in-hand";
import { recordVersion } from "@/modules/shared/record-version";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { approvalLimit } from "@/modules/approvals/approval-policy";
import { getBaseCurrency } from "@/modules/currency/currency";
import { listPayrollBankAccounts } from "../services/payroll-accounts";
import { getClosedUpTo } from "@/modules/accounting/services/financial-lock-service";
import type { PayMethod } from "../payroll-input";
import { openDate } from "../payroll-periods";
import { readPaidTooMuch } from "../services/corrections";
import { closedNote } from "../services/payroll-lock";
import { getSalaryPayment, listUnpaidPayslips, usualAccounts } from "../services/salary-payment-service";
import type { PayableRow } from "./salary-payment-form";

/**
 * What the new and edit pages of a salary payment give the form: every payslip
 * with something left to pay, and which are ticked. A new one ticks the asked
 * payslips or month; opened on its own, the latest month still to be paid;
 * on the page of a new payment, no one.
 */
export function salaryPaymentFormData(businessId: string, userId: string, options: { paymentId?: string; payslipIds?: string[]; month?: string; payMethod?: PayMethod; date?: string; bankAccountId?: string; reference?: string; /** Nobody ticked: the person picks. */ untouched?: boolean }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const currency = getBaseCurrency(sqlite);
  const record = options.paymentId ? getSalaryPayment(businessId, userId, options.paymentId) : null;
  if (options.paymentId && !record) return null;
  const mine = new Map(record?.lines.map((line) => [line.payslipId, line]));
  const today = getBusinessTodayIso();
  const asked = new Set(options.payslipIds);
  const unpaid = listUnpaidPayslips(businessId, userId);
  const month = options.month ?? unpaid.find((row) => row.period <= today.slice(0, 7))?.period;
  // One that pays days after somebody left is put right first; asked for by itself it can still be paid.
  const tooMuch = new Set([...readPaidTooMuch(sqlite).values()].flat().map((entry) => entry.payslipId));
  const wanted = (row: { id: string; period: string; payMethod: PayMethod }) => (record || options.untouched ? false : asked.size ? asked.has(row.id) : row.period === month && !tooMuch.has(row.id) && (!options.payMethod || row.payMethod === options.payMethod));
  const rows: PayableRow[] = [
    ...(record?.lines ?? []).map((line) => ({
      payslipId: line.payslipId, payslipNumber: line.payslipNumber, period: line.period, employeeName: line.employeeName, employeeCode: line.employeeCode, department: null, payMethod: line.payMethod,
      payableMinor: line.payableMinor, amountMinor: line.amountMinor, ticked: true,
    })),
    ...unpaid.filter((row) => !mine.has(row.id)).map((row) => ({
      payslipId: row.id, payslipNumber: row.payslipNumber, period: row.period, employeeName: row.employeeName, employeeCode: row.employeeCode, department: row.department, payMethod: row.payMethod,
      payableMinor: row.balanceMinor, amountMinor: row.balanceMinor, ticked: wanted(row),
    })),
  ];
  // What was asked for comes first.
  rows.sort((a, b) => Number(b.ticked) - Number(a.ticked));
  const accounts = listPayrollBankAccounts(sqlite, record?.payment.bankAccountId);
  const lockDate = getClosedUpTo(businessId, userId);
  const isPosted = record?.payment.status === "posted";
  return {
    payment: record?.payment ?? null,
    lines: record?.lines ?? [],
    form: {
      businessId, paymentId: options.paymentId, status: isPosted ? "posted" as const : "draft" as const, lockDate, closed: isPosted ? closedNote(sqlite, record!.payment.date, "Reference and notes") : null, rows, currency: currency.code, minorUnit: currency.minor_unit, approvalLimit: approvalLimit(businessId, userId, "supplier_payment"),
      bankAccounts: accounts.map((account) => ({ value: account.id, label: account.name })),
      cash: cashInHand(businessId, userId),
      // Of a new one, until an account is chosen: it follows who is ticked.
      usualAccounts: record ? undefined : usualAccounts(sqlite, accounts),
      initial: { version: options.paymentId && recordVersion(businessId, userId, "salary_payments", options.paymentId), date: record?.payment.date ?? options.date ?? openDate(today, today, lockDate), bankAccountId: record?.payment.bankAccountId ?? accounts.find((account) => account.id === options.bankAccountId)?.id ?? "", reference: record?.payment.reference ?? options.reference ?? "", notes: record?.payment.notes ?? "" },
    },
  };
}
