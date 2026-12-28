import "server-only";

import type { DocumentListSource } from "@/modules/documents/lists/document-list-query";
import { advanceRecoveredSql, payslipPaidSql } from "./services/payroll-sql";
import type { PayslipPayStatus } from "./services/payslip-service";

/** The payroll document lists: paged, filtered and totalled by the database like every other (document-list-query.ts). */

export type PayslipListRow = {
  id: string;
  number: string;
  period: string;
  date: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string | null;
  grossMinor: number;
  deductionsMinor: number;
  netMinor: number;
  balanceMinor: number;
  status: PayslipPayStatus;
};

const PAID = payslipPaidSql("d");
const PAYSLIP_STATUS = `CASE WHEN d.document_status <> 'posted' THEN d.document_status WHEN ${PAID} >= d.net_amount_minor THEN 'paid' WHEN ${PAID} > 0 THEN 'partially_paid' ELSE 'unpaid' END`;
const PAYSLIP_BALANCE = `CASE WHEN d.document_status = 'posted' THEN d.net_amount_minor - ${PAID} ELSE 0 END`;
const EMPLOYEE_JOIN = "INNER JOIN employees p ON p.id = d.employee_id";

const payslipList: DocumentListSource<PayslipListRow> = {
  scope: "payroll",
  table: "payslips",
  joins: EMPLOYEE_JOIN,
  columns: {
    id: "d.id", number: "d.payslip_number", period: "d.period", date: "d.date", employeeId: "p.id", employeeName: "p.name", employeeCode: "p.code",
    grossMinor: "d.gross_amount_minor", deductionsMinor: "d.deductions_minor", netMinor: "d.net_amount_minor", balanceMinor: PAYSLIP_BALANCE, status: PAYSLIP_STATUS,
  },
  search: ["d.payslip_number", "p.name", "p.code", "p.designation"],
  // "type" holds the month: the lists share one set of address keys.
  filters: { employeeId: "d.employee_id = ?", departmentId: "p.department_id = ?", status: `${PAYSLIP_STATUS} = ?`, type: "d.period = ?", from: "d.date >= ?", to: "d.date <= ?" },
  sort: {
    number: "d.payslip_number", period: "d.period", date: "d.date", employeeName: "p.name COLLATE NOCASE",
    grossMinor: "d.gross_amount_minor", deductionsMinor: "d.deductions_minor", netMinor: "d.net_amount_minor", balanceMinor: PAYSLIP_BALANCE, status: PAYSLIP_STATUS,
  },
  orderBy: "d.period DESC, p.name COLLATE NOCASE, d.rowid DESC",
  // Void payslips are not pay; drafts are counted beside the total.
  totals: { counted: (status) => (status === "void" ? "1" : "d.document_status <> 'void'"), amounts: { net: "d.net_amount_minor", balance: PAYSLIP_BALANCE } },
  options: {
    periods: "SELECT DISTINCT period AS value, period AS label FROM payslips ORDER BY period DESC",
    departments: "SELECT id AS value, name AS label FROM departments WHERE id IN (SELECT department_id FROM employees) ORDER BY name COLLATE NOCASE",
  },
};

export type AdvanceListRow = {
  id: string;
  number: string;
  date: string;
  employeeId: string;
  employeeName: string;
  account: string | null;
  amountMinor: number;
  monthlyMinor: number | null;
  recoveredMinor: number;
  balanceMinor: number;
  status: "draft" | "open" | "settled" | "void";
};

const RECOVERED = advanceRecoveredSql("d");
const ADVANCE_STATUS = `CASE WHEN d.document_status <> 'posted' THEN d.document_status WHEN ${RECOVERED} >= d.amount_minor THEN 'settled' ELSE 'open' END`;
const ADVANCE_BALANCE = `CASE WHEN d.document_status = 'posted' THEN d.amount_minor - ${RECOVERED} ELSE 0 END`;

const advanceList: DocumentListSource<AdvanceListRow> = {
  scope: "payroll",
  table: "employee_advances",
  joins: `${EMPLOYEE_JOIN} LEFT JOIN bank_accounts ba ON ba.id = d.bank_account_id`,
  columns: {
    id: "d.id", number: "d.advance_number", date: "d.date", employeeId: "p.id", employeeName: "p.name", account: "ba.name", amountMinor: "d.amount_minor",
    monthlyMinor: "d.monthly_deduction_minor", recoveredMinor: RECOVERED, balanceMinor: ADVANCE_BALANCE, status: ADVANCE_STATUS,
  },
  search: ["d.advance_number", "d.reference", "p.name", "p.code"],
  filters: { employeeId: "d.employee_id = ?", status: `${ADVANCE_STATUS} = ?`, from: "d.date >= ?", to: "d.date <= ?" },
  sort: {
    number: "d.advance_number", date: "d.date", employeeName: "p.name COLLATE NOCASE", account: "ba.name COLLATE NOCASE", amountMinor: "d.amount_minor",
    monthlyMinor: "d.monthly_deduction_minor", recoveredMinor: RECOVERED, balanceMinor: ADVANCE_BALANCE, status: ADVANCE_STATUS,
  },
  orderBy: "d.date DESC, d.rowid DESC",
  totals: { counted: () => "d.document_status = 'posted'", amounts: { amount: "d.amount_minor", balance: ADVANCE_BALANCE } },
  options: {},
};

export type SalaryPaymentListRow = {
  id: string;
  number: string;
  date: string;
  account: string;
  reference: string | null;
  employeeCount: number;
  /** The one employee it pays, when there is only one. */
  employeeName: string | null;
  /** The months it pays, "2026-12" or several. */
  periods: string;
  totalMinor: number;
  status: "draft" | "posted" | "void";
};

const LINES = "FROM salary_payment_lines l INNER JOIN payslips s ON s.id = l.payslip_id INNER JOIN employees e ON e.id = s.employee_id WHERE l.payment_id = d.id";
const EMPLOYEE_COUNT = `(SELECT COUNT(DISTINCT e.id) ${LINES})`;

const salaryPaymentList: DocumentListSource<SalaryPaymentListRow> = {
  scope: "payroll",
  table: "salary_payments",
  joins: "INNER JOIN bank_accounts ba ON ba.id = d.bank_account_id",
  columns: {
    id: "d.id", number: "d.payment_number", date: "d.date", account: "ba.name", reference: "d.reference", employeeCount: EMPLOYEE_COUNT,
    employeeName: `(SELECT MIN(e.name) ${LINES} HAVING COUNT(DISTINCT e.id) = 1)`, periods: `(SELECT GROUP_CONCAT(DISTINCT s.period) ${LINES})`, totalMinor: "d.total_minor", status: "d.document_status",
  },
  search: ["d.payment_number", "d.reference", "ba.name", `(SELECT GROUP_CONCAT(e.name, ' ') ${LINES})`],
  filters: { status: "d.document_status = ?", type: `EXISTS (SELECT 1 ${LINES} AND s.period = ?)`, from: "d.date >= ?", to: "d.date <= ?" },
  sort: { number: "d.payment_number", date: "d.date", account: "ba.name COLLATE NOCASE", reference: "d.reference", employeeCount: EMPLOYEE_COUNT, totalMinor: "d.total_minor", status: "d.document_status" },
  orderBy: "d.date DESC, d.rowid DESC",
  totals: { counted: () => "d.document_status = 'posted'", amounts: { total: "d.total_minor" } },
  options: { periods: "SELECT DISTINCT s.period AS value, s.period AS label FROM salary_payment_lines l INNER JOIN payslips s ON s.id = l.payslip_id ORDER BY s.period DESC" },
};

/** What one employee was paid: a salary payment may hold many, so a row is their part of it. */
export type EmployeePaymentListRow = {
  id: string;
  paymentId: string;
  number: string;
  date: string;
  period: string;
  payslipId: string;
  payslipNumber: string;
  account: string;
  reference: string | null;
  amountMinor: number;
  status: "draft" | "posted" | "void";
};

const employeePaymentList: DocumentListSource<EmployeePaymentListRow> = {
  scope: "payroll",
  table: `(SELECT l.id, l.payment_id, l.amount_minor, sp.payment_number, sp.date, sp.bank_account_id, sp.reference, sp.document_status, sp.rowid AS seq, s.id AS payslip_id, s.payslip_number, s.period, s.employee_id
    FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id INNER JOIN payslips s ON s.id = l.payslip_id)`,
  joins: "INNER JOIN bank_accounts ba ON ba.id = d.bank_account_id",
  columns: {
    id: "d.id", paymentId: "d.payment_id", number: "d.payment_number", date: "d.date", period: "d.period", payslipId: "d.payslip_id", payslipNumber: "d.payslip_number",
    account: "ba.name", reference: "d.reference", amountMinor: "d.amount_minor", status: "d.document_status",
  },
  search: ["d.payment_number", "d.payslip_number", "d.reference", "ba.name"],
  filters: { employeeId: "d.employee_id = ?", status: "d.document_status = ?", type: "d.period = ?", from: "d.date >= ?", to: "d.date <= ?" },
  sort: { number: "d.payment_number", date: "d.date", period: "d.period", payslipNumber: "d.payslip_number", account: "ba.name COLLATE NOCASE", reference: "d.reference", amountMinor: "d.amount_minor", status: "d.document_status" },
  orderBy: "d.date DESC, d.seq DESC",
  totals: { counted: () => "d.document_status = 'posted'", amounts: { amount: "d.amount_minor" } },
  options: { periods: "SELECT DISTINCT period AS value, period AS label FROM payslips ORDER BY period DESC" },
};

export const PAYROLL_LISTS = { payslip: payslipList, "employee-advance": advanceList, "salary-payment": salaryPaymentList, "employee-payment": employeePaymentList } as const;
