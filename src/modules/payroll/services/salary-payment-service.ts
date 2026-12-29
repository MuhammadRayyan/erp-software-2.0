import { assertUnchanged } from "@/modules/shared/record-version";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { addMinor } from "@/modules/accounting/calculations/money";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { allocateNumber } from "@/modules/accounting/services/numbering-service";
import { listAmendmentHistory, supersedePosting } from "@/modules/accounting/services/posting-amendment-service";
import { postTransaction, reverseTransaction } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { assertMayPostAlone } from "@/modules/approvals/approval-policy";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { releaseStatementMatchesForSource } from "@/modules/banking/matching-service";
import { paySalariesInputSchema, salaryPaymentInputSchema, type PayMethod, type PaySalariesInput, type SalaryPaymentInput } from "../payroll-input";
import { ledgerText } from "../payroll-text";
import { payrollBankLedger, payrollPayableAccountId, startAccount, type PayrollBankAccount } from "./payroll-accounts";
import { assertNotHeld, closedHold } from "./payroll-lock";
import { payslipPaidSql } from "./payroll-sql";

/**
 * Paying salaries: one payment out of a bank or cash account for one or many
 * payslips, each in full or in part. Posting: Dr Payroll Payable per employee,
 * Cr the account. One payment is one line on the bank's register, as a WPS or
 * bulk transfer is; "separately" makes one payment per employee instead, for
 * transfers the bank shows one by one. Like other money out it follows the
 * approval rule of payments; payroll has no queue, so whoever needs approval
 * saves a draft and someone who may post it does.
 */

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];
const RECONCILED = "This salary payment is in a completed bank reconciliation, so its date, amounts and account can't be changed.";

type SalaryPaymentStatus = "draft" | "posted" | "void";
export type SalaryPaymentRecord = {
  id: string;
  paymentNumber: string;
  date: string;
  bankAccountId: string;
  bankAccountName: string;
  totalMinor: number;
  reference: string | null;
  notes: string | null;
  status: SalaryPaymentStatus;
  createdAt: string;
  updatedAt: string;
};
export type SalaryPaymentLineRecord = {
  id: string;
  payslipId: string;
  payslipNumber: string;
  period: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string | null;
  payMethod: PayMethod;
  iban: string | null;
  netMinor: number;
  /** Net pay less every other posted payment: the most this line can be. */
  payableMinor: number;
  amountMinor: number;
};

const readPayment = (sqlite: Sqlite, id: string) => sqlite.prepare(`
  SELECT sp.id, sp.payment_number AS paymentNumber, sp.date, sp.bank_account_id AS bankAccountId, ba.name AS bankAccountName, sp.total_minor AS totalMinor,
    sp.reference, sp.notes, sp.document_status AS status, sp.created_at AS createdAt, sp.updated_at AS updatedAt
  FROM salary_payments sp INNER JOIN bank_accounts ba ON ba.id = sp.bank_account_id WHERE sp.id = ?
`).get(id) as SalaryPaymentRecord | undefined;

const readLines = (sqlite: Sqlite, paymentId: string) => sqlite.prepare(`
  SELECT l.id, l.payslip_id AS payslipId, p.payslip_number AS payslipNumber, p.period, e.id AS employeeId, e.name AS employeeName, e.code AS employeeCode,
    e.pay_method AS payMethod, e.iban, p.net_amount_minor AS netMinor, l.amount_minor AS amountMinor,
    p.net_amount_minor - p.settled_minor - COALESCE((SELECT SUM(o.amount_minor) FROM salary_payment_lines o INNER JOIN salary_payments os ON os.id = o.payment_id AND os.document_status = 'posted'
      WHERE o.payslip_id = p.id AND o.payment_id <> l.payment_id), 0) AS payableMinor
  FROM salary_payment_lines l INNER JOIN payslips p ON p.id = l.payslip_id INNER JOIN employees e ON e.id = p.employee_id
  WHERE l.payment_id = ? ORDER BY l.position, l.rowid
`).all(paymentId) as SalaryPaymentLineRecord[];

export function getSalaryPayment(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const payment = readPayment(sqlite, id);
  if (!payment) return null;
  return { payment, lines: readLines(sqlite, id), amendmentJournals: listAmendmentHistory(sqlite, "salary_payment", id), voidHold: payment.status === "posted" ? closedHold(sqlite, payment.date) : null };
}

export type UnpaidPayslip = {
  id: string;
  payslipNumber: string;
  period: string;
  date: string;
  employeeId: string;
  employeeName: string;
  employeeCode: string | null;
  department: string | null;
  payMethod: PayMethod;
  netMinor: number;
  balanceMinor: number;
};

/** Posted payslips not fully paid yet, newest month first: what a salary payment is made from. */
export function listUnpaidPayslips(businessId: string, userId: string): UnpaidPayslip[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT * FROM (
      SELECT p.id, p.payslip_number AS payslipNumber, p.period, p.date, e.id AS employeeId, e.name AS employeeName, e.code AS employeeCode, d.name AS department,
        e.pay_method AS payMethod, p.net_amount_minor AS netMinor, p.net_amount_minor - ${payslipPaidSql("p")} AS balanceMinor
      FROM payslips p INNER JOIN employees e ON e.id = p.employee_id LEFT JOIN departments d ON d.id = e.department_id
      WHERE p.document_status = 'posted' AND p.net_amount_minor > 0
    ) WHERE balanceMinor > 0 ORDER BY period DESC, employeeName COLLATE NOCASE, date
  `).all() as UnpaidPayslip[];
}

/** Every payslip in the payment must still owe at least its amount: two people may be paying the same month. */
function assertPayable(sqlite: Sqlite, lines: readonly { payslipId: string; amountMinor: number }[], exceptPaymentId: string) {
  const find = sqlite.prepare(`
    SELECT p.payslip_number AS number, p.document_status AS status, e.name AS employee, p.net_amount_minor - p.settled_minor - COALESCE((
      SELECT SUM(l.amount_minor) FROM salary_payment_lines l INNER JOIN salary_payments sp ON sp.id = l.payment_id AND sp.document_status = 'posted'
      WHERE l.payslip_id = p.id AND sp.id <> ?), 0) AS payable
    FROM payslips p INNER JOIN employees e ON e.id = p.employee_id WHERE p.id = ?
  `);
  for (const line of lines) {
    const payslip = find.get(exceptPaymentId, line.payslipId) as { number: string; status: string; employee: string; payable: number } | undefined;
    if (!payslip) throw new Error("A payslip in this payment no longer exists.");
    if (payslip.status !== "posted") throw new Error(`Payslip ${payslip.number} for ${payslip.employee} is ${payslip.status === "void" ? "void" : "still a draft"}. Post it before paying it.`);
    if (payslip.payable <= 0) throw new Error(`Payslip ${payslip.number} for ${payslip.employee} is already paid.`);
    if (line.amountMinor > payslip.payable) throw new Error(`The amount for ${payslip.employee} is more than is left to pay on ${payslip.number}.`);
  }
}

function postPayment(sqlite: Sqlite, id: string) {
  const payment = readPayment(sqlite, id)!;
  const lines = readLines(sqlite, id);
  assertPayable(sqlite, lines, id);
  const bank = payrollBankLedger(sqlite, payment.bankAccountId);
  const payable = payrollPayableAccountId(sqlite);
  // The ledger and the bank's register say which payslips, not whose, and carry our number: a typed reference may name somebody and stays on the payment.
  const reference = payment.paymentNumber;
  postTransaction(sqlite, {
    sourceType: "salary_payment", sourceId: id, date: payment.date, description: ledgerText.salaryPayment(payment.paymentNumber),
    lines: [
      ...lines.map((line) => ({ accountId: payable, description: ledgerText.salaryPaid(line.payslipNumber), debitMinor: line.amountMinor, reference })),
      { accountId: bank.id, description: ledgerText.salaryPayment(payment.paymentNumber), creditMinor: payment.totalMinor, reference },
    ],
  });
}

const log = (businessId: string, userId: string, sqlite: Sqlite, action: "created" | "updated" | "posted" | "voided" | "deleted", payment: { id: string; number: string; employees: number }, verb: string, note = "") =>
  // Amounts stay in payroll, not in the log.
  recordActivity(businessId, {
    userId, action, entityType: "salary_payment", entityId: payment.id, entityNumber: payment.number,
    summary: `${verb} salary payment ${payment.number} for ${payment.employees} ${payment.employees === 1 ? "employee" : "employees"}${note}`, sqlite,
  });

const setLines = (sqlite: Sqlite, paymentId: string, lines: readonly { payslipId: string; amountMinor: number }[]) => {
  sqlite.prepare("DELETE FROM salary_payment_lines WHERE payment_id = ?").run(paymentId);
  const insert = sqlite.prepare("INSERT INTO salary_payment_lines (id, payment_id, payslip_id, amount_minor, position) VALUES (?, ?, ?, ?, ?)");
  lines.forEach((line, index) => insert.run(randomUUID(), paymentId, line.payslipId, line.amountMinor, index + 1));
};

/**
 * Creates, edits or posts a salary payment and returns the ids (several when
 * paid separately). A posted one can be edited: its entry is reversed and
 * posted again.
 */
export function saveSalaryPayment(businessId: string, userId: string, input: SalaryPaymentInput, intent: "draft" | "post"): string[] {
  assertSavePermission(businessId, userId, "payroll", input.id, intent);
  const data = salaryPaymentInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  const ids: string[] = [];
  sqlite.transaction(() => {
    if (data.id) {
      const id = data.id;
      const current = readPayment(sqlite, id);
      if (!current) throw new Error("Salary payment not found.");
      if (current.status === "void") throw new Error("A void salary payment can't be changed.");
      assertUnchanged(sqlite, "salary_payments", id, data.version, "salary payment");
      const posted = current.status === "posted";
      if (posted) assertMutationPermission(businessId, userId, "payroll", "post");
      if (data.bankAccountId !== current.bankAccountId) payrollBankLedger(sqlite, data.bankAccountId);
      const totalMinor = addMinor(data.lines.map((line) => line.amountMinor));
      const key = (rows: readonly { payslipId: string; amountMinor: number }[]) => rows.map((row) => `${row.payslipId}:${row.amountMinor}`).sort().join();
      const bankChanged = current.date !== data.date || current.totalMinor !== totalMinor || current.bankAccountId !== data.bankAccountId;
      const ledgerChanged = bankChanged || key(readLines(sqlite, id)) !== key(data.lines);
      let note = "";
      if (!posted || ledgerChanged) assertDateNotLocked(sqlite, data.date, "Salary payment");
      if (posted && ledgerChanged) {
        assertDateNotLocked(sqlite, current.date, "Salary payment");
        if (bankChanged) releaseStatementMatchesForSource(sqlite, "salary_payment", id, RECONCILED);
        const amendment = supersedePosting(sqlite, { sourceType: "salary_payment", documentId: id, documentLabel: "salary payment", documentNumber: current.paymentNumber, taxDate: current.date });
        note = `; ${amendment.supersededEntryNumber} was replaced`;
      }
      assertPayable(sqlite, data.lines, id);
      if (posted ? ledgerChanged : intent === "post") assertMayPostAlone(businessId, userId, "supplier_payment", posted ? Math.max(totalMinor, current.totalMinor) : totalMinor, sqlite, posted ? "salary payment" : undefined);
      sqlite.prepare("UPDATE salary_payments SET date = ?, bank_account_id = ?, total_minor = ?, reference = ?, notes = ?, updated_at = ? WHERE id = ?")
        .run(data.date, data.bankAccountId, totalMinor, data.reference, data.notes, now, id);
      setLines(sqlite, id, data.lines);
      if (intent === "post" || posted) {
        if (!posted || ledgerChanged) postPayment(sqlite, id);
        if (!posted) sqlite.prepare("UPDATE salary_payments SET document_status = 'posted', posted_at = ? WHERE id = ?").run(now, id);
      }
      log(businessId, userId, sqlite, intent === "post" && !posted ? "posted" : "updated", { id, number: current.paymentNumber, employees: data.lines.length }, intent === "post" && !posted ? "Recorded" : posted ? "Updated" : "Updated draft", note);
      ids.push(id);
      return;
    }

    assertDateNotLocked(sqlite, data.date, "Salary payment");
    payrollBankLedger(sqlite, data.bankAccountId);
    assertPayable(sqlite, data.lines, "");
    // One decision for all of it, also when each employee gets a payment of their own.
    if (intent === "post") assertMayPostAlone(businessId, userId, "supplier_payment", addMinor(data.lines.map((line) => line.amountMinor)), sqlite);
    for (const lines of data.separately ? data.lines.map((line) => [line]) : [data.lines]) {
      assertDocumentCapacity(businessId, sqlite, "salary_payments");
      const id = randomUUID();
      const number = allocateNumber(sqlite, "salaryPayment");
      sqlite.prepare(`INSERT INTO salary_payments (id, payment_number, date, bank_account_id, total_minor, reference, notes, document_status, created_by, created_at, updated_at, posted_at)
        VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`).run(id, number, data.date, data.bankAccountId, addMinor(lines.map((line) => line.amountMinor)), data.reference, data.notes, intent === "post" ? "posted" : "draft", userId, now, now, intent === "post" ? now : null);
      setLines(sqlite, id, lines);
      if (intent === "post") postPayment(sqlite, id);
      log(businessId, userId, sqlite, intent === "post" ? "posted" : "created", { id, number, employees: lines.length }, intent === "post" ? "Recorded" : "Created draft");
      ids.push(id);
    }
  }).immediate();
  return ids;
}

/** Pays a month in one go: a payment from each account, all or none; as drafts for someone who may not post them alone. */
export function paySalaries(businessId: string, userId: string, input: PaySalariesInput, intent: "draft" | "post" = "post"): string[] {
  const { date, reference, groups } = paySalariesInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => {
    if (intent === "post") assertMayPostAlone(businessId, userId, "supplier_payment", addMinor(groups.flatMap(({ lines }) => lines.map((line) => line.amountMinor))), sqlite);
    return groups.flatMap(({ bankAccountId, lines }) => saveSalaryPayment(businessId, userId, { date, reference, bankAccountId, lines }, intent));
  }).immediate();
}

/** The account each way of paying starts with (startAccount). */
export function usualAccounts(sqlite: Sqlite, accounts: readonly PayrollBankAccount[]): Record<PayMethod, string> {
  const last = lastPaidFrom(sqlite);
  return { wps: startAccount(accounts, "wps", last.wps), bank: startAccount(accounts, "bank", last.bank), cash: startAccount(accounts, "cash", last.cash) };
}

/** The account salaries paid this way last left from. */
export function lastPaidFrom(sqlite: Sqlite): Partial<Record<PayMethod, string>> {
  const rows = sqlite.prepare(`
    SELECT payMethod, bankAccountId FROM (
      SELECT e.pay_method AS payMethod, sp.bank_account_id AS bankAccountId, ROW_NUMBER() OVER (PARTITION BY e.pay_method ORDER BY sp.date DESC, sp.rowid DESC) AS place
      FROM salary_payments sp INNER JOIN salary_payment_lines l ON l.payment_id = sp.id INNER JOIN payslips p ON p.id = l.payslip_id INNER JOIN employees e ON e.id = p.employee_id
      WHERE sp.document_status = 'posted' AND sp.id IN (SELECT id FROM salary_payments WHERE document_status = 'posted' ORDER BY date DESC, rowid DESC LIMIT 12)
    ) WHERE place = 1
  `).all() as { payMethod: PayMethod; bankAccountId: string }[];
  return Object.fromEntries(rows.map((row) => [row.payMethod, row.bankAccountId]));
}

export function postDraftSalaryPayment(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const payment = readPayment(sqlite, id);
    if (!payment) throw new Error("Salary payment not found.");
    if (payment.status !== "draft") throw new Error("Only a draft salary payment can be posted.");
    assertMayPostAlone(businessId, userId, "supplier_payment", payment.totalMinor, sqlite);
    assertDateNotLocked(sqlite, payment.date, "Salary payment");
    postPayment(sqlite, id);
    const now = new Date().toISOString();
    sqlite.prepare("UPDATE salary_payments SET document_status = 'posted', posted_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    log(businessId, userId, sqlite, "posted", { id, number: payment.paymentNumber, employees: readLines(sqlite, id).length }, "Recorded");
  }).immediate();
}

/** Its payslips become unpaid again. */
export function voidSalaryPayment(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const payment = readPayment(sqlite, id);
    if (!payment) throw new Error("Salary payment not found.");
    if (payment.status !== "posted") throw new Error("Only a posted salary payment can be voided.");
    assertNotHeld(closedHold(sqlite, payment.date));
    releaseStatementMatchesForSource(sqlite, "salary_payment", id, "This salary payment is in a completed bank reconciliation and can't be voided.");
    reverseTransaction(sqlite, {
      originalSourceType: "salary_payment", originalSourceId: id, reversalSourceType: "salary_payment_void", reversalSourceId: id,
      date: getBusinessTodayIso(), description: ledgerText.voided(ledgerText.salaryPayment(payment.paymentNumber)),
    });
    const now = new Date().toISOString();
    sqlite.prepare("UPDATE salary_payments SET document_status = 'void', voided_at = ?, updated_at = ? WHERE id = ?").run(now, now, id);
    log(businessId, userId, sqlite, "voided", { id, number: payment.paymentNumber, employees: readLines(sqlite, id).length }, "Voided");
  }).immediate();
}

export function deleteDraftSalaryPayment(businessId: string, userId: string, id: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  sqlite.transaction(() => {
    const payment = readPayment(sqlite, id);
    if (!payment) throw new Error("Salary payment not found.");
    if (payment.status !== "draft") throw new Error("Only a draft salary payment can be deleted.");
    const employees = readLines(sqlite, id).length;
    files = detachDocumentAttachmentsInTransaction(sqlite, "salary_payment", id);
    sqlite.prepare("DELETE FROM salary_payments WHERE id = ?").run(id);
    log(businessId, userId, sqlite, "deleted", { id, number: payment.paymentNumber, employees }, "Deleted draft");
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}
