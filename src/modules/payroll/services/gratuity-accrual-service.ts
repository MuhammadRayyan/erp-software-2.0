import { randomUUID } from "node:crypto";
import { insertAccountRow } from "@/modules/accounting/services/account-group-service";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { formatDate } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { addMinor } from "@/modules/accounting/calculations/money";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { postTransaction, reverseTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { periodLabel } from "../payroll-periods";
import { ledgerText } from "../payroll-text";
import { closedTexts } from "./payroll-lock";
import { calculateUaeEosb } from "./eosb-calculator";
import { basicOf } from "./pay-lines";
import { readSalaries, salaryFor } from "./salary-records";
import { unpaidDaysUntil } from "./unpaid-days";

/**
 * Monthly end-of-service gratuity (EOSB) accrual.
 *
 * For each employee the provision is topped up (or released) to the accrued
 * EOSB liability at month end, as computed by the statutory calculator:
 *   movement = liability at month end - provision already booked
 * where "booked" is every earlier posted accrual less the provision drawn down
 * by posted final-settlement payslips on or before month end. The month's run
 * posts one journal (Dr gratuity expense / Cr EOSB provision, per employee;
 * the reverse for releases). Running a month again replaces that month's
 * journal in place, so a month is never accrued twice. Whoever is settled, or
 * inactive without a leaving date, is accrued to zero, which releases any
 * provision left.
 *
 * What the account holds before the first run (the old books' provision, from
 * the opening balances) is nobody's: the first run books only the difference
 * and gives each employee their full amount, so the two agree from then on.
 */

export const GRATUITY_EXPENSE_ACCOUNT_ID = "acct-gratuity-expense-6150";
export const GRATUITY_PROVISION_ACCOUNT_ID = "acct-eosb-provision-2250";
const GRATUITY_EXPENSE_NAME = "End of Service Gratuity Expense";
const GRATUITY_PROVISION_NAME = "End of Service Benefits Provision";
const GRATUITY_ACCOUNT = /gratuity|end[\s-]of[\s-]service|eosb/i;
const SOURCE_TYPE = "gratuity_accrual";
const REVERSAL_SOURCE_TYPE = "gratuity_accrual_reversal";
const LOCK_LABEL = "Monthly gratuity entries";
const PERIOD = /^(\d{4})-(0[1-9]|1[0-2])$/;

export type GratuityAccrualLine = {
  employeeId: string;
  employeeName: string;
  employeeCode: string | null;
  isActive: boolean;
  joiningDate: string | null;
  basicSalaryMinor: number;
  /** Accrued EOSB liability at month end (0 when not yet eligible, inactive or not set up). */
  liabilityMinor: number;
  /** Provision booked before this month's run, after drawdowns up to month end. */
  openingProvisionMinor: number;
  /** Movement this run books: positive = expense / provision up, negative = release. */
  amountMinor: number;
  note: string | null;
};

export type GratuityAccrualPreview = {
  period: string;
  accrualDate: string;
  lines: GratuityAccrualLine[];
  /** What is booked: the employees' amounts less what the account held before. */
  totalAmountMinor: number;
  closingProvisionMinor: number;
  /** On the first run: what the account already holds from before, counted towards the employees' amounts. */
  heldBefore: { amountMinor: number; isOpening: boolean } | null;
  accountNames: { expense: string; provision: string };
  existing: { id: string; totalAmountMinor: number; journalEntryId: string | null; entryNumber: string | null } | null;
  /** A later month is already posted: this month cannot be posted or reversed until it is reversed. */
  laterPeriod: string | null;
  lockedReason: string | null;
};

export type GratuityAccrualRun = {
  id: string;
  period: string;
  accrualDate: string;
  status: "posted" | "reversed";
  totalAmountMinor: number;
  employeeCount: number;
  journalEntryId: string | null;
  entryNumber: string | null;
  createdAt: string;
  reversedAt: string | null;
  /** The closed period it is in: it can't be undone. */
  closed: string | null;
};

function monthEndOf(period: string) {
  const match = PERIOD.exec(period);
  if (!match) throw new Error("Choose a month in YYYY-MM format.");
  const lastDay = new Date(Date.UTC(Number(match[1]), Number(match[2]), 0)).getUTCDate();
  return `${period}-${String(lastDay).padStart(2, "0")}`;
}

/** The app's own account, or one made by hand and named for it; null while there is none. */
function findAccount(sqlite: Database.Database, id: string, type: "expense" | "liability") {
  const own = sqlite.prepare("SELECT id, name FROM accounts WHERE id = ?").get(id) as { id: string; name: string } | undefined;
  if (own) return own;
  const candidates = sqlite.prepare("SELECT id, name FROM accounts WHERE type = ? AND is_active = 1 ORDER BY is_system DESC, created_at ASC").all(type) as { id: string; name: string }[];
  return candidates.find((row) => GRATUITY_ACCOUNT.test(row.name)) ?? null;
}
const existingProvisionAccountId = (sqlite: Database.Database) => findAccount(sqlite, GRATUITY_PROVISION_ACCOUNT_ID, "liability")?.id ?? null;

// Never an arbitrary account: the dedicated one is made on first use, as Payroll Payable is.
function expenseAccountId(sqlite: Database.Database) {
  const found = findAccount(sqlite, GRATUITY_EXPENSE_ACCOUNT_ID, "expense");
  if (!found) insertAccountRow(sqlite, { id: GRATUITY_EXPENSE_ACCOUNT_ID, name: GRATUITY_EXPENSE_NAME, type: "expense", subtype: "operating_expense", isSystem: true, orIgnore: true });
  return found?.id ?? GRATUITY_EXPENSE_ACCOUNT_ID;
}
function provisionAccountIdOf(sqlite: Database.Database) {
  const found = existingProvisionAccountId(sqlite);
  if (!found) insertAccountRow(sqlite, { id: GRATUITY_PROVISION_ACCOUNT_ID, name: GRATUITY_PROVISION_NAME, type: "liability", subtype: "current_liability", isSystem: true, orIgnore: true });
  return found ?? GRATUITY_PROVISION_ACCOUNT_ID;
}

const GRATUITY_ITEM_ID = "item-eosb-gratuity";
const SALARIES_ACCOUNT_ID = "acct-salaries-expense-6100";

/**
 * The ready-made gratuity item comes pointing to salaries. It is pointed to the
 * account gratuity set aside goes to before it is first posted, renamed or
 * switched; from then on its account is somebody's choice. Runs inside the
 * caller's transaction. Returns the account the item has.
 */
export function pointGratuityItem(sqlite: Database.Database, itemId = GRATUITY_ITEM_ID) {
  if (itemId !== GRATUITY_ITEM_ID) return null;
  const item = sqlite.prepare("SELECT account_id AS accountId, updated_at = created_at AS isUntouched FROM payslip_items WHERE id = ?").get(itemId) as { accountId: string; isUntouched: number } | undefined;
  if (!item?.isUntouched || item.accountId !== SALARIES_ACCOUNT_ID) return item?.accountId ?? null;
  const accountId = expenseAccountId(sqlite);
  sqlite.prepare("UPDATE payslip_items SET account_id = ? WHERE id = ?").run(accountId, itemId);
  return accountId;
}

/** Where a gratuity line of a payslip is a cost: a draft from before the item was pointed to the gratuity account follows it. */
export function gratuityCostAccountId(sqlite: Database.Database, line: { itemId: string | null; accountId: string }) {
  if (line.itemId !== GRATUITY_ITEM_ID || line.accountId !== SALARIES_ACCOUNT_ID) return line.accountId;
  const accountId = pointGratuityItem(sqlite);
  return accountId && accountId === findAccount(sqlite, GRATUITY_EXPENSE_ACCOUNT_ID, "expense")?.id ? accountId : line.accountId;
}

/** Provision drawn down by posted payslips (debits to the provision account). */
function drawdownsByEmployee(
  sqlite: Database.Database,
  provisionAccountId: string | null,
  options: { throughDate?: string; employeeId?: string; excludePayslipId?: string } = {},
) {
  const result = new Map<string, number>();
  if (!provisionAccountId) return result;
  const rows = sqlite.prepare(`
    SELECT p.employee_id, COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS drawn
    FROM journal_lines jl
    INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.source_type = 'payslip'
    INNER JOIN payslips p ON p.id = je.source_id AND p.document_status = 'posted'
    WHERE jl.account_id = @account
      AND (@through IS NULL OR je.date <= @through)
      AND (@employee IS NULL OR p.employee_id = @employee)
      AND (@exclude IS NULL OR p.id <> @exclude)
    GROUP BY p.employee_id
  `).all({
    account: provisionAccountId,
    through: options.throughDate ?? null,
    employee: options.employeeId ?? null,
    exclude: options.excludePayslipId ?? null,
  }) as { employee_id: string; drawn: number }[];
  for (const row of rows) result.set(row.employee_id, row.drawn);
  return result;
}

function accruedByEmployee(sqlite: Database.Database, options: { beforePeriod?: string; employeeId?: string } = {}) {
  const rows = sqlite.prepare(`
    SELECT l.employee_id, COALESCE(SUM(l.amount_minor), 0) AS accrued
    FROM gratuity_accrual_lines l
    INNER JOIN gratuity_accruals a ON a.id = l.accrual_id AND a.status = 'posted'
    WHERE (@before IS NULL OR a.period < @before) AND (@employee IS NULL OR l.employee_id = @employee)
    GROUP BY l.employee_id
  `).all({ before: options.beforePeriod ?? null, employee: options.employeeId ?? null }) as { employee_id: string; accrued: number }[];
  return new Map(rows.map((row) => [row.employee_id, row.accrued]));
}

/**
 * Provision currently available to settle an employee's gratuity: every posted
 * accrual less earlier drawdowns. Used when a payslip pays gratuity.
 */
export function availableGratuityProvision(sqlite: Database.Database, employeeId: string, excludePayslipId?: string) {
  const provisionAccountId = existingProvisionAccountId(sqlite);
  if (!provisionAccountId) return { provisionAccountId: null, availableMinor: 0 };
  const accrued = accruedByEmployee(sqlite, { employeeId }).get(employeeId) ?? 0;
  const drawn = drawdownsByEmployee(sqlite, provisionAccountId, { employeeId, excludePayslipId }).get(employeeId) ?? 0;
  return { provisionAccountId, availableMinor: Math.max(0, accrued - drawn) };
}

/** Earnings lines that pay end-of-service gratuity (the built-in item or any item named "gratuity"). */
export function isGratuityPayslipItem(sqlite: Database.Database, itemId: string | null | undefined) {
  if (!itemId) return false;
  const row = sqlite.prepare("SELECT name, kind FROM payslip_items WHERE id = ?").get(itemId) as { name: string; kind: string | null } | undefined;
  return Boolean(row && paysGratuity(row));
}
const paysGratuity = (item: { name: string; kind: string | null }) => item.kind === "gratuity" || /gratuity|end[\s-]of[\s-]service|eosb/i.test(item.name);

export type GratuityPaid = { amount: number; settled: boolean };

/**
 * Gratuity paid on posted payslips up to a date, since the employee joined (a
 * re-hired one starts again), and whether their leaving is settled, for
 * whatever was agreed: by a final payslip, or by gratuity paid on or after the
 * last working day, not on account before it. `leaving`: another last working
 * day than the one on the employee.
 */
export function gratuityPaidByEmployee(sqlite: Database.Database, throughDate: string, leaving: string | null = null) {
  const items = (sqlite.prepare("SELECT id, name, kind FROM payslip_items").all() as { id: string; name: string; kind: string | null }[]).filter(paysGratuity).map((item) => item.id);
  const rows = sqlite.prepare(`
    WITH paying AS (
      SELECT payslip_id AS id, SUM(amount_minor) AS amount FROM payslip_lines WHERE type = 'earnings' AND item_id IN (SELECT value FROM json_each(@items)) GROUP BY payslip_id
    )
    SELECT p.employee_id AS id, COALESCE(SUM(paying.amount), 0) AS amount, MAX(COALESCE(p.last_day, p.date) >= COALESCE(@leaving, e.leaving_date)) AS settled FROM payslips p
    INNER JOIN employees e ON e.id = p.employee_id AND COALESCE(p.last_day, MAX(p.date, p.period || '-31')) >= COALESCE(e.joining_date, '') LEFT JOIN paying ON paying.id = p.id
    WHERE p.document_status = 'posted' AND p.date <= @through AND (p.last_day IS NOT NULL OR paying.id IS NOT NULL) GROUP BY p.employee_id
  `).all({ through: throughDate, leaving, items: JSON.stringify(items) }) as { id: string; amount: number; settled: number }[];
  return new Map(rows.map((row): [string, GratuityPaid] => [row.id, { amount: row.amount, settled: Boolean(row.settled) }]));
}

/**
 * What somebody entitled to gratuity is owed on a day: worked out to that day,
 * or to the last one of someone who left, less what was paid before. A
 * payslip that settles their leaving ends it, for whatever was agreed.
 */
export function gratuityOwed(employee: { joiningDate: string; leavingDate: string | null; basicSalaryMinor: number; unpaidDays?: number }, date: string, paid?: GratuityPaid) {
  const left = employee.leavingDate !== null && employee.leavingDate <= date;
  const eosb = calculateUaeEosb({ joiningDate: employee.joiningDate, terminationDate: left ? employee.leavingDate! : date, basicSalaryMinor: employee.basicSalaryMinor, unpaidLeaveDays: employee.unpaidDays });
  return { left, eosb, owedMinor: paid?.settled ? 0 : Math.max(0, eosb.gratuityMinor - (paid?.amount ?? 0)) };
}

function computeLines(sqlite: Database.Database, period: string, accrualDate: string): GratuityAccrualLine[] {
  const employees = sqlite.prepare("SELECT id, name, code, is_active, gratuity_eligible, joining_date, leaving_date FROM employees ORDER BY name, id")
    .all() as { id: string; name: string; code: string | null; is_active: number; gratuity_eligible: number; joining_date: string | null; leaving_date: string | null }[];
  const salaries = readSalaries(sqlite);
  const unpaidDays = unpaidDaysUntil(sqlite, accrualDate);
  const provisionAccountId = existingProvisionAccountId(sqlite);
  const accrued = accruedByEmployee(sqlite, { beforePeriod: period });
  const drawn = drawdownsByEmployee(sqlite, provisionAccountId, { throughDate: accrualDate });
  const paid = gratuityPaidByEmployee(sqlite, accrualDate);

  const lines: GratuityAccrualLine[] = [];
  for (const employee of employees) {
    const opening = (accrued.get(employee.id) ?? 0) - (drawn.get(employee.id) ?? 0);
    // The last basic salary they were on (Article 51(5)).
    const lastPeriod = employee.leaving_date && employee.leaving_date < accrualDate ? employee.leaving_date.slice(0, 7) : period;
    const basic = basicOf(salaryFor(salaries.get(employee.id) ?? [], lastPeriod)?.items ?? []);
    let liability = 0;
    let note: string | null = null;
    // Who left is owed it until they are settled, switched off or not: the leaving date decides.
    if (!employee.is_active && !employee.leaving_date) {
      note = "No longer active";
    } else if (!employee.gratuity_eligible) {
      note = "Not entitled to gratuity";
    } else if (!employee.joining_date) {
      note = "No joining date";
    } else if (employee.joining_date > accrualDate) {
      note = "Joins after month end";
    } else if (basic <= 0) {
      note = "No basic salary";
    } else {
      const { left, eosb, owedMinor } = gratuityOwed({ joiningDate: employee.joining_date, leavingDate: employee.leaving_date, basicSalaryMinor: basic, unpaidDays: unpaidDays.get(employee.id) }, accrualDate, paid.get(employee.id));
      liability = owedMinor;
      if (left) note = `Left on ${formatDate(employee.leaving_date)}`;
      else if (!eosb.eligibleForGratuity) note = "Under one year of service";
      else if (eosb.isCapped) note = "Limit of two years' basic salary";
    }
    const amount = liability - opening;
    // Employees with nothing booked and nothing to book are left out.
    if (liability === 0 && opening === 0) continue;
    lines.push({
      employeeId: employee.id,
      employeeName: employee.name,
      employeeCode: employee.code,
      isActive: Boolean(employee.is_active),
      joiningDate: employee.joining_date,
      basicSalaryMinor: basic,
      liabilityMinor: liability,
      openingProvisionMinor: opening,
      amountMinor: amount,
      note,
    });
  }
  return lines;
}

function postedRun(sqlite: Database.Database, period: string) {
  return sqlite.prepare(`
    SELECT a.id, a.total_amount_minor, a.journal_entry_id, je.entry_number
    FROM gratuity_accruals a LEFT JOIN journal_entries je ON je.id = a.journal_entry_id
    WHERE a.period = ? AND a.status = 'posted'
  `).get(period) as { id: string; total_amount_minor: number; journal_entry_id: string | null; entry_number: string | null } | undefined;
}

/** What the provision account holds before anything was set aside here: not a run's, and no payslip's. Nothing once an earlier month is set aside. */
function heldBeforeFirstRun(sqlite: Database.Database, period: string): GratuityAccrualPreview["heldBefore"] {
  const accountId = existingProvisionAccountId(sqlite);
  if (!accountId || sqlite.prepare("SELECT 1 FROM gratuity_accruals WHERE status = 'posted' AND period <> ? LIMIT 1").get(period)) return null;
  const { amountMinor, openingMinor } = sqlite.prepare(`
    SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) AS amountMinor, COALESCE(SUM(CASE WHEN je.source_type = 'opening_balance' THEN jl.credit_minor - jl.debit_minor END), 0) AS openingMinor
    FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted' AND je.source_type NOT IN ('${SOURCE_TYPE}', '${REVERSAL_SOURCE_TYPE}')
    WHERE jl.account_id = ? AND NOT EXISTS (SELECT 1 FROM payslips p WHERE je.source_type = 'payslip' AND p.id = je.source_id AND p.document_status = 'posted')
  `).get(accountId) as { amountMinor: number; openingMinor: number };
  return amountMinor > 0 ? { amountMinor, isOpening: openingMinor === amountMinor } : null;
}

function laterPostedPeriod(sqlite: Database.Database, period: string) {
  const row = sqlite.prepare("SELECT MIN(period) AS period FROM gratuity_accruals WHERE status = 'posted' AND period > ?").get(period) as { period: string | null };
  return row.period;
}

function lockedReason(sqlite: Database.Database, date: string) {
  try {
    assertDateNotLocked(sqlite, date, LOCK_LABEL);
    return null;
  } catch (error) {
    return error instanceof Error ? error.message : "The period is locked.";
  }
}

export function previewGratuityAccrual(businessId: string, userId: string, period: string): GratuityAccrualPreview {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const accrualDate = monthEndOf(period);
  const lines = computeLines(sqlite, period, accrualDate);
  const heldBefore = lines.length ? heldBeforeFirstRun(sqlite, period) : null;
  const existing = postedRun(sqlite, period);
  return {
    period,
    accrualDate,
    lines,
    totalAmountMinor: addMinor([...lines.map((line) => line.amountMinor), -(heldBefore?.amountMinor ?? 0)]),
    closingProvisionMinor: addMinor(lines.map((line) => line.liabilityMinor)),
    heldBefore,
    accountNames: { expense: findAccount(sqlite, GRATUITY_EXPENSE_ACCOUNT_ID, "expense")?.name ?? GRATUITY_EXPENSE_NAME, provision: findAccount(sqlite, GRATUITY_PROVISION_ACCOUNT_ID, "liability")?.name ?? GRATUITY_PROVISION_NAME },
    existing: existing
      ? { id: existing.id, totalAmountMinor: existing.total_amount_minor, journalEntryId: existing.journal_entry_id, entryNumber: existing.entry_number }
      : null,
    laterPeriod: laterPostedPeriod(sqlite, period),
    lockedReason: lockedReason(sqlite, accrualDate),
  };
}

/**
 * One entry line for all that is set aside and one for all that is released:
 * the ledger is read by more people than may see salaries. Whose it is stays
 * in `gratuity_accrual_lines`.
 */
function buildJournalLines(lines: GratuityAccrualLine[], heldMinor: number, accountsOf: () => { expenseAccountId: string; provisionAccountId: string }, period: string): JournalLineInput[] {
  const added = addMinor(lines.map((line) => Math.max(0, line.amountMinor)));
  // What the account held before is set aside already; more of it than is owed is released.
  const setAside = Math.max(0, added - heldMinor);
  const released = addMinor([...lines.map((line) => Math.max(0, -line.amountMinor)), Math.max(0, heldMinor - added)]);
  if (!setAside && !released) return [];
  const accounts = accountsOf();
  const reference = periodLabel(period);
  const journal: JournalLineInput[] = [];
  if (setAside) {
    journal.push({ accountId: accounts.expenseAccountId, description: ledgerText.gratuitySetAside(period), debitMinor: setAside, reference });
    journal.push({ accountId: accounts.provisionAccountId, description: ledgerText.gratuitySetAside(period), creditMinor: setAside, reference });
  }
  if (released) {
    journal.push({ accountId: accounts.provisionAccountId, description: ledgerText.gratuityReleased(period), debitMinor: released, reference });
    journal.push({ accountId: accounts.expenseAccountId, description: ledgerText.gratuityReleased(period), creditMinor: released, reference });
  }
  return journal;
}

function reverseRun(sqlite: Database.Database, run: { id: string; journal_entry_id: string | null }, period: string, accrualDate: string, userId: string) {
  let reversalId: string | null = null;
  if (run.journal_entry_id) {
    reversalId = reverseTransaction(sqlite, {
      originalSourceType: SOURCE_TYPE,
      originalSourceId: run.id,
      reversalSourceType: REVERSAL_SOURCE_TYPE,
      reversalSourceId: run.id,
      date: accrualDate,
      description: ledgerText.undone(ledgerText.gratuitySetAside(period)),
    }).id;
  }
  const now = new Date().toISOString();
  sqlite.prepare(`
    UPDATE gratuity_accruals
    SET status = 'reversed', reversal_journal_entry_id = ?, reversed_by = ?, reversed_at = ?, updated_at = ?
    WHERE id = ?
  `).run(reversalId, userId, now, now, run.id);
}

/**
 * Posts (or re-posts) the accrual for a month. Re-running a posted month
 * recalculates it and replaces its journal in place.
 */
export function postGratuityAccrual(businessId: string, userId: string, period: string) {
  assertMutationPermission(businessId, userId, "payroll", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  const accrualDate = monthEndOf(period);
  let result!: { id: string; totalAmountMinor: number; employeeCount: number; journalEntryId: string | null; replaced: boolean };

  sqlite.transaction(() => {
    assertDateNotLocked(sqlite, accrualDate, LOCK_LABEL);
    const later = laterPostedPeriod(sqlite, period);
    if (later) throw new Error(`Gratuity for ${periodLabel(later)} is set aside already. Undo later months before changing ${periodLabel(period)}.`);

    const lines = computeLines(sqlite, period, accrualDate);
    const heldMinor = lines.length ? heldBeforeFirstRun(sqlite, period)?.amountMinor ?? 0 : 0;
    const totalAmountMinor = addMinor([...lines.map((line) => line.amountMinor), -heldMinor]);
    const existing = postedRun(sqlite, period);
    const now = new Date().toISOString();
    const entry = buildJournalLines(lines, heldMinor, () => ({ expenseAccountId: expenseAccountId(sqlite), provisionAccountId: provisionAccountIdOf(sqlite) }), period);

    let runId = existing?.id ?? randomUUID();
    let journalEntryId: string | null = null;
    if (entry.length > 0) {
      if (!existing) {
        sqlite.prepare(`
          INSERT INTO gratuity_accruals (id, period, accrual_date, status, total_amount_minor, created_by, created_at, updated_at)
          VALUES (?, ?, ?, 'posted', 0, ?, ?, ?)
        `).run(runId, period, accrualDate, userId, now, now);
      }
      journalEntryId = postTransaction(sqlite, {
        sourceType: SOURCE_TYPE,
        sourceId: runId,
        date: accrualDate,
        description: ledgerText.gratuitySetAside(period),
        lines: entry,
        replace: true,
      }).id;
    } else {
      // Nothing to book: an earlier run's journal for this month is reversed
      // rather than rewritten to zero, and the month is recorded as run.
      if (existing) {
        reverseRun(sqlite, existing, period, accrualDate, userId);
        runId = randomUUID();
      }
      sqlite.prepare(`
        INSERT INTO gratuity_accruals (id, period, accrual_date, status, total_amount_minor, created_by, created_at, updated_at)
        VALUES (?, ?, ?, 'posted', 0, ?, ?, ?)
      `).run(runId, period, accrualDate, userId, now, now);
    }

    sqlite.prepare(`
      UPDATE gratuity_accruals SET total_amount_minor = ?, journal_entry_id = ?, updated_at = ? WHERE id = ?
    `).run(totalAmountMinor, journalEntryId, now, runId);
    sqlite.prepare("DELETE FROM gratuity_accrual_lines WHERE accrual_id = ?").run(runId);
    const insertLine = sqlite.prepare(`
      INSERT INTO gratuity_accrual_lines (id, accrual_id, employee_id, liability_minor, opening_provision_minor, amount_minor)
      VALUES (?, ?, ?, ?, ?, ?)
    `);
    for (const line of lines) {
      insertLine.run(randomUUID(), runId, line.employeeId, line.liabilityMinor, line.openingProvisionMinor, line.amountMinor);
    }

    recordActivity(businessId, {
      userId,
      action: existing ? "updated" : "posted",
      entityType: "gratuity_accrual",
      entityId: runId,
      entityNumber: periodLabel(period),
      summary: `${existing ? "Updated the gratuity set aside" : "Set aside gratuity"} for ${periodLabel(period)}`,
      details: { period, accrualDate, employees: lines.length },
      sqlite,
    });
    result = { id: runId, totalAmountMinor, employeeCount: lines.length, journalEntryId, replaced: Boolean(existing) };
  }).immediate();

  return result;
}

/** Reverses a month's posted accrual (dated the month end), allowing it to be re-run. */
export function reverseGratuityAccrual(businessId: string, userId: string, period: string) {
  assertMutationPermission(businessId, userId, "payroll", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const accrualDate = monthEndOf(period);
  sqlite.transaction(() => {
    const run = postedRun(sqlite, period);
    if (!run) throw new Error(`No gratuity is set aside for ${periodLabel(period)}.`);
    assertDateNotLocked(sqlite, accrualDate, LOCK_LABEL);
    const later = laterPostedPeriod(sqlite, period);
    if (later) throw new Error(`Gratuity for ${periodLabel(later)} is set aside. Undo later months first.`);
    // What a final payslip already drew can't be taken back from under it.
    const held = provisionByEmployee(sqlite);
    const short = (sqlite.prepare("SELECT l.employee_id AS id, l.amount_minor AS amount, e.name FROM gratuity_accrual_lines l INNER JOIN employees e ON e.id = l.employee_id WHERE l.accrual_id = ?").all(run.id) as { id: string; amount: number; name: string }[])
      .find((line) => line.amount > 0 && (held.get(line.id) ?? 0) < line.amount);
    if (short) throw new Error(`A payslip of ${short.name} already paid gratuity out of this month. Cancel that payslip first, or use Update.`);
    reverseRun(sqlite, run, period, accrualDate, userId);
    recordActivity(businessId, {
      userId,
      action: "voided",
      entityType: "gratuity_accrual",
      entityId: run.id,
      entityNumber: periodLabel(period),
      summary: `Undid the gratuity set aside for ${periodLabel(period)}`,
      details: { period },
      sqlite,
    });
  }).immediate();
}

export function listGratuityAccruals(businessId: string, userId: string): GratuityAccrualRun[] {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT a.id, a.period, a.accrual_date, a.status, a.total_amount_minor, a.journal_entry_id, je.entry_number,
      a.created_at, a.reversed_at,
      (SELECT COUNT(*) FROM gratuity_accrual_lines l WHERE l.accrual_id = a.id) AS employee_count
    FROM gratuity_accruals a LEFT JOIN journal_entries je ON je.id = a.journal_entry_id
    ORDER BY a.period DESC, a.created_at DESC
  `).all() as {
    id: string; period: string; accrual_date: string; status: "posted" | "reversed"; total_amount_minor: number;
    journal_entry_id: string | null; entry_number: string | null; created_at: string; reversed_at: string | null; employee_count: number;
  }[];
  const closedText = closedTexts(sqlite);
  return rows.map((row) => ({
    id: row.id,
    period: row.period,
    accrualDate: row.accrual_date,
    status: row.status,
    totalAmountMinor: row.total_amount_minor,
    employeeCount: row.employee_count,
    journalEntryId: row.journal_entry_id,
    entryNumber: row.entry_number,
    createdAt: row.created_at,
    reversedAt: row.reversed_at,
    closed: closedText(row.accrual_date),
  }));
}

/** What the accounts hold for each employee: monthly entries less what payslips drew. */
export function provisionByEmployee(sqlite: Database.Database, provisionAccountId = existingProvisionAccountId(sqlite)) {
  const balances = accruedByEmployee(sqlite);
  for (const [id, drawn] of drawdownsByEmployee(sqlite, provisionAccountId)) balances.set(id, (balances.get(id) ?? 0) - drawn);
  return balances;
}

/** The same with its total, which ties to the provision GL account. */
export function getGratuityProvisionBalances(businessId: string, userId: string) {
  assertMutationPermission(businessId, userId, "payroll", "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const provisionAccountId = existingProvisionAccountId(sqlite);
  const balances = [...provisionByEmployee(sqlite, provisionAccountId)].map(([employeeId, balanceMinor]) => ({ employeeId, balanceMinor }));
  const gl = provisionAccountId
    ? (sqlite.prepare(`
        SELECT COALESCE(SUM(jl.credit_minor - jl.debit_minor), 0) AS balance
        FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
        WHERE jl.account_id = ?
      `).get(provisionAccountId) as { balance: number }).balance
    : 0;
  return { provisionAccountId, balances, subledgerMinor: addMinor(balances.map((row) => row.balanceMinor)), glMinor: gl };
}

/** Whether this business sets gratuity aside month by month. */
export const hasGratuitySetAside = (sqlite: Database.Database) => Boolean(sqlite.prepare("SELECT 1 FROM gratuity_accruals WHERE status = 'posted' LIMIT 1").get());
