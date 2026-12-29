import { assertUnchanged } from "@/modules/shared/record-version";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, formatMoney, getBusinessTodayIso } from "@/core/format";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { ensureOpeningBalanceEquityAccount, hasOpeningBalance } from "@/modules/accounting/services/opening-balances-service";
import { listAmendmentHistory, supersedePosting } from "@/modules/accounting/services/posting-amendment-service";
import { postTransaction, reverseTransaction } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { addMinor } from "@/modules/accounting/calculations/money";
import { assertMayPostAlone } from "@/modules/approvals/approval-policy";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { releaseStatementMatchesForSource } from "@/modules/banking/matching-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import { recordDocumentTemplateInTransaction } from "@/modules/document-templates/template-service";
import { advanceInputSchema, advanceRepaymentInputSchema, advanceRepaymentsInputSchema, type AdvanceInput, type AdvanceRepaymentInput, type AdvanceRepaymentsInput } from "../payroll-input";
import { employeeStatus } from "../employee-status";
import { periodEnd } from "../payroll-periods";
import { ledgerText } from "../payroll-text";
import { employeeAdvancesAccountId, payrollBankLedger } from "./payroll-accounts";
import { assertNotHeld, closedHold, closedHolds, putAside, type VoidHold } from "./payroll-lock";
import { advanceDeductedSql, advanceRecoveredSql, advanceRepaidSql } from "./payroll-sql";

/**
 * Money given to an employee ahead of the salary. Posting one: Dr Employee
 * Advances, Cr the bank or cash account it came from (or Opening Balance
 * Equity, for one given before the books started). It comes back through
 * payslip lines that name it (payslip-service.ts), or as money the employee
 * hands over (a repayment). Its balance is always worked out, never stored.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];
const RECONCILED = "This advance is in a completed bank reconciliation, so its date, amount and account can't be changed.";

type AdvanceStatus = "draft" | "posted" | "void";
export type AdvanceRecord = {
  id: string;
  advanceNumber: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string | null;
  date: string;
  amountMinor: number;
  monthlyDeductionMinor: number | null;
  deductFrom: string;
  bankAccountId: string | null;
  bankAccountName: string | null;
  accountId: string;
  reference: string | null;
  notes: string | null;
  status: AdvanceStatus;
  createdAt: string;
  /** Deducted by posted payslips. */
  deductedMinor: number;
  /** Paid back in money. */
  repaidMinor: number;
  /** Still owed by the employee; 0 for a draft or a void one. */
  balanceMinor: number;
};

const ADVANCE_SELECT = `
  SELECT a.id, a.advance_number AS advanceNumber, a.employee_id AS employeeId, e.name AS employeeName, e.code AS employeeCode, a.date,
    a.amount_minor AS amountMinor, a.monthly_deduction_minor AS monthlyDeductionMinor, a.deduct_from AS deductFrom,
    a.bank_account_id AS bankAccountId, ba.name AS bankAccountName, a.account_id AS accountId, a.reference, a.notes,
    a.document_status AS status, a.created_at AS createdAt, ${advanceDeductedSql("a")} AS deductedMinor, ${advanceRepaidSql("a")} AS repaidMinor
  FROM employee_advances a INNER JOIN employees e ON e.id = a.employee_id LEFT JOIN bank_accounts ba ON ba.id = a.bank_account_id`;

const withBalance = (row: Omit<AdvanceRecord, "balanceMinor">): AdvanceRecord => ({
  ...row,
  balanceMinor: row.status === "posted" ? row.amountMinor - row.deductedMinor - row.repaidMinor : 0,
});

function readAdvance(sqlite: Sqlite, id: string) {
  const row = sqlite.prepare(`${ADVANCE_SELECT} WHERE a.id = ?`).get(id) as Omit<AdvanceRecord, "balanceMinor"> | undefined;
  return row ? withBalance(row) : null;
}

type AdvanceEvent = {
  id: string;
  kind: "payslip" | "repayment";
  date: string;
  /** The payslip's number, or the repayment's reference. */
  label: string;
  period: string | null;
  payslipId: string | null;
  accountName: string | null;
  amountMinor: number;
  /** A draft payslip holds it without having taken it yet. */
  status: string;
  /** Left to pay after it. */
  balanceMinor: number;
  /** Why a repayment can't be voided now. */
  voidHold: VoidHold | null;
};

/** An advance with everything that came off it, oldest first. */
export function getAdvance(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const advance = readAdvance(sqlite, id);
  if (!advance) return null;
  const rows = sqlite.prepare(`
    SELECT p.id, 'payslip' AS kind, p.date, p.payslip_number AS label, p.period, p.id AS payslipId, NULL AS accountName, SUM(l.amount_minor) AS amountMinor, p.document_status AS status, p.created_at AS createdAt
    FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status <> 'void' WHERE l.advance_id = @id GROUP BY p.id
    UNION ALL
    SELECT r.id, 'repayment', r.date, COALESCE(r.reference, ''), NULL, NULL, ba.name, r.amount_minor, r.document_status, r.created_at
    FROM employee_advance_repayments r INNER JOIN bank_accounts ba ON ba.id = r.bank_account_id WHERE r.advance_id = @id AND r.document_status = 'posted'
    ORDER BY date, createdAt
  `).all({ id }) as Omit<AdvanceEvent, "balanceMinor" | "voidHold">[];
  const holdOf = closedHolds(sqlite);
  let left = advance.amountMinor;
  const history: AdvanceEvent[] = rows.map((row) => {
    if (row.status === "posted") left -= row.amountMinor;
    return { ...row, balanceMinor: left, voidHold: row.kind === "repayment" ? holdOf(row.date) : null };
  });
  return { advance, history, amendmentJournals: listAmendmentHistory(sqlite, "employee_advance", id), voidHold: advance.status === "posted" ? voidHoldOf(businessId, sqlite, advance) : null };
}

export type OpenAdvance = {
  id: string;
  advanceNumber: string;
  employeeId: string;
  date: string;
  amountMinor: number;
  accountId: string;
  /** What a payslip can still deduct. */
  balanceMinor: number;
  /** What the agreed monthly deduction takes from this month's salary; 0 before its first month. */
  proposedMinor: number;
};

/**
 * Advances given by the end of the month (or by `until`) and still owed, oldest
 * first, with what a payslip for `period` should take back. Amounts waiting on other draft payslips count as taken when
 * proposing, so two drafts never propose the same money.
 */
export function openAdvances(sqlite: Sqlite, options: { period: string; until?: string; employeeId?: string; excludePayslipId?: string }): OpenAdvance[] {
  const rows = sqlite.prepare(`
    SELECT a.id, a.advance_number AS advanceNumber, a.employee_id AS employeeId, a.date, a.amount_minor AS amountMinor, a.account_id AS accountId,
      a.monthly_deduction_minor AS monthly, a.deduct_from AS deductFrom,
      a.amount_minor - ${advanceRepaidSql("a")} - COALESCE((
        SELECT SUM(l.amount_minor) FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status = 'posted'
        WHERE l.advance_id = a.id AND p.id <> @exclude), 0) AS balanceMinor,
      COALESCE((SELECT SUM(l.amount_minor) FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status = 'draft'
        WHERE l.advance_id = a.id AND p.id <> @exclude), 0) AS waiting
    FROM employee_advances a
    WHERE a.document_status = 'posted' AND a.date <= @until ${options.employeeId ? "AND a.employee_id = @employee" : ""}
    ORDER BY a.date, a.rowid
  `).all({ until: options.until ?? periodEnd(options.period), exclude: options.excludePayslipId ?? "", ...(options.employeeId ? { employee: options.employeeId } : {}) }) as
    (Omit<OpenAdvance, "proposedMinor"> & { monthly: number | null; deductFrom: string; waiting: number })[];
  return rows.filter((row) => row.balanceMinor > 0).map(({ monthly, deductFrom, waiting, ...row }) => {
    const free = Math.max(0, row.balanceMinor - waiting);
    return { ...row, proposedMinor: options.period < deductFrom ? 0 : Math.min(monthly ?? free, free) };
  });
}

/** Refuses taking back more than is owed, before it was given, or from another employee. Returns the account the line clears. */
export function assertAdvanceDeduction(sqlite: Sqlite, input: { advanceId: string; employeeId: string; date: string; amountMinor: number; excludePayslipId?: string }) {
  const advance = sqlite.prepare("SELECT advance_number AS number, employee_id AS employeeId, date, document_status AS status, account_id AS accountId FROM employee_advances WHERE id = ?")
    .get(input.advanceId) as { number: string; employeeId: string; date: string; status: AdvanceStatus; accountId: string } | undefined;
  if (!advance) throw new Error("An advance on this payslip no longer exists. Remove its line.");
  if (advance.employeeId !== input.employeeId) throw new Error(`Advance ${advance.number} belongs to another employee. Remove its line.`);
  if (advance.status !== "posted") throw new Error(`Advance ${advance.number} is ${advance.status === "void" ? "void" : "still a draft"}. Remove its line.`);
  if (advance.date > input.date) throw new Error(`Advance ${advance.number} was given on ${formatDate(advance.date)}, after this payslip's date. Remove its line, or date the payslip later.`);
  const balance = openAdvances(sqlite, { period: "9999-12", employeeId: input.employeeId, excludePayslipId: input.excludePayslipId }).find((row) => row.id === input.advanceId)?.balanceMinor ?? 0;
  if (input.amountMinor > balance) throw new Error(`Advance ${advance.number} has less left than this payslip deducts. Lower the deduction.`);
  return advance.accountId;
}

const log = (businessId: string, userId: string, sqlite: Sqlite, action: "created" | "updated" | "posted" | "voided" | "deleted", advance: { id: string; number: string; employeeId: string }, verb: string) => {
  const employee = sqlite.prepare("SELECT name FROM employees WHERE id = ?").get(advance.employeeId) as { name: string } | undefined;
  // Amounts stay in payroll, not in the log.
  recordActivity(businessId, {
    userId, action, entityType: "employee_advance", entityId: advance.id, entityNumber: advance.number,
    summary: `${verb} advance ${advance.number}${employee ? ` for ${employee.name}` : ""}`, details: { employeeId: advance.employeeId }, sqlite,
  });
};

/** What the account of `advance` holds beyond the advances of employees, the given one left out. */
function unassignedAdvances(sqlite: Sqlite, advance: AdvanceRecord) {
  const { ledger } = sqlite.prepare(`
    SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS ledger FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' WHERE jl.account_id = ?
  `).get(advance.accountId) as { ledger: number };
  const { open } = sqlite.prepare(`
    SELECT COALESCE(SUM(CASE WHEN a.id = @id THEN 0 ELSE a.amount_minor END - ${advanceRecoveredSql("a")}), 0) AS open
    FROM employee_advances a WHERE a.account_id = @account AND a.document_status = 'posted'
  `).get({ id: advance.id, account: advance.accountId }) as { open: number };
  return ledger - open;
}

function postAdvance(sqlite: Sqlite, id: string) {
  const advance = readAdvance(sqlite, id)!;
  const from: { accountId: string; amountMinor: number }[] = [];
  if (advance.bankAccountId) from.push({ accountId: payrollBankLedger(sqlite, advance.bankAccountId).id, amountMinor: advance.amountMinor });
  else {
    if (hasOpeningBalance(sqlite, advance.accountId)) {
      throw new Error("Employee advances already have an amount on the opening balances page. Clear it there first, or it would count twice.");
    }
    // A loan booked by hand before payroll kept the account is already in its balance: name whose it is, and add only the rest.
    const booked = Math.min(advance.amountMinor, Math.max(0, unassignedAdvances(sqlite, advance)));
    if (booked) from.push({ accountId: advance.accountId, amountMinor: booked });
    if (booked < advance.amountMinor) from.push({ accountId: ensureOpeningBalanceEquityAccount(sqlite), amountMinor: advance.amountMinor - booked });
  }
  // The ledger says which advance, not whose: more people read it than may see payroll. A typed reference may name somebody and stays on the advance.
  const reference = advance.advanceNumber;
  postTransaction(sqlite, {
    sourceType: "employee_advance",
    sourceId: id,
    date: advance.date,
    description: ledgerText.advance(advance.advanceNumber),
    lines: [
      { accountId: advance.accountId, description: ledgerText.advance(advance.advanceNumber), debitMinor: advance.amountMinor, reference },
      ...from.map(({ accountId, amountMinor }) => ({ accountId, description: ledgerText.advance(advance.advanceNumber), creditMinor: amountMinor, reference })),
    ],
  });
}

/** Creates, edits or posts an advance. A posted one can be edited: its entry is reversed and posted again. */
export function saveAdvance(businessId: string, userId: string, input: AdvanceInput, intent: "draft" | "post"): string {
  assertSavePermission(businessId, userId, "payroll", input.id, intent);
  const data = advanceInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = data.id || randomUUID();
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const current = data.id ? readAdvance(sqlite, id) : null;
    if (data.id && !current) throw new Error("Advance not found.");
    if (current?.status === "void") throw new Error("A void advance can't be changed.");
    if (current) assertUnchanged(sqlite, "employee_advances", id, data.version, "advance");
    const posted = current?.status === "posted";
    if (posted) assertMutationPermission(businessId, userId, "payroll", "post");
    const employee = sqlite.prepare("SELECT name, is_active AS isActive, leaving_date AS leavingDate FROM employees WHERE id = ?").get(data.employeeId) as { name: string; isActive: number; leavingDate: string | null } | undefined;
    if (!employee) throw new Error("Employee not found.");
    if (data.employeeId !== current?.employeeId) {
      const status = employeeStatus({ isActive: Boolean(employee.isActive), leavingDate: employee.leavingDate }, getBusinessTodayIso());
      if (status === "inactive") throw new Error(`${employee.name} is inactive.`);
      // One given before they left can still be entered: the final payslip takes it back.
      if (status === "left" && data.date > employee.leavingDate!) throw new Error(`${employee.name} left on ${formatDate(employee.leavingDate)}.`);
    }
    if (data.bankAccountId && data.bankAccountId !== current?.bankAccountId) payrollBankLedger(sqlite, data.bankAccountId);

    const values = [data.employeeId, data.date, data.amountMinor, data.monthlyDeductionMinor, data.deductFrom, data.bankAccountId, data.reference, data.notes, now] as const;
    // The reference and the notes are not in the ledger.
    const entryChanged = !current || current.date !== data.date || current.amountMinor !== data.amountMinor || current.bankAccountId !== data.bankAccountId || current.employeeId !== data.employeeId;
    // How a posted advance is taken back can be agreed again at any time: only a changed entry meets the lock.
    if (!posted || entryChanged) assertDateNotLocked(sqlite, data.date, "Advance");
    if (posted && entryChanged) {
      assertDateNotLocked(sqlite, current.date, "Advance");
      const recovered = current.deductedMinor + current.repaidMinor;
      if (data.employeeId !== current.employeeId && (recovered || onPayslips(sqlite, id).length)) throw new Error("Part of this advance is already on a payslip or repaid, so it stays with this employee.");
      if (data.amountMinor < recovered) throw new Error("More than this amount is repaid already.");
      const first = sqlite.prepare(`SELECT MIN(date) AS date FROM (
        SELECT p.date FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status <> 'void' WHERE l.advance_id = @id
        UNION ALL SELECT date FROM employee_advance_repayments WHERE advance_id = @id AND document_status = 'posted')`).get({ id }) as { date: string | null };
      if (first.date && data.date > first.date) throw new Error(`Part of this advance was repaid on ${formatDate(first.date)}, so it can't be dated later.`);
      if (current.date !== data.date || current.amountMinor !== data.amountMinor || current.bankAccountId !== data.bankAccountId) releaseStatementMatchesForSource(sqlite, "employee_advance", id, RECONCILED);
      supersedePosting(sqlite, { sourceType: "employee_advance", documentId: id, documentLabel: "advance", documentNumber: current.advanceNumber, taxDate: current.date });
    }
    // One given before the books started moves no money now.
    if ((data.bankAccountId || (posted && current.bankAccountId)) && (posted ? entryChanged : intent === "post")) assertMayPostAlone(businessId, userId, "supplier_payment", Math.max(data.amountMinor, posted ? current.amountMinor : 0), sqlite, posted ? "advance" : undefined);
    let number = current?.advanceNumber;
    if (current) {
      sqlite.prepare(`UPDATE employee_advances SET employee_id = ?, date = ?, amount_minor = ?, monthly_deduction_minor = ?, deduct_from = ?, bank_account_id = ?,
        reference = ?, notes = ?, updated_at = ? WHERE id = ?`).run(...values, id);
    } else {
      assertDocumentCapacity(businessId, sqlite, "employee_advances");
      number = allocateNumber(sqlite, "employeeAdvance");
      sqlite.prepare(`INSERT INTO employee_advances (employee_id, date, amount_minor, monthly_deduction_minor, deduct_from, bank_account_id, reference, notes, updated_at,
        id, advance_number, account_id, document_status, created_by, created_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'draft', ?, ?)`)
        .run(...values, id, number, employeeAdvancesAccountId(sqlite), userId, now);
      recordDocumentTemplateInTransaction(sqlite, "employee-advance", id);
    }
    if (intent === "post" || posted) {
      if (!posted || entryChanged) postAdvance(sqlite, id);
      if (!posted) sqlite.prepare("UPDATE employee_advances SET document_status = 'posted', posted_at = ? WHERE id = ?").run(now, id);
    }
    log(businessId, userId, sqlite, intent === "post" && !posted ? "posted" : current ? "updated" : "created", { id, number: number!, employeeId: data.employeeId },
      intent === "post" && !posted ? "Recorded" : current ? (posted ? "Updated" : "Updated draft") : "Created draft");
  }).immediate();
  return id;
}

export function postDraftAdvance(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const advance = readAdvance(sqlite, id);
    if (!advance) throw new Error("Advance not found.");
    if (advance.status !== "draft") throw new Error("Only a draft advance can be posted.");
    if (advance.bankAccountId) assertMayPostAlone(businessId, userId, "supplier_payment", advance.amountMinor, sqlite);
    assertDateNotLocked(sqlite, advance.date, "Advance");
    postAdvance(sqlite, id);
    const now = new Date().toISOString();
    sqlite.prepare("UPDATE employee_advances SET document_status = 'posted', posted_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    log(businessId, userId, sqlite, "posted", { id, number: advance.advanceNumber, employeeId: advance.employeeId }, "Recorded");
  }).immediate();
}

/** Numbers of the payslips, drafts included, that take this advance back. */
const onPayslips = (sqlite: Sqlite, id: string) => sqlite.prepare(`
  SELECT DISTINCT p.payslip_number AS number, p.id, p.document_status = 'draft' AS isDraft FROM payslip_lines l INNER JOIN payslips p ON p.id = l.payslip_id AND p.document_status <> 'void' WHERE l.advance_id = ? ORDER BY 1
`).all(id) as { id: string; number: string; isDraft: number }[];

/** Why a posted advance can't be voided, or null. */
function voidHoldOf(businessId: string, sqlite: Sqlite, advance: AdvanceRecord): VoidHold | null {
  const closed = closedHold(sqlite, advance.date);
  if (closed) return closed;
  const payslips = onPayslips(sqlite, advance.id);
  if (payslips.length) return {
    reason: `${advance.advanceNumber} is deducted on ${payslips.map((row) => row.number).join(", ")}. ${putAside(payslips)} or change ${payslips.length === 1 ? "that payslip" : "those payslips"} first.`,
    links: payslips.map(({ id, number }) => ({ text: number, href: `/b/${businessId}/payroll/payslips/${id}` })),
  };
  if (advance.repaidMinor) return { reason: `${advance.advanceNumber} has a repayment. Void the repayment first.`, links: [] };
  return null;
}

export function voidAdvance(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const advance = readAdvance(sqlite, id);
    if (!advance) throw new Error("Advance not found.");
    if (advance.status !== "posted") throw new Error("Only a posted advance can be voided.");
    assertNotHeld(voidHoldOf(businessId, sqlite, advance));
    releaseStatementMatchesForSource(sqlite, "employee_advance", id, "This advance is in a completed bank reconciliation and can't be voided.");
    reverseTransaction(sqlite, {
      originalSourceType: "employee_advance", originalSourceId: id, reversalSourceType: "employee_advance_void", reversalSourceId: id,
      date: getBusinessTodayIso(), description: ledgerText.voided(ledgerText.advance(advance.advanceNumber)),
    });
    const now = new Date().toISOString();
    sqlite.prepare("UPDATE employee_advances SET document_status = 'void', voided_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    log(businessId, userId, sqlite, "voided", { id, number: advance.advanceNumber, employeeId: advance.employeeId }, "Voided");
  }).immediate();
}

export function deleteDraftAdvance(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  sqlite.transaction(() => {
    const advance = readAdvance(sqlite, id);
    if (!advance) throw new Error("Advance not found.");
    if (advance.status !== "draft") throw new Error("Only a draft advance can be deleted.");
    files = detachDocumentAttachmentsInTransaction(sqlite, "employee_advance", id);
    sqlite.prepare("DELETE FROM document_template_choices WHERE document_type = 'employee-advance' AND document_id = ?").run(id);
    sqlite.prepare("DELETE FROM employee_advances WHERE id = ?").run(id);
    log(businessId, userId, sqlite, "deleted", { id, number: advance.advanceNumber, employeeId: advance.employeeId }, "Deleted draft");
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}

const money = (sqlite: Sqlite, minor: number) => { const currency = getBaseCurrency(sqlite); return formatMoney(minor, currency.code, currency.minor_unit); };

/** The employee hands money back: Dr bank or cash, Cr Employee Advances. */
export function recordAdvanceRepayment(businessId: string, userId: string, advanceId: string, input: AdvanceRepaymentInput): string {
  assertMutationPermission(businessId, userId, "payroll", "post");
  const data = advanceRepaymentInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = randomUUID();
  sqlite.transaction(() => {
    const advance = readAdvance(sqlite, advanceId);
    if (!advance) throw new Error("Advance not found.");
    if (advance.status !== "posted") throw new Error("Only a posted advance can be repaid.");
    if (data.amountMinor > advance.balanceMinor) throw new Error(`${money(sqlite, advance.balanceMinor)} is left on ${advance.advanceNumber}.`);
    if (data.date < advance.date) throw new Error("The repayment is dated before the advance.");
    assertDateNotLocked(sqlite, data.date, "Advance repayment");
    assertMayPostAlone(businessId, userId, "receipt", data.amountMinor, sqlite);
    const bank = payrollBankLedger(sqlite, data.bankAccountId);
    sqlite.prepare(`INSERT INTO employee_advance_repayments (id, advance_id, date, amount_minor, bank_account_id, reference, document_status, created_by, created_at)
      VALUES (?, ?, ?, ?, ?, ?, 'posted', ?, ?)`).run(id, advanceId, data.date, data.amountMinor, data.bankAccountId, data.reference, userId, new Date().toISOString());
    const description = ledgerText.repayment(advance.advanceNumber);
    postTransaction(sqlite, {
      sourceType: "employee_advance_repayment", sourceId: id, date: data.date, description,
      lines: [
        { accountId: bank.id, description, debitMinor: data.amountMinor, reference: advance.advanceNumber },
        { accountId: advance.accountId, description, creditMinor: data.amountMinor, reference: advance.advanceNumber },
      ],
    });
    log(businessId, userId, sqlite, "updated", { id: advanceId, number: advance.advanceNumber, employeeId: advance.employeeId }, "Recorded a repayment of");
  }).immediate();
  return id;
}

/** Money handed back for several advances, all or none; each advance keeps its own repayment. */
export function recordAdvanceRepayments(businessId: string, userId: string, input: AdvanceRepaymentsInput): string[] {
  assertMutationPermission(businessId, userId, "payroll", "post");
  const { lines, ...repayment } = advanceRepaymentsInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => {
    assertMayPostAlone(businessId, userId, "receipt", addMinor(lines.map((line) => line.amountMinor)), sqlite);
    return lines.map(({ advanceId, amountMinor }) => recordAdvanceRepayment(businessId, userId, advanceId, { ...repayment, amountMinor }));
  }).immediate();
}

/** Every advance still owed, oldest first: what an employee can hand money back for. */
export function listOpenAdvances(businessId: string, userId: string): OpenAdvance[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return openAdvances(getBusinessDb(businessId, userId).sqlite, { period: "9999-12", until: "9999-12-31" });
}

/** The advance a repayment belongs to: a repayment has no page of its own. */
export function advanceOfRepayment(businessId: string, userId: string, repaymentId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return (getBusinessDb(businessId, userId).sqlite.prepare("SELECT advance_id AS id FROM employee_advance_repayments WHERE id = ?").get(repaymentId) as { id: string } | undefined)?.id ?? null;
}

export function voidAdvanceRepayment(businessId: string, userId: string, repaymentId: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  let advanceId = "";
  sqlite.transaction(() => {
    const repayment = sqlite.prepare(`
      SELECT r.advance_id AS advanceId, r.date, r.document_status AS status, a.advance_number AS number, a.employee_id AS employeeId
      FROM employee_advance_repayments r INNER JOIN employee_advances a ON a.id = r.advance_id WHERE r.id = ?
    `).get(repaymentId) as { advanceId: string; date: string; status: string; number: string; employeeId: string } | undefined;
    if (!repayment) throw new Error("Repayment not found.");
    if (repayment.status !== "posted") throw new Error("This repayment is already void.");
    advanceId = repayment.advanceId;
    assertNotHeld(closedHold(sqlite, repayment.date));
    releaseStatementMatchesForSource(sqlite, "employee_advance_repayment", repaymentId, "This repayment is in a completed bank reconciliation and can't be voided.");
    reverseTransaction(sqlite, {
      originalSourceType: "employee_advance_repayment", originalSourceId: repaymentId, reversalSourceType: "employee_advance_repayment_void", reversalSourceId: repaymentId,
      date: getBusinessTodayIso(), description: ledgerText.voided(ledgerText.repayment(repayment.number)),
    });
    sqlite.prepare("UPDATE employee_advance_repayments SET document_status = 'void', voided_at = ? WHERE id = ?").run(new Date().toISOString(), repaymentId);
    log(businessId, userId, sqlite, "updated", { id: repayment.advanceId, number: repayment.number, employeeId: repayment.employeeId }, "Voided a repayment of");
  }).immediate();
  return advanceId;
}
