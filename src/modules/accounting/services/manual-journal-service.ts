import { afterOldEntryVoided, payrollAccountHint } from "@/modules/payroll/services/payroll-control-accounts";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { GRATUITY_PROVISION_ACCOUNT_ID } from "@/modules/payroll/services/gratuity-accrual-service";
import { validateProjectReferences } from "@/modules/projects/project-validation";
import { getVatWorkingPaper } from "@/modules/tax/vat-report-service";
import { addMinor } from "../calculations/money";
import {
  isBlankJournalLine,
  manualJournalInputSchema,
  type ManualJournalInput,
  type ManualJournalIntent,
  type ManualJournalStatus,
} from "../manual-journal-input";
import { listAccounts } from "./account-service";
import { assertDateNotLocked } from "./financial-lock-service";
import { allocateNumber } from "./numbering-service";
import { postTransaction, reverseTransaction } from "./posting-service";

/**
 * Journal entries made by hand. They post to the ledger as source type
 * "manual_journal" under their own number, in the base currency. Editing a
 * posted one replaces its ledger lines (the activity log keeps the old ones);
 * voiding posts a reversal.
 *
 * Accounts whose balance must equal a list kept elsewhere (open invoices, bank
 * register, stock value, gratuity per employee) are refused, as an entry here
 * would leave that list behind. The VAT accounts can be used to clear them at
 * the end of a VAT period: against each other and other assets and liabilities
 * only, so VAT on a sale or purchase always goes through a document that
 * reaches the VAT return. An entry itself never reaches the return, and only
 * the financial lock date applies to it, not the VAT lock.
 */

type Sqlite = Database.Database;
type JournalRow = {
  id: string;
  journal_number: string;
  date: string;
  reference: string | null;
  narration: string | null;
  document_status: ManualJournalStatus;
  updated_at: string;
};
type LineRow = {
  id: string;
  account_id: string;
  account_name: string;
  description: string | null;
  debit_minor: number;
  credit_minor: number;
  project_id: string | null;
  project_code: string | null;
  project_name: string | null;
};
type PreparedLine = { accountId: string; description: string | null; debitMinor: number; creditMinor: number; projectId: string | null };

const CONTROL_ACCOUNT_HINTS = {
  receivable: "Use a sales invoice, credit note or receipt.",
  payable: "Use a purchase invoice, debit note or payment.",
  bank: "Use a bank transaction or a transfer.",
  inventory: "Use a stock adjustment.",
  gratuity: "Use the gratuity page in Payroll.",
  payroll: "Payroll keeps it: use Salary payments or Advances under HR & payroll.",
};

type JournalAccount = { id: string; name: string; type: string; is_active: number; control: keyof typeof CONTROL_ACCOUNT_HINTS | "vat" | null };

function journalAccounts(sqlite: Sqlite) {
  const rows = sqlite.prepare(`
    SELECT a.id, a.name, a.type, a.is_active,
      CASE
        WHEN a.subtype = 'accounts_receivable' OR a.id = s.accounts_receivable_account_id THEN 'receivable'
        WHEN a.subtype = 'accounts_payable' OR a.id = s.accounts_payable_account_id THEN 'payable'
        WHEN a.subtype IN ('bank', 'cash') OR EXISTS (SELECT 1 FROM bank_accounts b WHERE b.ledger_account_id = a.id) THEN 'bank'
        WHEN a.id = s.default_inventory_asset_account_id OR EXISTS (SELECT 1 FROM inventory_items i WHERE i.inventory_asset_account_id = a.id) THEN 'inventory'
        WHEN a.id = s.vat_output_account_id OR a.id = s.input_vat_account_id
          OR EXISTS (SELECT 1 FROM tax_codes t WHERE a.id = t.sales_tax_account_id OR a.id = t.purchase_tax_account_id) THEN 'vat'
        WHEN a.id = ? THEN 'gratuity'
      END AS control
    FROM accounts a LEFT JOIN business_accounting_settings s ON s.id = 'default'
  `).all(GRATUITY_PROVISION_ACCOUNT_ID) as JournalAccount[];
  return new Map(rows.map((row) => [row.id, row.control === null && payrollAccountHint(sqlite, row.id) ? { ...row, control: "payroll" as const } : row]));
}

/** Refuses accounts an entry (all its lines) cannot post to: missing, inactive, kept by another part of the app, or VAT with anything but assets and liabilities. */
function assertJournalAccounts(sqlite: Sqlite, accountIds: string[]) {
  const accounts = journalAccounts(sqlite);
  const used = [...new Set(accountIds)].map((accountId) => {
    const account = accounts.get(accountId);
    if (!account) throw new Error("An account on a line could not be found.");
    if (!account.is_active) throw new Error(`${account.name} is inactive.`);
    if (account.control && account.control !== "vat") throw new Error(`${account.name} can't be used in a journal entry. ${CONTROL_ACCOUNT_HINTS[account.control]}`);
    return account;
  });
  const vat = used.find((account) => account.control === "vat");
  const other = used.find((account) => account.type !== "asset" && account.type !== "liability");
  if (vat && other) {
    throw new Error(`${vat.name} can only be cleared to an asset or liability account in a journal entry, not to ${other.name}. For VAT on a sale or purchase, use an invoice or a bank transaction.`);
  }
}

/** The accounts a journal entry can use, in chart order. */
export function listJournalAccountOptions(businessId: string, userId: string) {
  const accounts = journalAccounts(getBusinessDb(businessId, userId).sqlite);
  return listAccounts(businessId, userId)
    .filter((account) => account.isActive && [undefined, null, "vat"].includes(accounts.get(account.id)?.control))
    .map((account) => ({ id: account.id, name: account.name }));
}

/** The entry that clears a VAT period, if there is one that is not void. */
export function getVatClearingJournal(businessId: string, userId: string, periodId: string) {
  return clearingJournalOf(getBusinessDb(businessId, userId).sqlite, periodId);
}

const clearingJournalOf = (sqlite: Sqlite, periodId: string) =>
  sqlite.prepare("SELECT id, journal_number AS number FROM manual_journals WHERE vat_period_id = ? AND document_status <> 'void'").get(periodId) as { id: string; number: string } | undefined;

/**
 * A new entry that clears a VAT period: what its documents left on the output
 * and input VAT accounts, with the difference on a line still to be given its
 * account. Adjustments made on the return are not in the ledger, so they are
 * not in the entry either: its narration says so. Null when the period is
 * unknown, already cleared, or left nothing.
 */
export function vatClearingEntry(businessId: string, userId: string, periodId: string): ManualJournalInput | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  if (!sqlite.prepare("SELECT 1 FROM vat_periods WHERE id = ?").get(periodId) || clearingJournalOf(sqlite, periodId)) return null;
  const { period, reconciliation, outputAdjustmentMinor, inputAdjustmentMinor } = getVatWorkingPaper(businessId, userId, periodId);
  const settings = sqlite.prepare("SELECT vat_output_account_id AS output, input_vat_account_id AS input FROM business_accounting_settings WHERE id = 'default'").get() as { output: string; input: string };
  const { minor_unit: minorUnit, code } = getBaseCurrency(sqlite);
  const adjustments = outputAdjustmentMinor - inputAdjustmentMinor;
  // Positive: a debit; negative: a credit (a period of credit notes can leave either account the other way round).
  const line = (accountId: string, minor: number) => ({
    accountId, description: "", projectId: "",
    debit: minor > 0 ? minorToCurrencyInput(minor, minorUnit) : "",
    credit: minor < 0 ? minorToCurrencyInput(-minor, minorUnit) : "",
  });
  const { outputGlMinor: output, inputGlMinor: input } = reconciliation;
  const lines = [line(settings.output, output), line(settings.input, -input), line("", input - output)].filter((entry) => entry.debit || entry.credit);
  return lines.length === 0 ? null : {
    date: period.end_date,
    reference: period.period_reference,
    narration: `VAT for ${period.period_reference}${adjustments ? `, without the return's adjustments of ${formatMoney(adjustments, code)}` : ""}`,
    vatPeriodId: periodId,
    lines,
  };
}

function readJournal(sqlite: Sqlite, journalId: string) {
  return sqlite.prepare(`
    SELECT id, journal_number, date, reference, narration, document_status, updated_at FROM manual_journals WHERE id = ?
  `).get(journalId) as JournalRow | undefined;
}

function readLines(sqlite: Sqlite, journalId: string) {
  return sqlite.prepare(`
    SELECT l.id, l.account_id, a.name AS account_name, l.description, l.debit_minor, l.credit_minor,
      l.project_id, p.code AS project_code, p.name AS project_name
    FROM manual_journal_lines l
    INNER JOIN accounts a ON a.id = l.account_id
    LEFT JOIN projects p ON p.id = l.project_id
    WHERE l.manual_journal_id = ? ORDER BY l.position
  `).all(journalId) as LineRow[];
}

/** What the activity log keeps of an entry, so an edit's old lines stay readable. */
function snapshot(journal: Pick<JournalRow, "date" | "reference" | "narration">, lines: LineRow[]) {
  return {
    date: journal.date,
    reference: journal.reference,
    narration: journal.narration,
    lines: lines.map((line) => ({
      account: line.account_name,
      description: line.description,
      debitMinor: line.debit_minor,
      creditMinor: line.credit_minor,
      project: line.project_code,
    })),
  };
}

/** Posts the stored entry, replacing its ledger lines when it was posted before. */
function postStoredJournal(sqlite: Sqlite, journalId: string) {
  const journal = readJournal(sqlite, journalId)!;
  const lines = readLines(sqlite, journalId);
  if (lines.length < 2) throw new Error("A journal entry needs at least two lines.");
  assertJournalAccounts(sqlite, lines.map((line) => line.account_id));
  const difference = addMinor(lines.map((line) => line.debit_minor)) - addMinor(lines.map((line) => line.credit_minor));
  if (difference !== 0) {
    throw new Error(`Debits and credits must be equal. The difference is ${formatMoney(Math.abs(difference), getBaseCurrency(sqlite).code)}.`);
  }
  const description = journal.narration || `Journal entry ${journal.journal_number}`;
  postTransaction(sqlite, {
    sourceType: "manual_journal",
    sourceId: journal.id,
    entryNumber: journal.journal_number,
    date: journal.date,
    description,
    replace: true,
    lines: lines.map((line) => ({
      accountId: line.account_id,
      description: line.description || description,
      debitMinor: line.debit_minor,
      creditMinor: line.credit_minor,
      projectId: line.project_id,
      reference: journal.reference || journal.journal_number,
    })),
  });
}

function prepareLines(sqlite: Sqlite, input: ReturnType<typeof manualJournalInputSchema.parse>): PreparedLine[] {
  const { minor_unit: minorUnit } = getBaseCurrency(sqlite);
  const amount = (value: string, label: string) => (value ? parseCurrencyAmountToMinor(value, minorUnit, label) : 0);
  const lines = input.lines.filter((line) => !isBlankJournalLine(line)).map((line) => ({
    accountId: line.accountId,
    description: line.description || null,
    debitMinor: amount(line.debit, "Debit"),
    creditMinor: amount(line.credit, "Credit"),
    projectId: line.projectId || null,
  }));
  if (lines.length === 0) throw new Error("Fill in at least one line.");
  assertJournalAccounts(sqlite, lines.map((line) => line.accountId));
  validateProjectReferences(sqlite, { lineProjectIds: lines.map((line) => line.projectId) });
  return lines;
}

/** Creates or edits a journal entry. A posted one stays posted, so editing it needs the post right too. */
export function saveManualJournal(
  businessId: string,
  userId: string,
  input: ManualJournalInput,
  intent: ManualJournalIntent,
  journalId?: string,
) {
  assertSavePermission(businessId, userId, "accounting", journalId, intent);
  const data = manualJournalInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const id = journalId ?? randomUUID();
  const now = new Date().toISOString();

  sqlite.transaction(() => {
    const current = journalId ? readJournal(sqlite, journalId) : undefined;
    if (journalId && !current) throw new Error("Journal entry not found.");
    if (current?.document_status === "void") throw new Error("A void journal entry cannot be edited.");
    if (current && data.updatedAt && data.updatedAt !== current.updated_at) {
      throw new Error("This journal entry was changed since you opened it. Reload the page and try again.");
    }
    const wasPosted = current?.document_status === "posted";
    const shouldPost = wasPosted || intent === "post";
    if (shouldPost) assertMutationPermission(businessId, userId, "accounting", "post");
    if (current) assertDateNotLocked(sqlite, current.date, "Journal entries");
    assertDateNotLocked(sqlite, data.date, "Journal entries");

    const before = current ? snapshot(current, readLines(sqlite, id)) : null;
    const lines = prepareLines(sqlite, data);
    const number = current?.journal_number ?? allocateNumber(sqlite, "manualJournal");
    if (current) {
      sqlite.prepare("UPDATE manual_journals SET date = ?, reference = ?, narration = ?, updated_at = ? WHERE id = ?")
        .run(data.date, data.reference || null, data.narration || null, now, id);
      sqlite.prepare("DELETE FROM manual_journal_lines WHERE manual_journal_id = ?").run(id);
    } else {
      assertDocumentCapacity(businessId, sqlite, "manual_journals");
      const vatPeriodId = data.vatPeriodId || null;
      const clearing = vatPeriodId ? clearingJournalOf(sqlite, vatPeriodId) : undefined;
      if (clearing) throw new Error(`This VAT period is already cleared by ${clearing.number}. Edit or void that entry instead.`);
      if (vatPeriodId && !sqlite.prepare("SELECT 1 FROM vat_periods WHERE id = ?").get(vatPeriodId)) throw new Error("VAT period not found.");
      sqlite.prepare(`
        INSERT INTO manual_journals (id, journal_number, date, reference, narration, document_status, created_by, created_at, updated_at, vat_period_id)
        VALUES (?, ?, ?, ?, ?, 'draft', ?, ?, ?, ?)
      `).run(id, number, data.date, data.reference || null, data.narration || null, userId, now, now, vatPeriodId);
    }
    const insertLine = sqlite.prepare(`
      INSERT INTO manual_journal_lines (id, manual_journal_id, account_id, description, debit_minor, credit_minor, project_id, position)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?)
    `);
    lines.forEach((line, position) => {
      insertLine.run(randomUUID(), id, line.accountId, line.description, line.debitMinor, line.creditMinor, line.projectId, position);
    });
    if (shouldPost) markPosted(sqlite, id, now);

    const saved = snapshot(readJournal(sqlite, id)!, readLines(sqlite, id));
    const posting = shouldPost && !wasPosted;
    recordActivity(businessId, {
      userId,
      action: posting ? "posted" : current ? "updated" : "created",
      entityType: "manual_journal",
      entityId: id,
      entityNumber: number,
      summary: `${posting ? "Posted" : current ? "Updated" : "Created draft"} journal entry ${number}`,
      details: before ? { before, after: saved } : saved,
      sqlite,
    });
  }).immediate();
  return id;
}

function markPosted(sqlite: Sqlite, journalId: string, now: string) {
  postStoredJournal(sqlite, journalId);
  sqlite.prepare("UPDATE manual_journals SET document_status = 'posted', posted_at = COALESCE(posted_at, ?), updated_at = ? WHERE id = ?")
    .run(now, now, journalId);
}

export function postManualJournal(businessId: string, userId: string, journalId: string) {
  assertMutationPermission(businessId, userId, "accounting", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const journal = readJournal(sqlite, journalId);
    if (!journal) throw new Error("Journal entry not found.");
    if (journal.document_status !== "draft") throw new Error("Only a draft journal entry can be posted.");
    markPosted(sqlite, journalId, new Date().toISOString());
    recordActivity(businessId, {
      userId, action: "posted", entityType: "manual_journal", entityId: journalId, entityNumber: journal.journal_number,
      summary: `Posted journal entry ${journal.journal_number}`, sqlite,
    });
  }).immediate();
}

export function voidManualJournal(businessId: string, userId: string, journalId: string) {
  assertMutationPermission(businessId, userId, "accounting", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const journal = readJournal(sqlite, journalId);
    if (!journal) throw new Error("Journal entry not found.");
    if (journal.document_status !== "posted") throw new Error("Only a posted journal entry can be voided.");
    assertDateNotLocked(sqlite, journal.date, "Journal entries");
    reverseTransaction(sqlite, {
      originalSourceType: "manual_journal", originalSourceId: journalId,
      reversalSourceType: "manual_journal_void", reversalSourceId: journalId,
      date: getBusinessTodayIso(), description: `Reverse journal entry ${journal.journal_number}`,
    });
    afterOldEntryVoided(sqlite, { sourceType: "manual_journal_void", sourceId: journalId });
    sqlite.prepare("UPDATE manual_journals SET document_status = 'void', voided_at = ?, updated_at = ? WHERE id = ?").run(now, now, journalId);
    recordActivity(businessId, {
      userId, action: "voided", entityType: "manual_journal", entityId: journalId, entityNumber: journal.journal_number,
      summary: `Voided journal entry ${journal.journal_number}`, sqlite,
    });
  }).immediate();
}

export function deleteManualJournal(businessId: string, userId: string, journalId: string) {
  assertMutationPermission(businessId, userId, "accounting", "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  sqlite.transaction(() => {
    const journal = readJournal(sqlite, journalId);
    if (!journal) throw new Error("Journal entry not found.");
    if (journal.document_status !== "draft") throw new Error("Only a draft journal entry can be deleted.");
    const deleted = snapshot(journal, readLines(sqlite, journalId));
    files = detachDocumentAttachmentsInTransaction(sqlite, "manual_journal", journalId);
    sqlite.prepare("DELETE FROM manual_journals WHERE id = ?").run(journalId);
    recordActivity(businessId, {
      userId, action: "deleted", entityType: "manual_journal", entityId: journalId, entityNumber: journal.journal_number,
      summary: `Deleted draft journal entry ${journal.journal_number}`, details: deleted, sqlite,
    });
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}

/** Find & recode: moves some lines of a posted entry to another account or project and posts it again. */
export function recodeManualJournalLines(
  sqlite: Sqlite,
  journalId: string,
  lineIds: string[],
  change: { accountId: string } | { projectId: string | null },
) {
  const journal = readJournal(sqlite, journalId);
  if (!journal || journal.document_status !== "posted") return 0;
  assertDateNotLocked(sqlite, journal.date, "Recode Transactions");
  const update = "accountId" in change
    ? { sql: "UPDATE manual_journal_lines SET account_id = ? WHERE id = ? AND manual_journal_id = ?", value: change.accountId }
    : { sql: "UPDATE manual_journal_lines SET project_id = ? WHERE id = ? AND manual_journal_id = ?", value: change.projectId };
  let changed = 0;
  for (const lineId of lineIds) changed += sqlite.prepare(update.sql).run(update.value, lineId, journalId).changes;
  if (changed) markPosted(sqlite, journalId, new Date().toISOString());
  return changed;
}

export function getManualJournal(businessId: string, userId: string, journalId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const journal = readJournal(sqlite, journalId);
  return journal ? { journal, lines: readLines(sqlite, journalId), minorUnit: getBaseCurrency(sqlite).minor_unit } : null;
}

export function manualJournalToInput({ journal, lines, minorUnit }: NonNullable<ReturnType<typeof getManualJournal>>): ManualJournalInput {
  const amount = (minor: number) => (minor ? minorToCurrencyInput(minor, minorUnit) : "");
  return {
    date: journal.date,
    reference: journal.reference ?? "",
    narration: journal.narration ?? "",
    lines: lines.map((line) => ({
      accountId: line.account_id,
      description: line.description ?? "",
      debit: amount(line.debit_minor),
      credit: amount(line.credit_minor),
      projectId: line.project_id ?? "",
    })),
  };
}
