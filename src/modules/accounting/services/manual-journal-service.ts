import { BULK_ACCOUNT_CHANGE } from "@/modules/accounting/journal-source";
import { chosenVoidDay, onDayText, takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { keepVersion } from "@/modules/history/history-service";
import { assertUnchanged } from "@/modules/shared/record-version";
import { afterOldEntryVoided } from "@/modules/payroll/services/payroll-control-accounts";
import { randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { assertDocumentCapacity } from "@/core/permissions/document-caps";
import { assertMutationPermission, assertSavePermission, assertDeleteDraftPermission } from "@/core/permissions/mutation-permissions";
import { getBusinessDb } from "@/core/db/business";
import { formatMoney } from "@/core/format";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { getBaseCurrency } from "@/modules/currency/currency";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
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
import { offeredAccounts } from "./account-service";
import { accountHint, accountRefusal, accountsForUse, type AccountForUse } from "./account-use-service";
import { assertDateNotLocked, closedPeriodText, isDateLocked } from "./financial-lock-service";
import { allocateNumber } from "./numbering-service";
import { postTransaction } from "./posting-service";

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

/**
 * Refuses accounts an entry (all its lines) cannot post to: missing, inactive,
 * kept by another part of the app, or VAT with anything but assets and
 * liabilities. `keptIds`: those a posted entry stands on already, which may be
 * inactive since.
 */
function assertJournalAccounts(sqlite: Sqlite, accountIds: string[], keptIds: readonly string[] = []) {
  const accounts = accountsForUse(sqlite);
  const used = [...new Set(accountIds)].map((accountId) => {
    const account = accounts.get(accountId);
    if (!account) throw new Error("An account on a line could not be found.");
    if (!account.isActive && !keptIds.includes(accountId)) throw new Error(`${account.name} is inactive.`);
    const refusal = accountRefusal("manual_journal", account);
    if (refusal) throw new Error(refusal);
    return account;
  });
  const vat = used.find((account) => account.control === "vat");
  const other = used.find((account) => account.type !== "asset" && account.type !== "liability");
  if (vat && other) {
    throw new Error(`${vat.name} can only be cleared to an asset or liability account in a journal entry, not to ${other.name}. For VAT on a sale or purchase, use an invoice or a bank transaction.`);
  }
}

export type JournalAccountOption = { id: string; name: string; /** Why it can't be chosen, and what to use instead. */ hint?: string; keywords?: string[] };

/**
 * The accounts a journal entry can use, in chart order, then those it can't
 * with what to use instead: somebody looking for the bank finds the way there.
 * `usedIds`: those on the entry that is opened, listed when inactive too.
 */
export function listJournalAccountOptions(businessId: string, userId: string, usedIds: readonly string[] = []): JournalAccountOption[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const forUse = accountsForUse(sqlite);
  const banks = Map.groupBy(sqlite.prepare("SELECT ledger_account_id AS id, name FROM bank_accounts WHERE is_active = 1 AND is_owner = 0 ORDER BY name").all() as { id: string; name: string }[], (bank) => bank.id);
  const listed = offeredAccounts(businessId, userId, usedIds).filter((account) => account.isActive || usedIds.includes(account.id)).map((account) => forUse.get(account.id)!);
  const fits = (account: AccountForUse) => !accountRefusal("manual_journal", account);
  return [
    ...listed.filter(fits).map(({ id, name }) => ({ id, name })),
    ...listed.filter((account) => !fits(account)).map((account) => ({
      // A bank is looked for by the name it has in Banking.
      id: account.id, name: banks.get(account.id)?.map((bank) => bank.name).join(" / ") ?? account.name,
      hint: accountHint(account),
      keywords: [account.name, ...(account.control === "receivable" ? ["Customers"] : account.control === "payable" ? ["Suppliers"] : [])],
    })),
  ];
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

/** Posts the stored entry, replacing its ledger lines when it was posted before. `keptIds`: `assertJournalAccounts`; null leaves its accounts as they are. */
function postStoredJournal(sqlite: Sqlite, journalId: string, keptIds: readonly string[] | null) {
  const journal = readJournal(sqlite, journalId)!;
  const lines = readLines(sqlite, journalId);
  if (lines.length < 2) throw new Error("A journal entry needs at least two lines.");
  if (keptIds) assertJournalAccounts(sqlite, lines.map((line) => line.account_id), keptIds);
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
  return lines;
}

/** What the books have of an entry: another date, account, amount or project is a change of them, a word is not. */
const bookedAs = (date: string, lines: readonly PreparedLine[]) =>
  JSON.stringify([date, lines.map((line) => [line.accountId, line.debitMinor, line.creditMinor, line.projectId])]);

const toPrepared = (line: LineRow): PreparedLine =>
  ({ accountId: line.account_id, description: line.description, debitMinor: line.debit_minor, creditMinor: line.credit_minor, projectId: line.project_id });

/** What of a posted entry can't be changed any more, or null. For the form. */
export const journalEditLock = (businessId: string, userId: string, journal: Pick<JournalRow, "date" | "document_status">) =>
  journalLockText(getBusinessDb(businessId, userId).sqlite, journal);

function journalLockText(sqlite: Sqlite, journal: Pick<JournalRow, "date" | "document_status">) {
  const closed = journal.document_status === "posted" ? closedPeriodText(sqlite, journal.date) : null;
  return closed && `${closed} Only the reference and wording can be changed. For the rest, post a new entry on an open date.`;
}

/**
 * Creates or edits a journal entry. A posted one stays posted, so editing it
 * needs the post right too. Its words can change in a closed period as well:
 * they are saved on the entry, and what the ledger has stays as it is.
 */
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
    if (current?.document_status === "void") throw new Error("A cancelled journal entry cannot be edited.");
    if (current) {
      assertUnchanged(sqlite, "manual_journals", id, data.version, "journal entry");
      keepVersion(sqlite, { type: "manual_journal", id, action: "edited", userId });
    }
    const wasPosted = current?.document_status === "posted";
    const shouldPost = wasPosted || intent === "post";
    if (shouldPost) assertMutationPermission(businessId, userId, "accounting", "post");
    const lines = prepareLines(sqlite, data);
    const linesBefore = current ? readLines(sqlite, id) : [];
    const before = current ? snapshot(current, linesBefore) : null;
    const onlyWords = wasPosted && bookedAs(current.date, linesBefore.map(toPrepared)) === bookedAs(data.date, lines);
    const closed = onlyWords && isDateLocked(sqlite, data.date);
    if (!onlyWords) {
      // A draft is in no period yet, so its date can still be moved to an open one.
      const locked = current && journalLockText(sqlite, current);
      if (locked) throw new Error(locked);
      assertDateNotLocked(sqlite, data.date, "Journal entries");
    }
    // A posted entry keeps the accounts and projects it stands on, also when they were made inactive since.
    const keptIds = wasPosted ? linesBefore.map((line) => line.account_id) : [];
    if (!onlyWords) {
      assertJournalAccounts(sqlite, lines.map((line) => line.accountId), keptIds);
      validateProjectReferences(sqlite, { lineProjectIds: lines.map((line) => line.projectId), keptProjectIds: wasPosted ? linesBefore.map((line) => line.project_id) : [] });
    }
    const number = current?.journal_number ?? allocateNumber(sqlite, "manualJournal");
    if (current) {
      sqlite.prepare("UPDATE manual_journals SET date = ?, reference = ?, narration = ?, updated_at = ? WHERE id = ?")
        .run(data.date, data.reference || null, data.narration || null, now, id);
      sqlite.prepare("DELETE FROM manual_journal_lines WHERE manual_journal_id = ?").run(id);
    } else {
      assertDocumentCapacity(businessId, sqlite, "manual_journals");
      const vatPeriodId = data.vatPeriodId || null;
      const clearing = vatPeriodId ? clearingJournalOf(sqlite, vatPeriodId) : undefined;
      if (clearing) throw new Error(`This VAT period is already cleared by ${clearing.number}. Edit or delete that entry instead.`);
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
    if (shouldPost && !closed) markPosted(sqlite, id, now, onlyWords ? null : keptIds);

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

function markPosted(sqlite: Sqlite, journalId: string, now: string, keptIds: readonly string[] | null = []) {
  postStoredJournal(sqlite, journalId, keptIds);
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

/** `day`: when it leaves the books (void-day-service.ts). */
export function voidManualJournal(businessId: string, userId: string, journalId: string, options: { day?: string } = {}) {
  assertMutationPermission(businessId, userId, "accounting", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  const now = new Date().toISOString();
  sqlite.transaction(() => {
    const journal = readJournal(sqlite, journalId);
    if (!journal) throw new Error("Journal entry not found.");
    if (journal.document_status !== "posted") throw new Error("Only a posted journal entry can be cancelled.");
    const source = { type: "manual_journal", id: journalId, date: journal.date };
    const day = chosenVoidDay(sqlite, source, options.day);
    keepVersion(sqlite, { type: "manual_journal", id: journalId, action: "voided" });
    const taken = takeOutOfBooks(sqlite, source, day);
    if (taken) afterOldEntryVoided(sqlite, taken);
    sqlite.prepare("UPDATE manual_journals SET document_status = 'void', voided_at = ?, updated_at = ? WHERE id = ?").run(now, now, journalId);
    recordActivity(businessId, {
      userId, action: "voided", entityType: "manual_journal", entityId: journalId, entityNumber: journal.journal_number,
      summary: `Cancelled journal entry ${journal.journal_number}${onDayText(day)}`, sqlite,
    });
  }).immediate();
}

export function deleteManualJournal(businessId: string, userId: string, journalId: string) {
  assertDeleteDraftPermission(businessId, userId, "accounting", journalId);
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
  const keptIds = readLines(sqlite, journalId).map((line) => line.account_id);
  keepVersion(sqlite, { type: "manual_journal", id: journalId, action: "edited", reason: BULK_ACCOUNT_CHANGE });
  let changed = 0;
  for (const lineId of lineIds) changed += sqlite.prepare(update.sql).run(update.value, lineId, journalId).changes;
  if (changed) markPosted(sqlite, journalId, new Date().toISOString(), keptIds);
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
