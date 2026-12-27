import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, getBusinessTodayIso } from "@/core/format";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { addMinor, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { listAmendmentHistory, supersedePosting } from "@/modules/accounting/services/posting-amendment-service";
import { postTransaction, reverseTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";
import { payslipInputSchema, type PayslipInput } from "../payroll-input";
import { MAX_DEDUCTION_SHARE, wageOf, type LeavePay } from "../payroll-rules";
import { daysEmployed, daysInPeriod, periodLabel } from "../payroll-periods";
import { assertAdvanceDeduction, openAdvances, type OpenAdvance } from "./advance-service";
import { readEmployee, type EmployeeRecord } from "./employee-service";
import { availableGratuityProvision, isGratuityPayslipItem } from "./gratuity-accrual-service";
import { assertPayslipAccounts, payrollPayableAccountId } from "./payroll-accounts";
import { payslipPaidSql } from "./payroll-sql";
import { readPayslipItems, type PayslipItemRecord } from "./payslip-item-service";

/**
 * Payslips: what an employee earned for a month, less deductions. Posting one:
 * Dr each earning's account, Cr each deduction's account, Cr Payroll Payable
 * with the net pay. Salary payments (salary-payment-service.ts) then clear
 * Payroll Payable, and whether a payslip is paid is worked out from them.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

export type PayslipStatus = "draft" | "posted" | "void";
/** What people see: a posted payslip is unpaid until salary payments cover it. */
export type PayslipPayStatus = "draft" | "unpaid" | "partially_paid" | "paid" | "void";

export interface PayslipLineRecord {
  id: string;
  itemId: string | null;
  itemKind: string | null;
  type: "earnings" | "deduction";
  description: string;
  accountId: string;
  amountMinor: number;
  /** Days, on an unpaid leave line. */
  quantityMicros: number | null;
  position: number;
  advanceId: string | null;
}

export interface PayslipRecord {
  id: string;
  payslipNumber: string;
  employeeId: string;
  date: string;
  period: string;
  grossAmountMinor: number;
  deductionsMinor: number;
  netAmountMinor: number;
  /** Paid by posted salary payments, and what was paid before those were kept here. */
  paidMinor: number;
  settledMinor: number;
  /** Still to pay; 0 unless posted. */
  balanceMinor: number;
  documentStatus: PayslipStatus;
  payStatus: PayslipPayStatus;
  notes: string | null;
  journalEntryId: string | null;
  createdAt: string;
  postedAt: string | null;
  updatedAt: string;
}

/** An advance as the payslip shows it: what was taken, what this payslip takes back, what is left after it. */
export type PayslipAdvance = { id: string; advanceNumber: string; date: string; amountMinor: number; deductedMinor: number; balanceAfterMinor: number };
export type PayslipPayment = { id: string; paymentNumber: string; date: string; accountName: string; isCash: boolean; amountMinor: number };

export function payStatusOf(status: PayslipStatus, netMinor: number, paidMinor: number): PayslipPayStatus {
  if (status !== "posted") return status;
  if (paidMinor >= netMinor) return "paid";
  return paidMinor > 0 ? "partially_paid" : "unpaid";
}

function readPayslip(sqlite: Sqlite, id: string): PayslipRecord | null {
  const row = sqlite.prepare(`
    SELECT p.id, p.payslip_number AS payslipNumber, p.employee_id AS employeeId, p.date, p.period, p.gross_amount_minor AS grossAmountMinor,
      p.deductions_minor AS deductionsMinor, p.net_amount_minor AS netAmountMinor, ${payslipPaidSql("p")} AS paidMinor, p.settled_minor AS settledMinor, p.document_status AS documentStatus,
      p.notes, p.journal_entry_id AS journalEntryId, p.created_at AS createdAt, p.posted_at AS postedAt, p.updated_at AS updatedAt
    FROM payslips p WHERE p.id = ?
  `).get(id) as Omit<PayslipRecord, "balanceMinor" | "payStatus"> | undefined;
  if (!row) return null;
  return {
    ...row,
    balanceMinor: row.documentStatus === "posted" ? row.netAmountMinor - row.paidMinor : 0,
    payStatus: payStatusOf(row.documentStatus, row.netAmountMinor, row.paidMinor),
  };
}

const readLines = (sqlite: Sqlite, payslipId: string) => sqlite.prepare(`
  SELECT l.id, l.item_id AS itemId, i.kind AS itemKind, l.type, l.description, l.account_id AS accountId, l.amount_minor AS amountMinor, l.quantity_micros AS quantityMicros, l.position, l.advance_id AS advanceId
  FROM payslip_lines l LEFT JOIN payslip_items i ON i.id = l.item_id WHERE l.payslip_id = ? ORDER BY l.position, l.rowid
`).all(payslipId) as PayslipLineRecord[];

/**
 * The advances to show on a payslip: every one it takes from, and those still
 * owed on its date. Balances count what earlier payslips and repayments took,
 * so a printed payslip never changes when a later one is posted.
 */
function readPayslipAdvances(sqlite: Sqlite, payslip: PayslipRecord): PayslipAdvance[] {
  const rows = sqlite.prepare(`
    WITH this AS (SELECT p.id, p.period, p.date, p.rowid AS seq, p.employee_id FROM payslips p WHERE p.id = ?)
    SELECT a.id, a.advance_number AS advanceNumber, a.date, a.amount_minor AS amountMinor,
      COALESCE((SELECT SUM(l.amount_minor) FROM payslip_lines l WHERE l.payslip_id = this.id AND l.advance_id = a.id), 0) AS deductedMinor,
      a.amount_minor
        - COALESCE((SELECT SUM(l.amount_minor) FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status = 'posted'
            WHERE l.advance_id = a.id AND p.id <> this.id AND (p.period, p.date, p.rowid) < (this.period, this.date, this.seq)), 0)
        - COALESCE((SELECT SUM(r.amount_minor) FROM employee_advance_repayments r WHERE r.advance_id = a.id AND r.document_status = 'posted' AND r.date <= this.date), 0) AS before
    FROM this INNER JOIN employee_advances a ON a.employee_id = this.employee_id AND a.document_status = 'posted'
    WHERE a.date <= this.date OR EXISTS (SELECT 1 FROM payslip_lines l WHERE l.payslip_id = this.id AND l.advance_id = a.id)
    ORDER BY a.date, a.rowid
  `).all(payslip.id) as (Omit<PayslipAdvance, "balanceAfterMinor"> & { before: number })[];
  return rows.filter((row) => row.deductedMinor > 0 || row.before > 0).map(({ before, ...row }) => ({ ...row, balanceAfterMinor: before - row.deductedMinor }));
}

/** Gross, deductions and net of the calendar year so far, this payslip included. */
function yearToDate(sqlite: Sqlite, payslip: PayslipRecord) {
  return sqlite.prepare(`
    WITH this AS (SELECT p.id, p.period, p.date, p.rowid AS seq, p.employee_id FROM payslips p WHERE p.id = ?)
    SELECT COALESCE(SUM(p.gross_amount_minor), 0) AS grossMinor, COALESCE(SUM(p.deductions_minor), 0) AS deductionsMinor, COALESCE(SUM(p.net_amount_minor), 0) AS netMinor
    FROM this INNER JOIN payslips p ON p.employee_id = this.employee_id AND substr(p.period, 1, 4) = substr(this.period, 1, 4)
    WHERE p.id = this.id OR (p.document_status = 'posted' AND (p.period, p.date, p.rowid) < (this.period, this.date, this.seq))
  `).get(payslip.id) as { grossMinor: number; deductionsMinor: number; netMinor: number };
}

/** A payslip whose employee is gone (old data) still opens. */
const missingEmployee = (id: string): EmployeeRecord => ({
  id, code: null, name: "Unknown employee", email: null, phone: null, address: null, designation: null, nationality: null, departmentId: null, departmentName: null, joiningDate: null, leavingDate: null,
  payMethod: "bank", molPersonId: null, bankRoutingCode: null, iban: null, gratuityEligible: false, notes: null, isActive: false, createdAt: "", updatedAt: "", payItems: [], basicSalaryMinor: 0, monthlySalaryMinor: 0,
});

export function getPayslipWithLines(businessId: string, userId: string, payslipId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const payslip = readPayslip(sqlite, payslipId);
  if (!payslip) return null;
  const payments = sqlite.prepare(`
    SELECT sp.id, sp.payment_number AS paymentNumber, sp.date, ba.name AS accountName, ba.is_cash_account AS isCash, l.amount_minor AS amountMinor
    FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status = 'posted' INNER JOIN bank_accounts ba ON ba.id = sp.bank_account_id
    WHERE l.payslip_id = ? ORDER BY sp.date, sp.rowid
  `).all(payslipId) as (Omit<PayslipPayment, "isCash"> & { isCash: number })[];
  return {
    payslip,
    employee: readEmployee(sqlite, payslip.employeeId) ?? missingEmployee(payslip.employeeId),
    lines: readLines(sqlite, payslipId),
    advances: readPayslipAdvances(sqlite, payslip),
    payments: payments.map((row): PayslipPayment => ({ ...row, isCash: Boolean(row.isCash) })),
    yearToDate: yearToDate(sqlite, payslip),
    amendmentJournals: listAmendmentHistory(sqlite, "payslip", payslipId),
  };
}

export type PayslipDraftLine = Omit<PayslipLineRecord, "id" | "position">;

/** The employee's normal pay for a month as payslip lines; a month worked in part is paid by its days. */
export function salaryLines(employee: EmployeeRecord, period: string): PayslipDraftLine[] {
  const worked = daysEmployed(period, employee.joiningDate, employee.leavingDate);
  const days = daysInPeriod(period);
  return employee.payItems.map((item) => {
    const partial = item.type === "earnings" && worked !== null;
    return {
      itemId: item.itemId, itemKind: item.kind, type: item.type, accountId: item.accountId, quantityMicros: null, advanceId: null,
      description: partial ? `${item.name} (${worked} of ${days} days)` : item.name,
      amountMinor: partial ? roundMinorRatio(BigInt(item.amountMinor) * BigInt(worked), BigInt(days)) : item.amountMinor,
    };
  }).filter((line) => line.amountMinor > 0);
}

/** What unpaid leave in a month is worked out from (unpaidLeaveMinor). */
export const leavePayOf = (employee: EmployeeRecord, period: string): LeavePay => ({
  monthlyMinor: employee.monthlySalaryMinor,
  payMinor: addMinor(salaryLines(employee, period).filter((line) => line.type === "earnings").map((line) => line.amountMinor)),
  days: daysEmployed(period, employee.joiningDate, employee.leavingDate) ?? daysInPeriod(period),
});

/**
 * Whether a payslip holds the employee's salary for the month, and is not only
 * a bonus or an allowance paid apart: it pays the basic salary or another item
 * of their normal pay. One without items (imported, or all written by hand)
 * counts as the salary, so that it is never paid twice; so does any pay of
 * someone with no fixed salary, who lives on commission or overtime.
 */
export function holdsSalary(employee: EmployeeRecord, lines: readonly { type: string; itemId: string | null; itemKind: string | null }[], variableItems: ReadonlySet<string>) {
  const earned = lines.filter((line) => line.type === "earnings");
  const normal = new Set(employee.payItems.filter((item) => item.type === "earnings" && !variableItems.has(item.itemId)).map((item) => item.itemId));
  if (!normal.size && earned.some((line) => line.itemKind !== "gratuity" && line.itemKind !== "leave_salary")) return true;
  return earned.every((line) => !line.itemId) || earned.some((line) => line.itemKind === "basic" || (line.itemId !== null && normal.has(line.itemId)));
}

export const netOf = (lines: readonly { type: string; amountMinor: number }[]) =>
  addMinor(lines.map((line) => (line.type === "earnings" ? line.amountMinor : -line.amountMinor)));

/**
 * Deductions for the advances due this month. By itself the app keeps all
 * deductions within half of the pay, the most the Labour Law allows; a final
 * payslip (`all`) takes back what the pay can cover. Whoever makes the payslip
 * can change either.
 */
export function advanceLines(advances: readonly OpenAdvance[], pay: readonly { type: string; itemKind: string | null; amountMinor: number }[], item: { id: string } | undefined, all = false): PayslipDraftLine[] {
  const { wageMinor, deductionsMinor } = wageOf(pay);
  let left = Math.max(0, all ? netOf(pay) : Math.floor((wageMinor * MAX_DEDUCTION_SHARE) / 100) - deductionsMinor);
  return advances.flatMap((advance) => {
    const amountMinor = Math.min(advance.proposedMinor, left);
    left -= amountMinor;
    return amountMinor > 0
      ? [{ itemId: item?.id ?? null, itemKind: "advance", type: "deduction" as const, description: `Advance ${advance.advanceNumber}`, accountId: advance.accountId, amountMinor, quantityMicros: null, advanceId: advance.id }]
      : [];
  });
}

/**
 * The salary of the month was posted before it was known that the employee
 * leaves in it: what it paid beyond the last day comes back, as a line of
 * unpaid leave, so that a second final payslip sees it and does not take it
 * again.
 */
function paidBeyond(employee: EmployeeRecord, period: string, posted: readonly PayslipLineRecord[], leaveItem: PayslipItemRecord | undefined): PayslipDraftLine[] {
  const normal = new Set(employee.payItems.map((item) => item.itemId));
  const sum = (lines: readonly { amountMinor: number }[]) => addMinor(lines.map((line) => line.amountMinor));
  const paidMinor = sum(posted.filter((line) => line.type === "earnings" && (line.itemKind === "basic" || (line.itemId !== null && normal.has(line.itemId)))))
    - sum(posted.filter((line) => line.type === "deduction" && line.itemKind === "unpaid_leave"));
  const amountMinor = paidMinor - sum(salaryLines(employee, period).filter((line) => line.type === "earnings"));
  const accountId = leaveItem?.accountId ?? employee.payItems.find((item) => item.kind === "basic")?.accountId;
  if (amountMinor <= 0 || !accountId) return [];
  return [{ itemId: leaveItem?.id ?? null, itemKind: leaveItem?.kind ?? null, type: "deduction", description: `Salary already paid for the days after ${formatDate(employee.leavingDate)}`, accountId, amountMinor, quantityMicros: null, advanceId: null }];
}

/** What a new payslip starts with: normal pay (a final one adds gratuity and leave), the advances due, and any payslip the employee already has for the month. */
export function getPayslipDefaults(businessId: string, userId: string, employeeId: string, period: string, options: { excludePayslipId?: string; final?: { lastDay: string; lines: PayslipDraftLine[] } } = {}) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const employee = readEmployee(sqlite, employeeId);
  if (!employee) throw new Error("Employee not found.");
  const { excludePayslipId, final } = options;
  const items = readPayslipItems(sqlite);
  // A final payslip pays up to the last working day and takes back all that is left.
  const advances = openAdvances(sqlite, { period, employeeId, excludePayslipId }).map((advance) => (final ? { ...advance, proposedMinor: advance.balanceMinor } : advance));
  const paid = final ? { ...employee, leavingDate: final.lastDay } : employee;
  const existing = sqlite.prepare("SELECT id, payslip_number AS number, document_status AS status FROM payslips WHERE employee_id = ? AND period = ? AND document_status <> 'void' AND id <> ? ORDER BY rowid")
    .all(employeeId, period, excludePayslipId ?? "") as { id: string; number: string; status: PayslipStatus }[];
  // The month's salary may already be on a payslip of the pay run: then the final one is only the settlement.
  const variable = new Set(items.filter((item) => item.isVariable).map((item) => item.id));
  const others = final ? existing.map((payslip) => ({ ...payslip, lines: readLines(sqlite, payslip.id) })) : [];
  const salaryDone = others.find(({ lines }) => holdsSalary(employee, lines, variable));
  // A draft is still to be corrected itself: the pay run offers the salary up to the last day.
  const salary = !salaryDone ? salaryLines(paid, period)
    : salaryDone.status === "posted" ? paidBeyond(paid, period, others.filter(({ status }) => status === "posted").flatMap(({ lines }) => lines), items.find((item) => item.kind === "unpaid_leave" && item.isActive)) : [];
  const pay = [...salary, ...(final?.lines ?? [])].sort((a, b) => Number(a.type === "deduction") - Number(b.type === "deduction"));
  const item = items.find((row) => row.kind === "advance" && row.isActive);
  const lines = [...pay, ...advanceLines(advances, pay, item, Boolean(final))];
  // Switched off, but still part of this employee's pay.
  const inactiveItems = items.filter((entry) => !entry.isActive && lines.some((line) => line.itemId === entry.id)).map(({ id, name, type, accountId, kind }) => ({ id, name, type, accountId, kind }));
  return { lines, inactiveItems, advances, existing, payMethod: employee.payMethod, leave: leavePayOf(paid, period), leavingDate: final?.lastDay ?? null };
}

/** Logs a change to a payslip. Pay amounts stay in payroll, not in the log. */
function logPayslip(businessId: string, userId: string, sqlite: Sqlite, action: "created" | "updated" | "posted" | "voided" | "deleted", payslip: { id: string; number: string; employeeId: string; period: string }, note = "") {
  const employee = sqlite.prepare("SELECT name FROM employees WHERE id = ?").get(payslip.employeeId) as { name: string } | undefined;
  const verb = { created: "Created draft", updated: "Updated", posted: "Posted", voided: "Voided", deleted: "Deleted draft" }[action];
  recordActivity(businessId, {
    userId, action, entityType: "payslip", entityId: payslip.id, entityNumber: payslip.number,
    summary: `${verb} payslip ${payslip.number}${employee ? ` for ${employee.name}` : ""}, ${periodLabel(payslip.period)}${note}`, details: { employeeId: payslip.employeeId, period: payslip.period }, sqlite,
  });
}

/** The payslip's journal lines. Gratuity is drawn from the provision the monthly accruals built; only the excess is an expense. */
function payslipJournal(sqlite: Sqlite, payslip: PayslipRecord): JournalLineInput[] {
  const employee = (sqlite.prepare("SELECT name FROM employees WHERE id = ?").get(payslip.employeeId) as { name: string } | undefined)?.name ?? "Employee";
  let provision = availableGratuityProvision(sqlite, payslip.employeeId, payslip.id);
  const journal: JournalLineInput[] = [];
  for (const line of readLines(sqlite, payslip.id)) {
    if (line.amountMinor <= 0) continue;
    if (line.type === "deduction") {
      journal.push({ accountId: line.accountId, description: `[Deduction] ${line.description} (${employee})`, creditMinor: line.amountMinor });
      continue;
    }
    const usesProvision = provision.provisionAccountId && provision.availableMinor > 0 && line.accountId !== provision.provisionAccountId && isGratuityPayslipItem(sqlite, line.itemId);
    const fromProvision = usesProvision ? Math.min(line.amountMinor, provision.availableMinor) : 0;
    if (fromProvision) {
      journal.push({ accountId: provision.provisionAccountId!, description: `[Earnings] ${line.description} (${employee}) - from EOSB provision`, debitMinor: fromProvision });
      provision = { ...provision, availableMinor: provision.availableMinor - fromProvision };
    }
    if (line.amountMinor > fromProvision) {
      journal.push({ accountId: line.accountId, description: `[Earnings] ${line.description} (${employee})${fromProvision ? " - in excess of provision" : ""}`, debitMinor: line.amountMinor - fromProvision });
    }
  }
  if (payslip.netAmountMinor > 0) {
    journal.push({ accountId: payrollPayableAccountId(sqlite), description: `Net Salary Payable (${employee})`, creditMinor: payslip.netAmountMinor });
  }
  return journal;
}

/** What must hold when a payslip reaches the ledger, also when it was drafted a while ago. */
function assertPostable(sqlite: Sqlite, payslip: PayslipRecord, lines: readonly PayslipLineRecord[]) {
  if (payslip.grossAmountMinor <= 0) throw new Error("There is nothing to pay on this payslip.");
  const taken = new Map<string, number>();
  for (const line of lines) {
    if (line.advanceId) taken.set(line.advanceId, (taken.get(line.advanceId) ?? 0) + line.amountMinor);
    else if (line.itemKind === "advance" && line.amountMinor > 0) throw new Error(`"${line.description}" takes back an advance, but not which one. Record the advance under Advances, then choose it here.`);
  }
  for (const [advanceId, amountMinor] of taken) assertAdvanceDeduction(sqlite, { advanceId, employeeId: payslip.employeeId, date: payslip.date, amountMinor, excludePayslipId: payslip.id });
  assertPayslipAccounts(sqlite, lines.filter((line) => !line.advanceId).map((line) => line.accountId));
}

function postPayslip(sqlite: Sqlite, payslipId: string) {
  const payslip = readPayslip(sqlite, payslipId)!;
  assertDateNotLocked(sqlite, payslip.date, "Payslip");
  assertPostable(sqlite, payslip, readLines(sqlite, payslipId));
  const employee = (sqlite.prepare("SELECT name FROM employees WHERE id = ?").get(payslip.employeeId) as { name: string } | undefined)?.name ?? "Employee";
  const journal = postTransaction(sqlite, {
    sourceType: "payslip", sourceId: payslipId, date: payslip.date,
    description: `Payroll: ${payslip.payslipNumber} - ${employee}, ${periodLabel(payslip.period)}`, lines: payslipJournal(sqlite, payslip),
  });
  const now = new Date().toISOString();
  sqlite.prepare("UPDATE payslips SET document_status = 'posted', posted_at = COALESCE(posted_at, ?), journal_entry_id = ?, updated_at = ? WHERE id = ?").run(now, journal.id, now, payslipId);
}

/** A final payslip says when the employee left: later pay runs, WPS files and gratuity accruals go by the date on the employee. */
function recordLeavingDate(businessId: string, userId: string, sqlite: Sqlite, employeeId: string, leavingDate: string) {
  const employee = sqlite.prepare("SELECT name, code, joining_date AS joiningDate, leaving_date AS leavingDate FROM employees WHERE id = ?").get(employeeId) as { name: string; code: string | null; joiningDate: string | null; leavingDate: string | null };
  if (employee.leavingDate === leavingDate) return;
  if (employee.joiningDate && leavingDate < employee.joiningDate) throw new Error("The last working day is before the joining date.");
  sqlite.prepare("UPDATE employees SET leaving_date = ?, updated_at = ? WHERE id = ?").run(leavingDate, new Date().toISOString(), employeeId);
  recordActivity(businessId, { userId, action: "updated", entityType: "employee", entityId: employeeId, entityNumber: employee.code || employee.name, summary: `Set the leaving date of "${employee.name}" to ${formatDate(leavingDate)}`, sqlite });
}

/**
 * Saves a payslip, and posts it when asked. One already posted can be edited:
 * its entry is reversed and posted again, and its net pay can't drop below
 * what was already paid.
 */
export function savePayslip(businessId: string, userId: string, input: PayslipInput): string {
  assertSavePermission(businessId, userId, "payroll", input.id, input.autoPost ? "post" : "draft");
  const data = payslipInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = data.id || randomUUID();
  const sum = (type: "earnings" | "deduction") => addMinor(data.lines.filter((line) => line.type === type).map((line) => line.amountMinor));
  const grossMinor = sum("earnings");
  const deductionsMinor = sum("deduction");
  if (deductionsMinor > grossMinor) throw new Error("Total deductions cannot exceed gross earnings.");
  const netMinor = grossMinor - deductionsMinor;

  sqlite.transaction(() => {
    const current = data.id ? readPayslip(sqlite, id) : null;
    if (data.id && !current) throw new Error("Payslip not found.");
    if (current?.documentStatus === "void") throw new Error("Cannot modify a voided payslip.");
    const posted = current?.documentStatus === "posted";
    if (posted) {
      assertMutationPermission(businessId, userId, "payroll", "post");
      if (data.employeeId !== current.employeeId) throw new Error("A posted payslip stays with its employee. Void it and make a new one.");
      if (netMinor < current.paidMinor) throw new Error("More than this net pay was already paid. Change or void the salary payment first.");
    }
    if (!sqlite.prepare("SELECT 1 FROM employees WHERE id = ?").get(data.employeeId)) throw new Error("Employee not found.");
    // A posted one meets the lock only when its entry changes (below): its notes can always be corrected.
    if (!posted) assertDateNotLocked(sqlite, data.date, "Payslip");
    if (data.payslipNumber && data.payslipNumber !== current?.payslipNumber
      && sqlite.prepare("SELECT 1 FROM payslips WHERE payslip_number = ? AND id <> ?").get(data.payslipNumber, id)) throw new Error(`Payslip number ${data.payslipNumber} is already used.`);

    // A line that takes back an advance always clears the account the advance is owed on.
    const lines = data.lines.map((line) => (line.advanceId
      ? { ...line, type: "deduction" as const, accountId: assertAdvanceDeduction(sqlite, { advanceId: line.advanceId, employeeId: data.employeeId, date: data.date, amountMinor: line.amountMinor, excludePayslipId: id }) }
      : line));
    assertPayslipAccounts(sqlite, lines.filter((line) => !line.advanceId).map((line) => line.accountId));

    const now = new Date().toISOString();
    const before = posted ? JSON.stringify([current.payslipNumber, current.date, current.period, payslipJournal(sqlite, current)]) : null;
    const number = data.payslipNumber ?? current?.payslipNumber ?? allocateNumber(sqlite, "payslip");
    const values = [number, data.employeeId, data.date, data.period, grossMinor, deductionsMinor, netMinor, data.notes, now];
    if (current) {
      sqlite.prepare("UPDATE payslips SET payslip_number = ?, employee_id = ?, date = ?, period = ?, gross_amount_minor = ?, deductions_minor = ?, net_amount_minor = ?, notes = ?, updated_at = ? WHERE id = ?").run(...values, id);
      sqlite.prepare("DELETE FROM payslip_lines WHERE payslip_id = ?").run(id);
    } else {
      assertDocumentCapacity(businessId, sqlite, "payslips");
      sqlite.prepare(`INSERT INTO payslips (payslip_number, employee_id, date, period, gross_amount_minor, deductions_minor, net_amount_minor, notes, updated_at, id, document_status, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`).run(...values, id, userId, now);
      recordDocumentTemplateInTransaction(sqlite, "payslip", id);
    }
    const insert = sqlite.prepare("INSERT INTO payslip_lines (id, payslip_id, item_id, type, description, account_id, amount_minor, quantity_micros, position, advance_id) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    lines.forEach((line, index) => insert.run(randomUUID(), id, line.itemId || null, line.type, line.description, line.accountId, line.amountMinor, line.quantityMicros || null, index + 1, line.advanceId || null));

    if (data.leavingDate) recordLeavingDate(businessId, userId, sqlite, data.employeeId, data.leavingDate);

    let note = "";
    if (posted) {
      const saved = readPayslip(sqlite, id)!;
      assertPostable(sqlite, saved, readLines(sqlite, id));
      if (JSON.stringify([saved.payslipNumber, saved.date, saved.period, payslipJournal(sqlite, saved)]) !== before) {
        assertDateNotLocked(sqlite, current.date, "Payslip");
        assertDateNotLocked(sqlite, data.date, "Payslip");
        const amendment = supersedePosting(sqlite, { sourceType: "payslip", documentId: id, documentLabel: "payslip", documentNumber: number, taxDate: current.date });
        postPayslip(sqlite, id);
        note = `; journal ${amendment.supersededEntryNumber} reversed by ${amendment.reversalEntryNumber} and posted again`;
      }
    } else if (data.autoPost) postPayslip(sqlite, id);
    logPayslip(businessId, userId, sqlite, data.autoPost && !posted ? "posted" : current ? "updated" : "created", { id, number, employeeId: data.employeeId, period: data.period }, note);
  }).immediate();
  return id;
}

export function postPayslipToLedger(businessId: string, userId: string, payslipId: string): void {
  assertMutationPermission(businessId, userId, "payroll", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const payslip = readPayslip(sqlite, payslipId);
    if (!payslip) throw new Error("Payslip not found.");
    if (payslip.documentStatus === "void") throw new Error("Cannot post a voided payslip.");
    if (payslip.documentStatus === "posted") {
      if (!payslip.journalEntryId) throw new Error("Posted payslip is missing its journal. Reconciliation is required.");
      return;
    }
    postPayslip(sqlite, payslipId);
    logPayslip(businessId, userId, sqlite, "posted", { id: payslipId, number: payslip.payslipNumber, employeeId: payslip.employeeId, period: payslip.period });
  }).immediate();
}

/** The salary payments, drafts included, that name this payslip. */
const paymentsOf = (sqlite: Sqlite, payslipId: string) => (sqlite.prepare(`
  SELECT sp.payment_number AS number FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status <> 'void' WHERE l.payslip_id = ? ORDER BY sp.date
`).all(payslipId) as { number: string }[]).map((row) => row.number);

export function voidPayslip(businessId: string, userId: string, payslipId: string): void {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const payslip = readPayslip(sqlite, payslipId);
    if (!payslip) throw new Error("Payslip not found.");
    if (payslip.documentStatus === "void") throw new Error("Payslip is already void.");
    const payments = paymentsOf(sqlite, payslipId);
    if (payments.length) throw new Error(`${payslip.payslipNumber} is on salary payment ${payments.join(", ")}. Void or change ${payments.length === 1 ? "that payment" : "those payments"} first.`);
    if (payslip.settledMinor) throw new Error(`${payslip.payslipNumber} was paid before salary payments were kept here, so it can't be voided. Correct its amounts instead.`);
    const today = getBusinessTodayIso();
    assertDateNotLocked(sqlite, payslip.date, "Payslip");
    assertDateNotLocked(sqlite, today, "Payslip void");
    if (payslip.documentStatus === "posted") {
      reverseTransaction(sqlite, {
        originalSourceType: "payslip", originalSourceId: payslipId, reversalSourceType: "payslip_void", reversalSourceId: payslipId,
        date: today, description: `Reverse Payslip ${payslip.payslipNumber}`,
      });
    }
    sqlite.prepare("UPDATE payslips SET document_status = 'void', updated_at = ? WHERE id = ?").run(new Date().toISOString(), payslipId);
    logPayslip(businessId, userId, sqlite, "voided", { id: payslipId, number: payslip.payslipNumber, employeeId: payslip.employeeId, period: payslip.period });
  }).immediate();
}

/** Deletes a draft; a posted payslip is voided instead. */
export function deleteDraftPayslip(businessId: string, userId: string, payslipId: string): void {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  sqlite.transaction(() => {
    const payslip = readPayslip(sqlite, payslipId);
    if (!payslip) throw new Error("Payslip not found.");
    if (payslip.documentStatus !== "draft") throw new Error("Only a draft payslip can be deleted.");
    files = detachDocumentAttachmentsInTransaction(sqlite, "payslip", payslipId);
    sqlite.prepare("DELETE FROM document_template_choices WHERE document_type = 'payslip' AND document_id = ?").run(payslipId);
    sqlite.prepare("DELETE FROM payslips WHERE id = ?").run(payslipId);
    logPayslip(businessId, userId, sqlite, "deleted", { id: payslipId, number: payslip.payslipNumber, employeeId: payslip.employeeId, period: payslip.period });
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}

export type EmployeePayslipRow = Pick<PayslipRecord, "id" | "payslipNumber" | "date" | "period" | "grossAmountMinor" | "deductionsMinor" | "netAmountMinor" | "paidMinor" | "documentStatus" | "payStatus">;

/** An employee's payslips, newest month first. */
export function listEmployeePayslips(businessId: string, userId: string, employeeId: string): EmployeePayslipRow[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return (getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT p.id, p.payslip_number AS payslipNumber, p.date, p.period, p.gross_amount_minor AS grossAmountMinor, p.deductions_minor AS deductionsMinor,
      p.net_amount_minor AS netAmountMinor, ${payslipPaidSql("p")} AS paidMinor, p.document_status AS documentStatus
    FROM payslips p WHERE p.employee_id = ? ORDER BY p.period DESC, p.date DESC, p.rowid DESC
  `).all(employeeId) as Omit<EmployeePayslipRow, "payStatus">[]).map((row) => ({ ...row, payStatus: payStatusOf(row.documentStatus, row.netAmountMinor, row.paidMinor) }));
}
