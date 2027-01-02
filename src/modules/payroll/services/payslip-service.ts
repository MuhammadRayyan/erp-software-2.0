import { removePosting } from "@/modules/accounting/services/posting-amendment-service";
import { countEdits, keepVersion } from "@/modules/history/history-service";
import { assertUnchanged } from "@/modules/shared/record-version";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { formatDate } from "@/core/format";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertMutationPermission, assertSavePermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { addMinor } from "@/modules/accounting/calculations/money";
import { assertDateNotLocked, closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { takeBackPosting } from "@/modules/accounting/services/posting-amendment-service";
import { postTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";
import { MOST_HOURS, payslipInputSchema, type PayslipInput } from "../payroll-input";
import { daysEmployed, daysInPeriod, periodLabel } from "../payroll-periods";
import { ledgerText, NEXT_PAYSLIP } from "../payroll-text";
import { assertAdvanceDeduction, openAdvances } from "./advance-service";
import { readEmployee, type EmployeeRecord } from "./employee-service";
import { availableGratuityProvision, gratuityCostAccountId, gratuityOwed, gratuityPaidByEmployee, isGratuityPayslipItem } from "./gratuity-accrual-service";
import { readCorrections } from "./corrections";
import { leaveBalances, leaveNotesOf, recordedUnpaidLeave } from "./leave-service";
import { advanceLines, basicAccountOf, correctionLines, differenceLine, holdsSalary, itemOfKind, leavePayOf, netOf, overtimeWithoutAmount, paidApartBy, payLines, salaryLines, type PayslipDraftLine } from "./pay-lines";
import { assertPayslipAccounts, payrollPayableAccountId } from "./payroll-accounts";
import { readEntries } from "./payroll-entries";
import { assertNotHeld, closedHold, putAside, type VoidHold } from "./payroll-lock";
import { payslipPaidSql } from "./payroll-sql";
import { readPayslipItems } from "./payslip-item-service";
import { earned } from "./salary-records";
import { unpaidDaysOnLeaving } from "./unpaid-days";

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

export type PayslipLineRecord = PayslipDraftLine & { id: string; position: number; /** The pay item's own name; the description may hold a typed note. */ itemName: string | null };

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
  /** The monthly salary it was made for; null when it holds no salary. */
  salaryMinor: number | null;
  /** Days of the month employed, and unpaid leave recorded for it, when it was made (corrections.ts); null on a payslip from before these were kept. */
  paidDays: number | null;
  leaveMicros: number | null;
  /** Final payslip: the last working day. */
  lastDay: string | null;
  /** The joining date it was posted with; a draft has none yet. */
  joiningDate: string | null;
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
export type PayslipPayment = { id: string; paymentNumber: string; date: string; accountName: string; isCash: boolean; amountMinor: number; /** Not posted yet: it pays nothing so far. */ isDraft: boolean };

export function payStatusOf(status: PayslipStatus, netMinor: number, paidMinor: number): PayslipPayStatus {
  if (status !== "posted") return status;
  if (paidMinor >= netMinor) return "paid";
  return paidMinor > 0 ? "partially_paid" : "unpaid";
}

function readPayslip(sqlite: Sqlite, id: string): PayslipRecord | null {
  const row = sqlite.prepare(`
    SELECT p.id, p.payslip_number AS payslipNumber, p.employee_id AS employeeId, p.date, p.period, p.gross_amount_minor AS grossAmountMinor,
      p.deductions_minor AS deductionsMinor, p.net_amount_minor AS netAmountMinor, ${payslipPaidSql("p")} AS paidMinor, p.settled_minor AS settledMinor, p.salary_minor AS salaryMinor, p.paid_days AS paidDays, p.leave_micros AS leaveMicros, p.last_day AS lastDay, p.joining_date AS joiningDate, p.document_status AS documentStatus,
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
  SELECT l.id, l.item_id AS itemId, i.kind AS itemKind, i.name AS itemName, l.type, l.description, l.account_id AS accountId, l.amount_minor AS amountMinor, l.quantity_micros AS quantityMicros, l.position, l.advance_id AS advanceId, l.corrects_period AS correctsPeriod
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

export type FinalPayslip = { id: string; number: string; lastDay: string | null; status: PayslipPayStatus; netMinor: number; toPayMinor: number };

/**
 * The payslip that settles an employee's leaving, since they joined: a final
 * one, a draft first, or one made by hand that paid gratuity on or after the
 * last working day.
 */
export function readFinalPayslip(sqlite: Sqlite, employeeId: string, exceptId = ""): FinalPayslip | null {
  const row = sqlite.prepare(`
    SELECT p.id, p.payslip_number AS number, p.last_day AS lastDay, p.document_status AS status, p.net_amount_minor AS netMinor, ${payslipPaidSql("p")} AS paidMinor FROM payslips p INNER JOIN employees e ON e.id = p.employee_id
    WHERE p.employee_id = ? AND p.id <> ? AND p.document_status <> 'void' AND COALESCE(p.last_day, MAX(p.date, p.period || '-31')) >= COALESCE(e.joining_date, '')
      AND (p.last_day IS NOT NULL OR (p.document_status = 'posted' AND p.date >= e.leaving_date AND EXISTS (SELECT 1 FROM payslip_lines l INNER JOIN payslip_items i ON i.id = l.item_id AND i.kind = 'gratuity' WHERE l.payslip_id = p.id AND l.type = 'earnings')))
    ORDER BY p.document_status = 'draft' DESC, p.last_day IS NULL, p.last_day DESC, p.rowid DESC LIMIT 1
  `).get(employeeId, exceptId) as { id: string; number: string; lastDay: string | null; status: PayslipStatus; netMinor: number; paidMinor: number } | undefined;
  if (!row) return null;
  const { paidMinor, ...payslip } = row;
  return { ...payslip, status: payStatusOf(row.status, row.netMinor, paidMinor), toPayMinor: row.status === "posted" ? row.netMinor - paidMinor : 0 };
}

/** Whether it leaves nothing to another final payslip: one posted for an earlier last day, or made by hand, does. */
export const settlesLeaving = (final: FinalPayslip | null, lastDay: string) => final?.lastDay != null && (final.status === "draft" || final.lastDay >= lastDay);

/** A payslip whose employee is gone (old data) still opens. */
const missingEmployee = (id: string): EmployeeRecord => ({
  id, code: null, name: "Unknown employee", email: null, phone: null, address: null, designation: null, nationality: null, departmentId: null, departmentName: null, joiningDate: null, leavingDate: null,
  dateOfBirth: null, payMethod: "bank", molPersonId: null, bankRoutingCode: null, iban: null, gratuityEligible: false, annualLeaveDays: 0, notes: null, isActive: false, createdAt: "", updatedAt: "", payItems: [], firstSalary: null, basicSalaryMinor: 0, monthlySalaryMinor: 0,
});

export function getPayslipWithLines(businessId: string, userId: string, payslipId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const payslip = readPayslip(sqlite, payslipId);
  if (!payslip) return null;
  const payments = sqlite.prepare(`
    SELECT sp.id, sp.payment_number AS paymentNumber, sp.date, ba.name AS accountName, ba.is_cash_account AS isCash, l.amount_minor AS amountMinor, sp.document_status = 'draft' AS isDraft
    FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status <> 'void' INNER JOIN bank_accounts ba ON ba.id = sp.bank_account_id
    WHERE l.payslip_id = ? ORDER BY sp.date, sp.rowid
  `).all(payslipId) as (Omit<PayslipPayment, "isCash" | "isDraft"> & { isCash: number; isDraft: number })[];
  return {
    payslip,
    employee: readEmployee(sqlite, payslip.employeeId) ?? missingEmployee(payslip.employeeId),
    lines: readLines(sqlite, payslipId),
    advances: readPayslipAdvances(sqlite, payslip),
    payments: payments.map((row): PayslipPayment => ({ ...row, isCash: Boolean(row.isCash), isDraft: Boolean(row.isDraft) })),
    yearToDate: yearToDate(sqlite, payslip),
    edits: countEdits(sqlite, "payslip", payslipId),
    voidHold: payslip.documentStatus === "posted" ? voidHoldOf(businessId, sqlite, payslip) : null,
  };
}

/**
 * What a new payslip starts with: the month's pay as the month's list shows
 * it, or for a final one the pay up to the last day with gratuity and unused
 * leave and all that is left of the advances. Also any payslip the employee
 * already has for the month.
 */
export function getPayslipDefaults(businessId: string, userId: string, employeeId: string, period: string, options: { excludePayslipId?: string; final?: { lastDay: string; lines: PayslipDraftLine[] } } = {}) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const employee = readEmployee(sqlite, employeeId, period);
  if (!employee) throw new Error("Employee not found.");
  const { excludePayslipId = "", final } = options;
  const items = readPayslipItems(sqlite);
  const advances = openAdvances(sqlite, { period, employeeId, excludePayslipId }).map((advance) => (final ? { ...advance, proposedMinor: advance.balanceMinor } : advance));
  const existing = sqlite.prepare("SELECT id, payslip_number AS number, document_status AS status, last_day AS lastDay FROM payslips WHERE employee_id = ? AND period = ? AND document_status <> 'void' AND id <> ? ORDER BY rowid")
    .all(employeeId, period, excludePayslipId) as { id: string; number: string; status: PayslipStatus; lastDay: string | null }[];
  // A final payslip still to be posted says when they leave, as in the month's list.
  const paid = { ...employee, leavingDate: final?.lastDay ?? existing.find((payslip) => payslip.lastDay)?.lastDay ?? employee.leavingDate };
  const variable = new Set(items.filter((item) => item.isVariable).map((item) => item.id));
  const others = existing.map((payslip) => ({ ...payslip, lines: readLines(sqlite, payslip.id) }));
  const { difference, earlier = [] } = readCorrections(sqlite, period, { employeeId, exceptPayslipId: excludePayslipId, lastDay: final?.lastDay }).get(employeeId) ?? {};
  const entries = readEntries(sqlite, period, employeeId).get(employeeId);
  const paidApart = new Set(others.flatMap(({ lines }) => paidApartBy(lines)));
  const month = () => payLines({
    employee: paid, period, items, entries, difference, earlier, final: Boolean(final),
    leaveMicros: recordedUnpaidLeave(sqlite, { since: period, until: period, employeeId })(employeeId, period, paid.leavingDate),
    paidApart,
  });
  // The month's salary may already be on another payslip: then a final one is only the settlement, with what that
  // payslip paid beyond the last day, or fell short of. A draft is still to be corrected itself.
  const salaryDone = final ? others.find(({ lines }) => holdsSalary(employee, lines, variable)) : undefined;
  const salary = !salaryDone ? month() : salaryDone.status === "posted" ? [...differenceLine(items, difference), ...correctionLines(items, earlier, basicAccountOf(employee))] : [];
  const pay = [...salary, ...(final?.lines ?? [])].sort((a, b) => Number(a.type === "deduction") - Number(b.type === "deduction"));
  const lines = [...pay, ...advanceLines(advances, pay, itemOfKind(items, "advance")?.id ?? null, final ? { all: true } : { typed: entries?.advances, period })];
  // Switched off, but still part of this employee's pay.
  const inactiveItems = items.filter((entry) => !entry.isActive && lines.some((line) => line.itemId === entry.id)).map(({ id, name, type, accountId, kind, rateBasisPoints }) => ({ id, name, type, accountId, kind, rateBasisPoints }));
  /** The month's salary is on this draft, and so not among the lines of a final payslip. */
  const salaryDraft = salaryDone?.status === "draft" ? salaryDone.number : null;
  return { lines, inactiveItems, advances, existing, salaryDraft, payMethod: employee.payMethod, basicMinor: employee.basicSalaryMinor, leave: leavePayOf(paid, period), overtimeMissing: overtimeWithoutAmount({ employee: paid, items, entries, paidApart }), leaveNote: leaveNotesOf(sqlite, period, employeeId)(employeeId), leavingDate: final?.lastDay ?? null };
}

/** Logs a change to a payslip. Pay amounts stay in payroll, not in the log. */
function logPayslip(businessId: string, userId: string, sqlite: Sqlite, action: "created" | "updated" | "posted" | "voided" | "deleted", payslip: { id: string; number: string; employeeId: string; period: string }, note = "") {
  const employee = sqlite.prepare("SELECT name FROM employees WHERE id = ?").get(payslip.employeeId) as { name: string } | undefined;
  const verb = { created: "Created draft", updated: "Updated", posted: "Posted", voided: "Cancelled", deleted: "Deleted draft" }[action];
  recordActivity(businessId, {
    userId, action, entityType: "payslip", entityId: payslip.id, entityNumber: payslip.number,
    summary: `${verb} payslip ${payslip.number}${employee ? ` for ${employee.name}` : ""}, ${periodLabel(payslip.period)}${note}`, details: { employeeId: payslip.employeeId, period: payslip.period }, sqlite,
  });
}

/**
 * The payslip's journal lines. Gratuity is drawn from the provision the monthly
 * accruals built; only the excess is an expense. More people read the ledger
 * than may see salaries, so a line says which payslip and which pay item, never
 * who (name or Employee ID) and never what was typed on the line.
 */
function payslipJournal(sqlite: Sqlite, payslip: PayslipRecord): JournalLineInput[] {
  const number = payslip.payslipNumber;
  const lines = readLines(sqlite, payslip.id);
  let provision = lines.some((line) => line.type === "earnings" && isGratuityPayslipItem(sqlite, line.itemId)) ? availableGratuityProvision(sqlite, payslip.employeeId, payslip.id) : { provisionAccountId: null, availableMinor: 0 };
  const journal: JournalLineInput[] = [];
  for (const stored of lines) {
    if (stored.amountMinor <= 0) continue;
    const line = stored.type === "earnings" ? { ...stored, accountId: gratuityCostAccountId(sqlite, stored) } : stored;
    if (line.type === "deduction") {
      journal.push({ accountId: line.accountId, description: ledgerText.payslipLine(line.itemName ?? "Other deduction", number), creditMinor: line.amountMinor });
      continue;
    }
    const pay = ledgerText.payslipLine(line.itemName ?? "Other pay", number);
    const usesProvision = provision.provisionAccountId && provision.availableMinor > 0 && line.accountId !== provision.provisionAccountId && isGratuityPayslipItem(sqlite, line.itemId);
    const fromProvision = usesProvision ? Math.min(line.amountMinor, provision.availableMinor) : 0;
    if (fromProvision) {
      journal.push({ accountId: provision.provisionAccountId!, description: `${pay}, ${ledgerText.fromSetAside}`, debitMinor: fromProvision });
      provision = { ...provision, availableMinor: provision.availableMinor - fromProvision };
    }
    if (line.amountMinor > fromProvision) {
      journal.push({ accountId: line.accountId, description: fromProvision ? `${pay}, ${ledgerText.aboveSetAside}` : pay, debitMinor: line.amountMinor - fromProvision });
    }
  }
  if (payslip.netAmountMinor > 0) {
    journal.push({ accountId: payrollPayableAccountId(sqlite), description: ledgerText.salariesToPay(number), creditMinor: payslip.netAmountMinor });
  }
  // The number says where the entry comes from.
  return journal.map((line) => ({ ...line, reference: number }));
}

type MadeFrom = Pick<PayslipRecord, "salaryMinor" | "paidDays" | "leaveMicros">;
/**
 * What a payslip's salary is made from, kept on it so that a later change can
 * be worked out against it: the monthly salary (null when it holds none), the
 * days of the month employed, and the unpaid leave recorded. A correction by
 * hand keeps what it was made from.
 */
function madeFrom(sqlite: Sqlite, payslip: { employeeId: string; period: string; lastDay: string | null }, lines: readonly { type: string; itemId?: string | null }[], before: PayslipRecord | null): MadeFrom {
  const employee = readEmployee(sqlite, payslip.employeeId, payslip.period)!;
  const items = new Map(readPayslipItems(sqlite).map((item) => [item.id, item]));
  const variable = new Set([...items.values()].filter((item) => item.isVariable).map((item) => item.id));
  const hasSalary = holdsSalary(employee, lines.map(({ type, itemId = null }) => ({ type, itemId, itemKind: items.get(itemId ?? "")?.kind ?? null })), variable);
  const kept = before && before.period === payslip.period && before.employeeId === payslip.employeeId && before.lastDay === payslip.lastDay ? before : null;
  const lastDay = payslip.lastDay ?? employee.leavingDate;
  return {
    salaryMinor: hasSalary ? kept?.salaryMinor ?? (earned(employee.payItems) || null) : null,
    paidDays: kept ? kept.paidDays : daysEmployed(payslip.period, employee.joiningDate, lastDay) ?? daysInPeriod(payslip.period),
    leaveMicros: kept ? kept.leaveMicros : recordedUnpaidLeave(sqlite, { since: payslip.period, until: payslip.period, employeeId: payslip.employeeId })(payslip.employeeId, payslip.period, lastDay),
  };
}

/** A final payslip of the month says they left earlier than this one, a draft made before, pays for. */
function assertPaidToLastDay(sqlite: Sqlite, payslip: PayslipRecord, lines: readonly PayslipLineRecord[]) {
  if (!payslip.salaryMinor || payslip.lastDay || payslip.postedAt) return;
  const final = sqlite.prepare("SELECT id, payslip_number AS number, last_day AS lastDay FROM payslips WHERE employee_id = ? AND period = ? AND id <> ? AND document_status <> 'void' AND last_day IS NOT NULL ORDER BY rowid DESC LIMIT 1")
    .get(payslip.employeeId, payslip.period, payslip.id) as { id: string; number: string; lastDay: string } | undefined;
  if (!final || readLines(sqlite, final.id).some((line) => line.correctsPeriod === payslip.period)) return;
  const employee = readEmployee(sqlite, payslip.employeeId, payslip.period)!;
  const due = salaryLines({ ...employee, leavingDate: final.lastDay }, payslip.period).filter((line) => line.type === "earnings");
  if (due.every((line) => addMinor(lines.filter((entry) => entry.itemId === line.itemId).map((entry) => entry.amountMinor)) <= line.amountMinor)) return;
  throw new Error(`${payslip.payslipNumber} pays more than the days up to ${formatDate(final.lastDay)}, the last working day on ${final.number}. Delete this draft, so that the month is worked out again, or correct it.`);
}

const SETTLED_ONCE = { gratuity: "gratuity", leave_salary: "unused leave" } as const;
type SettledOnce = keyof typeof SETTLED_ONCE;
const settledKinds = (lines: readonly PayslipLineRecord[]) => new Set(lines.flatMap((line) => (line.type === "earnings" && line.amountMinor > 0 && line.itemKind && line.itemKind in SETTLED_ONCE ? [line.itemKind as SettledOnce] : [])));

/**
 * Gratuity and unused leave are paid out once: a payslip that has them does not
 * post beside a final one that has them too, nor an ordinary one beside its
 * draft. A final one for a later last working day may: it holds only the rest.
 * `had`: what a posted payslip that is being corrected paid before.
 */
function assertSettledOnce(sqlite: Sqlite, payslip: PayslipRecord, lines: readonly PayslipLineRecord[], had: ReadonlySet<SettledOnce> = new Set()) {
  const kinds = [...settledKinds(lines)].filter((kind) => !had.has(kind));
  if (!kinds.length && !(payslip.lastDay && !payslip.postedAt)) return;
  const others = sqlite.prepare(`SELECT p.id, p.payslip_number AS number, p.last_day AS lastDay, p.document_status = 'draft' AS isDraft FROM payslips p INNER JOIN employees e ON e.id = p.employee_id
    WHERE p.employee_id = ? AND p.id <> ? AND (p.document_status = 'posted' OR (p.document_status = 'draft' AND ?)) AND p.last_day >= COALESCE(e.joining_date, '') ORDER BY isDraft, p.last_day DESC`).all(payslip.employeeId, payslip.id, payslip.lastDay ? 0 : 1) as { id: string; number: string; lastDay: string; isDraft: number }[];
  for (const other of others) {
    if (payslip.lastDay && payslip.lastDay > other.lastDay) continue;
    const paid = settledKinds(readLines(sqlite, other.id));
    const twice = kinds.filter((kind) => paid.has(kind)).map((kind) => SETTLED_ONCE[kind]);
    if (twice.length) throw new Error(`Final payslip ${other.number}${other.isDraft ? ", still a draft," : ""} already pays the ${twice.join(" and the ")}. ${other.isDraft ? "Take it off there, or delete that draft" : "Change that one, or cancel it"} first.`);
    if (payslip.lastDay && !payslip.postedAt) throw new Error(`${other.number} is the final payslip already. Change that one, or cancel it first.`);
  }
}

const inWords = (words: readonly string[]) => (words.length > 1 ? `${words.slice(0, -1).join(", ")} and ${words.at(-1)}` : words[0]);

/**
 * A final payslip holds what was due when it was worked out (`since`). Another
 * payslip posted, corrected or voided after that may have paid the same money,
 * or changed the month it corrects: what both touch is worked out again. An
 * amount agreed on and typed stays, as long as nothing else changed about it.
 */
function assertStillDue(sqlite: Sqlite, payslip: PayslipRecord, lines: readonly PayslipLineRecord[], since: string) {
  if (!payslip.lastDay) return;
  const { employeeId, lastDay } = payslip;
  const changed = (sqlite.prepare("SELECT id FROM payslips WHERE employee_id = ? AND id <> ? AND posted_at IS NOT NULL AND updated_at > ? ORDER BY rowid").pluck().all(employeeId, payslip.id, since) as string[])
    .map((id) => ({ ...readPayslip(sqlite, id)!, lines: readLines(sqlite, id) }));
  if (!changed.length) return;
  const employee = readEmployee(sqlite, employeeId, lastDay.slice(0, 7))!;
  const wrong = new Map<string, Set<string>>();
  const paying = (kind: SettledOnce) => changed.filter((other) => settledKinds(other.lines).has(kind));
  /** Posted, it left less than the line has; voided, more. */
  const compare = (kind: SettledOnce, line: number | null, due: number | null) => {
    const by = paying(kind).filter((other) => (line === null || due === null ? other.documentStatus === "posted" : other.documentStatus === "posted" ? line > due : line < due));
    if (by.length) wrong.set(SETTLED_ONCE[kind], new Set(by.map((other) => other.payslipNumber)));
  };
  const own = (kind: SettledOnce) => lines.filter((line) => line.type === "earnings" && line.itemKind === kind);
  if (paying("gratuity").length) {
    const { joiningDate, gratuityEligible, basicSalaryMinor } = employee;
    const paid = { amount: gratuityPaidByEmployee(sqlite, "9999-12-31", lastDay).get(employeeId)?.amount ?? 0, settled: false };
    const due = gratuityEligible && joiningDate ? gratuityOwed({ joiningDate, leavingDate: lastDay, basicSalaryMinor, unpaidDays: unpaidDaysOnLeaving(sqlite, employee, lastDay) }, lastDay, paid).owedMinor : 0;
    compare("gratuity", addMinor(own("gratuity").map((line) => line.amountMinor)), due);
  }
  const leave = own("leave_salary").filter((line) => line.amountMinor > 0);
  if (paying("leave_salary").length && (leave.length || paying("leave_salary").some((other) => other.documentStatus === "void"))) {
    const left = leaveBalances(sqlite, [{ ...employee, leavingDate: lastDay }], lastDay).get(employeeId)?.leftMicros;
    // To the half day, as the settlement has it. An amount without days can't be compared.
    const isCounted = [...leave, ...paying("leave_salary").flatMap((other) => other.lines.filter((line) => line.itemKind === "leave_salary"))].every((line) => line.quantityMicros);
    compare("leave_salary", isCounted ? leave.reduce((days, line) => days + line.quantityMicros!, 0) : null, left === undefined ? null : Math.max(0, Math.round(left / 500_000) * 500_000));
  }
  const months = changed.filter((other) => other.salaryMinor);
  const { earlier = [] } = months.length ? readCorrections(sqlite, lastDay.slice(0, 7), { employeeId, exceptPayslipId: payslip.id, lastDay }).get(employeeId) ?? {} : {};
  for (const other of months) {
    const month = periodLabel(other.period);
    if (other.period === payslip.period && payslip.salaryMinor && other.documentStatus === "posted") wrong.set(`salary for ${month}`, new Set([other.payslipNumber]));
    else if (netOf(lines.filter((line) => line.correctsPeriod === other.period)) !== (earlier.find((entry) => entry.period === other.period)?.amountMinor ?? 0)) wrong.set(`correction for ${month}`, new Set([other.payslipNumber]));
  }
  if (!wrong.size) return;
  const numbers = [...new Set([...wrong.values()].flatMap((entry) => [...entry]))];
  throw new Error(`${inWords(numbers)} ${numbers.length > 1 ? "were" : "was"} posted or changed after this final payslip was worked out, so its ${inWords([...wrong.keys()])} ${wrong.size > 1 ? "are" : "is"} no longer right. ${payslip.createdAt === since ? "Delete this draft and make it again" : "Make it again"} under End of service.`);
}

/** What must hold when a payslip reaches the ledger, also when it was drafted a while ago. */
/**
 * Pay items that stand on the wrong side: a deduction among the earnings raises
 * the pay it should lower. The form offers each side its own items, but a draft
 * from before it did can still hold one. What takes back an earlier month
 * (`correctsPeriod`) goes either way.
 */
function wrongSideItems(sqlite: Sqlite, lines: readonly PayslipLineRecord[]) {
  const typeOf = new Map(readPayslipItems(sqlite).map((item) => [item.id, item.type]));
  return lines.filter((line) => line.amountMinor > 0 && !line.advanceId && !line.correctsPeriod && line.itemId && typeOf.has(line.itemId) && typeOf.get(line.itemId) !== line.type);
}

function assertItemSides(sqlite: Sqlite, lines: readonly PayslipLineRecord[], had: ReadonlySet<string | null> = new Set()) {
  const wrong = wrongSideItems(sqlite, lines).find((line) => !had.has(line.itemId));
  if (!wrong) return;
  throw new Error(wrong.type === "earnings"
    ? `"${wrong.description}" is a deduction but stands under Earnings, so it would raise the pay. Remove it there and add it under Deductions.`
    : `"${wrong.description}" is an earning but stands under Deductions, so it would lower the pay. Remove it there and add it under Earnings.`);
}

function assertPostable(sqlite: Sqlite, payslip: PayslipRecord, lines: readonly PayslipLineRecord[]) {
  if (payslip.grossAmountMinor <= 0) throw new Error("There is nothing to pay on this payslip.");
  const taken = new Map<string, number>();
  for (const line of lines) {
    if (line.advanceId) taken.set(line.advanceId, (taken.get(line.advanceId) ?? 0) + line.amountMinor);
    else if (line.itemKind === "advance" && line.amountMinor > 0) throw new Error(`"${line.description}" deducts an advance, but does not say which one. Record the advance under Advances, then choose it here.`);
  }
  for (const [advanceId, amountMinor] of taken) assertAdvanceDeduction(sqlite, { advanceId, employeeId: payslip.employeeId, date: payslip.date, amountMinor, excludePayslipId: payslip.id });
  assertPayslipAccounts(sqlite, lines.filter((line) => !line.advanceId).map((line) => line.accountId));
}

/** The joining date it prints: the employee's now, and from then on that one. Employed again later, the old payslips stay as they are. */
const takeJoiningDate = (sqlite: Sqlite, payslipId: string) =>
  sqlite.prepare("UPDATE payslips SET joining_date = (SELECT joining_date FROM employees WHERE id = payslips.employee_id) WHERE id = ?").run(payslipId);

function postPayslip(businessId: string, userId: string, sqlite: Sqlite, payslipId: string) {
  const payslip = readPayslip(sqlite, payslipId)!;
  const lines = readLines(sqlite, payslipId);
  assertDateNotLocked(sqlite, payslip.date, "Payslip");
  assertPostable(sqlite, payslip, lines);
  assertPaidToLastDay(sqlite, payslip, lines);
  if (!payslip.postedAt) {
    assertItemSides(sqlite, lines);
    assertSettledOnce(sqlite, payslip, lines);
    assertStillDue(sqlite, payslip, lines, payslip.createdAt);
  }
  const journal = postTransaction(sqlite, {
    sourceType: "payslip", sourceId: payslipId, date: payslip.date,
    description: ledgerText.payslip(payslip.payslipNumber, payslip.period), lines: payslipJournal(sqlite, payslip),
  });
  const now = new Date().toISOString();
  sqlite.prepare("UPDATE payslips SET document_status = 'posted', posted_at = COALESCE(posted_at, ?), journal_entry_id = ?, updated_at = ? WHERE id = ?").run(now, journal.id, now, payslipId);
  takeJoiningDate(sqlite, payslipId);
  if (payslip.lastDay && !payslip.postedAt) recordLeavingDate(businessId, userId, sqlite, payslip.employeeId, payslip.lastDay);
}

/** A final payslip, once posted, says when the employee left: later months, WPS files and gratuity go by the date on the employee. */
function recordLeavingDate(businessId: string, userId: string, sqlite: Sqlite, employeeId: string, leavingDate: string) {
  const employee = sqlite.prepare("SELECT name, code, leaving_date AS leavingDate FROM employees WHERE id = ?").get(employeeId) as { name: string; code: string | null; leavingDate: string | null };
  if (employee.leavingDate === leavingDate) return;
  sqlite.prepare("UPDATE employees SET leaving_date = ?, updated_at = ? WHERE id = ?").run(leavingDate, new Date().toISOString(), employeeId);
  recordActivity(businessId, { userId, action: "updated", entityType: "employee", entityId: employeeId, entityNumber: employee.code || employee.name, summary: `Set the leaving date of "${employee.name}" to ${formatDate(leavingDate)}`, sqlite });
}

/**
 * Saves a payslip, and posts it when asked. One already posted can be edited:
 * its entry is overwritten, and its net pay can't drop below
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
    if (current?.documentStatus === "void") throw new Error("Cannot modify a cancelled payslip.");
    if (current) {
      assertUnchanged(sqlite, "payslips", id, data.version, "payslip");
      keepVersion(sqlite, { type: "payslip", id, action: "edited", userId });
    }
    const posted = current?.documentStatus === "posted";
    if (posted) {
      assertMutationPermission(businessId, userId, "payroll", "post");
      if (data.employeeId !== current.employeeId) throw new Error("A posted payslip stays with its employee. Cancel it and make a new one.");
      if (netMinor < current.paidMinor) {
        const payments = paymentsOf(sqlite, id);
        throw new Error(`More than this net pay was already paid. ${payments.length ? `Lower salary payment ${payments.join(", ")} first, or take` : "Take"} the rest off the next payslip as another deduction.`);
      }
    }
    const person = sqlite.prepare("SELECT joining_date AS joiningDate FROM employees WHERE id = ?").get(data.employeeId) as { joiningDate: string | null } | undefined;
    if (!person) throw new Error("Employee not found.");
    if (data.leavingDate && person.joiningDate && data.leavingDate < person.joiningDate) throw new Error("The last working day is before the joining date.");
    const final = !current && data.leavingDate ? readFinalPayslip(sqlite, data.employeeId) : null;
    if (settlesLeaving(final, data.leavingDate ?? "")) throw new Error(`${final!.number} is the final payslip already${final!.status === "draft" ? ", still a draft. Open that one, or delete it first." : ". Open that one, or cancel it first."}`);
    const kindOf = new Map(readPayslipItems(sqlite).map((item) => [item.id, item.kind]));
    const quantityOf = (kind: "overtime" | null) => Math.max(0, ...data.lines.filter((line) => (kindOf.get(line.itemId ?? "") === "overtime" ? "overtime" : null) === kind && kindOf.get(line.itemId ?? "") !== "leave_salary").map((line) => line.quantityMicros ?? 0));
    if (quantityOf(null) > 31_000_000) throw new Error("A month has at most 31 days.");
    if (quantityOf("overtime") > MOST_HOURS) throw new Error("A month has at most 744 hours.");
    const misplaced = data.lines.find((line) => line.quantityMicros && !line.correctsPeriod && !["unpaid_leave", "leave_salary", "overtime"].includes(kindOf.get(line.itemId ?? "") ?? ""));
    if (misplaced) throw new Error(`"${misplaced.description}" takes an amount only, no days or hours.`);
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
    const settledBefore = posted ? settledKinds(readLines(sqlite, id)) : undefined;
    // A posted one that has it already can still get other words.
    const wrongBefore = new Set(posted ? wrongSideItems(sqlite, readLines(sqlite, id)).map((line) => line.itemId) : []);
    const before = posted ? JSON.stringify([current.payslipNumber, current.date, current.period, payslipJournal(sqlite, current)]) : null;
    const number = data.payslipNumber ?? current?.payslipNumber ?? allocateNumber(sqlite, "payslip");
    const lastDay = data.leavingDate ?? current?.lastDay ?? null;
    const made = madeFrom(sqlite, { employeeId: data.employeeId, period: data.period, lastDay }, lines, current);
    const values = [number, data.employeeId, data.date, data.period, grossMinor, deductionsMinor, netMinor, data.notes, made.salaryMinor, made.paidDays, made.leaveMicros, lastDay, now];
    if (current) {
      sqlite.prepare("UPDATE payslips SET payslip_number = ?, employee_id = ?, date = ?, period = ?, gross_amount_minor = ?, deductions_minor = ?, net_amount_minor = ?, notes = ?, salary_minor = ?, paid_days = ?, leave_micros = ?, last_day = ?, updated_at = ? WHERE id = ?").run(...values, id);
      sqlite.prepare("DELETE FROM payslip_lines WHERE payslip_id = ?").run(id);
    } else {
      assertDocumentCapacity(businessId, sqlite, "payslips");
      sqlite.prepare(`INSERT INTO payslips (payslip_number, employee_id, date, period, gross_amount_minor, deductions_minor, net_amount_minor, notes, salary_minor, paid_days, leave_micros, last_day, updated_at, id, document_status, created_by, created_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`).run(...values, id, userId, now);
      recordDocumentTemplateInTransaction(sqlite, "payslip", id);
    }
    const insert = sqlite.prepare("INSERT INTO payslip_lines (id, payslip_id, item_id, type, description, account_id, amount_minor, quantity_micros, position, advance_id, corrects_period) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)");
    lines.forEach((line, index) => insert.run(randomUUID(), id, line.itemId || null, line.type, line.description, line.accountId, line.amountMinor, line.quantityMicros || null, index + 1, line.advanceId || null, line.correctsPeriod || null));
    if (!current && data.openedAt) assertStillDue(sqlite, readPayslip(sqlite, id)!, readLines(sqlite, id), data.openedAt);

    let note = "";
    if (posted) {
      takeJoiningDate(sqlite, id);
      const saved = readPayslip(sqlite, id)!;
      assertPostable(sqlite, saved, readLines(sqlite, id));
      assertItemSides(sqlite, readLines(sqlite, id), wrongBefore);
      assertSettledOnce(sqlite, saved, readLines(sqlite, id), settledBefore);
      if (JSON.stringify([saved.payslipNumber, saved.date, saved.period, payslipJournal(sqlite, saved)]) !== before) {
        // Moved into a closed period, or in one already.
        const closed = closedPeriodText(sqlite, current.date) ?? closedPeriodText(sqlite, data.date);
        if (closed) throw new Error(`${closed} ${NEXT_PAYSLIP}`);
        const taken = takeBackPosting(sqlite, { sourceType: "payslip", documentId: id, documentLabel: "payslip", documentNumber: number });
        postPayslip(businessId, userId, sqlite, id);
        note = `; journal entry ${taken.entryNumber} updated`;
      }
    } else if (data.autoPost) postPayslip(businessId, userId, sqlite, id);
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
    if (payslip.documentStatus === "void") throw new Error("Cannot post a cancelled payslip.");
    if (payslip.documentStatus === "posted") {
      if (!payslip.journalEntryId) throw new Error("Posted payslip is missing its journal. Reconciliation is required.");
      return;
    }
    postPayslip(businessId, userId, sqlite, payslipId);
    logPayslip(businessId, userId, sqlite, "posted", { id: payslipId, number: payslip.payslipNumber, employeeId: payslip.employeeId, period: payslip.period });
  }).immediate();
}

/** The salary payments, drafts included, that name this payslip. */
const readPayments = (sqlite: Sqlite, payslipId: string) => sqlite.prepare(`
  SELECT sp.id, sp.payment_number AS number, sp.date, sp.document_status = 'draft' AS isDraft FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status <> 'void' WHERE l.payslip_id = ? ORDER BY sp.date, sp.rowid
`).all(payslipId) as { id: string; number: string; date: string; isDraft: number }[];
const paymentsOf = (sqlite: Sqlite, payslipId: string) => readPayments(sqlite, payslipId).map((row) => row.number);

/** Why a posted payslip can't be voided, or null. */
function voidHoldOf(businessId: string, sqlite: Sqlite, payslip: PayslipRecord): VoidHold | null {
  const payments = readPayments(sqlite, payslip.id);
  // A salary can be paid before the date of its payslip, and then be closed alone.
  const [first] = [payslip.date, ...payments.filter((row) => !row.isDraft).map((row) => row.date)].sort();
  const closed = closedHold(sqlite, first, NEXT_PAYSLIP);
  if (closed) return closed;
  if (payments.length) return {
    reason: `${payslip.payslipNumber} is on salary payment ${inWords(payments.map((row) => row.number))}. ${putAside(payments)} or change ${payments.length === 1 ? "that payment" : "those payments"} first.`,
    links: payments.map(({ id, number }) => ({ text: number, href: `/b/${businessId}/payroll/payments/${id}` })),
  };
  if (payslip.settledMinor) return { reason: `${payslip.payslipNumber} was paid before salary payments were kept here, so it can't be cancelled. Correct its amounts instead.`, links: [] };
  return null;
}

export function voidPayslip(businessId: string, userId: string, payslipId: string): void {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const payslip = readPayslip(sqlite, payslipId);
    if (!payslip) throw new Error("Payslip not found.");
    if (payslip.documentStatus === "void") throw new Error("Payslip is already cancelled.");
    assertNotHeld(voidHoldOf(businessId, sqlite, payslip));
    if (payslip.documentStatus === "posted") {
      keepVersion(sqlite, { type: "payslip", id: payslipId, action: "voided" });
      sqlite.prepare("UPDATE payslips SET journal_entry_id = NULL WHERE id = ?").run(payslipId);
      removePosting(sqlite, "payslip", payslipId);
    }
    sqlite.prepare("UPDATE payslips SET document_status = 'void', updated_at = ? WHERE id = ?").run(new Date().toISOString(), payslipId);
    logPayslip(businessId, userId, sqlite, "voided", { id: payslipId, number: payslip.payslipNumber, employeeId: payslip.employeeId, period: payslip.period });
  }).immediate();
}

/** Deletes a draft; a posted payslip is voided instead. */
export function deleteDraftPayslip(businessId: string, userId: string, payslipId: string): void {
  assertDeleteDraftPermission(businessId, userId, "payroll", payslipId);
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
