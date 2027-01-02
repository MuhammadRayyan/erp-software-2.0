import { randomUUID } from "node:crypto";
import { z } from "zod";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { maySeePay, payrollSourceSql } from "@/modules/accounting/services/payroll-privacy";
import { getBusinessDb } from "@/core/db/business";
import { formatDate } from "@/core/format";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import type { MatchCandidate, MatchSourceRef, MatchSourceType } from "./matching-types";
import { HELD_BY_BANK, linesOpenText, reconciledText } from "./words";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

/** One entry per change to a statement line, linked to its bank account. */
function logStatementLine(businessId: string, userId: string, sqlite: Sqlite, statementLineId: string, verb: string, note = "", details: Record<string, unknown> = {}) {
  const line = sqlite.prepare(`
    SELECT bsl.bank_account_id, bsl.transaction_date, bsl.description, ba.name FROM bank_statement_lines bsl
    INNER JOIN bank_accounts ba ON ba.id = bsl.bank_account_id WHERE bsl.id = ?
  `).get(statementLineId) as { bank_account_id: string; transaction_date: string; description: string; name: string };
  recordActivity(businessId, {
    userId, action: "updated", entityType: "bank_statement", entityId: line.bank_account_id, entityNumber: line.name,
    summary: `${verb} statement line "${line.description.slice(0, 80)}" of ${line.transaction_date}${note}`, details: { statementLineId, ...details }, sqlite,
  });
}

/** SQL predicate: the aliased movement is not yet matched to any statement line, nor ticked in a completed reconciliation. */
const MOVEMENT_UNMATCHED = `NOT EXISTS (
  SELECT 1 FROM bank_statement_match_items mi
  WHERE mi.bank_account_id = movements.bank_account_id
    AND mi.source_type = movements.source_type AND mi.source_id = movements.source_id
) AND NOT EXISTS (
  SELECT 1 FROM bank_reconciliation_items t INNER JOIN bank_reconciliations tr ON tr.id = t.reconciliation_id AND tr.status = 'completed'
  WHERE t.statement_line_id IS NULL AND t.journal_entry_id = movements.journal_entry_id AND tr.bank_account_id = movements.bank_account_id
)`;

/**
 * Whoever matches the bank may not see salaries, and a reference typed in
 * payroll may name somebody. It comes along only where the bank's own statement
 * has the same one: there it says nothing new and still finds the match.
 */
const referenceOnStatement = (payrollTable: string) => `CASE WHEN (${payrollTable}.bank_account_id, lower(trim(${payrollTable}.reference))) IN
  (SELECT bank_account_id, lower(trim(reference)) FROM bank_statement_lines) THEN ${payrollTable}.reference END`;

/** A bounced payment: its entry and the one that takes it back both stand, and both are on the bank's statement. Voids from before v97 have a pair too, and no history: no statement shows those. */
const takenBackLater = (type: "receipt" | "supplier_payment", alias: string) =>
  `(${alias}.document_status = 'void' AND EXISTS (SELECT 1 FROM document_history h WHERE h.document_type = '${type}' AND h.document_id = ${alias}.id AND h.action = 'voided'))`;

function movementSql() {
  return `
    SELECT 'receipt' AS source_type, r.id AS source_id, r.receipt_number AS source_number,
      r.date, CASE WHEN r.currency_code = ba.currency_code THEN r.amount_minor ELSE r.base_amount_minor END AS amount_minor,
      c.name AS party, r.description,
      r.reference, je.id AS journal_entry_id, ba.id AS bank_account_id
    FROM receipts r
    INNER JOIN customers c ON c.id = r.customer_id
    INNER JOIN bank_accounts ba ON ba.ledger_account_id = r.bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'receipt' AND je.source_id = r.id
    WHERE (r.document_status = 'posted' OR ${takenBackLater("receipt", "r")})
    UNION ALL
    SELECT 'supplier_payment', sp.id, sp.payment_number, sp.date,
      -(CASE WHEN sp.currency_code = ba.currency_code THEN sp.amount_minor ELSE sp.base_amount_minor END),
      s.name, sp.description, sp.reference, je.id, ba.id
    FROM supplier_payments sp
    INNER JOIN suppliers s ON s.id = sp.supplier_id
    INNER JOIN bank_accounts ba ON ba.ledger_account_id = sp.bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'supplier_payment' AND je.source_id = sp.id
    WHERE (sp.document_status = 'posted' OR ${takenBackLater("supplier_payment", "sp")})
    UNION ALL
    -- Taken back on a later day, as a bounced payment is: the bank shows that too.
    SELECT 'receipt_void', r.id, r.receipt_number, je.date,
      -(CASE WHEN r.currency_code = ba.currency_code THEN r.amount_minor ELSE r.base_amount_minor END),
      c.name, r.description, r.reference, je.id, ba.id
    FROM receipts r
    INNER JOIN customers c ON c.id = r.customer_id
    INNER JOIN bank_accounts ba ON ba.ledger_account_id = r.bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'receipt_void' AND je.source_id = r.id
    WHERE ${takenBackLater("receipt", "r")}
    UNION ALL
    SELECT 'supplier_payment_void', sp.id, sp.payment_number, je.date,
      CASE WHEN sp.currency_code = ba.currency_code THEN sp.amount_minor ELSE sp.base_amount_minor END,
      s.name, sp.description, sp.reference, je.id, ba.id
    FROM supplier_payments sp
    INNER JOIN suppliers s ON s.id = sp.supplier_id
    INNER JOIN bank_accounts ba ON ba.ledger_account_id = sp.bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'supplier_payment_void' AND je.source_id = sp.id
    WHERE ${takenBackLater("supplier_payment", "sp")}
    UNION ALL
    SELECT 'customer_refund', cr.id, cr.refund_number, cr.date,
      -(CASE WHEN cr.currency_code = ba.currency_code THEN cr.amount_minor ELSE cr.base_amount_minor END),
      c.name, cr.description, cr.reference, je.id, ba.id
    FROM customer_refunds cr
    INNER JOIN customers c ON c.id = cr.customer_id
    INNER JOIN bank_accounts ba ON ba.ledger_account_id = cr.bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'customer_refund' AND je.source_id = cr.id
    WHERE cr.document_status = 'posted'
    UNION ALL
    SELECT 'supplier_refund', sr.id, sr.refund_number, sr.date,
      CASE WHEN sr.currency_code = ba.currency_code THEN sr.amount_minor ELSE sr.base_amount_minor END,
      s.name, sr.description, sr.reference, je.id, ba.id
    FROM supplier_refunds sr
    INNER JOIN suppliers s ON s.id = sr.supplier_id
    INNER JOIN bank_accounts ba ON ba.ledger_account_id = sr.bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'supplier_refund' AND je.source_id = sr.id
    WHERE sr.document_status = 'posted'
    UNION ALL
    SELECT 'bank_transaction', bt.id, bt.transaction_number, bt.date,
      CASE bt.type WHEN 'money_in' THEN bt.total_minor ELSE -bt.total_minor END,
      bt.contact_name, bt.description, bt.reference, je.id, bt.bank_account_id
    FROM bank_transactions bt
    INNER JOIN journal_entries je ON je.source_type = 'bank_transaction' AND je.source_id = bt.id
    WHERE bt.document_status = 'posted'
    UNION ALL
    SELECT 'bank_transfer', bt.id, bt.transfer_number, bt.date, -bt.amount_minor,
      destination.name, bt.description, bt.reference, je.id, bt.from_bank_account_id
    FROM bank_transfers bt
    INNER JOIN bank_accounts destination ON destination.id = bt.to_bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'bank_transfer' AND je.source_id = bt.id
    WHERE bt.document_status = 'posted'
    UNION ALL
    SELECT 'bank_transfer', bt.id, bt.transfer_number, bt.date, bt.to_amount_minor,
      source.name, bt.description, bt.reference, je.id, bt.to_bank_account_id
    FROM bank_transfers bt
    INNER JOIN bank_accounts source ON source.id = bt.from_bank_account_id
    INNER JOIN journal_entries je ON je.source_type = 'bank_transfer' AND je.source_id = bt.id
    WHERE bt.document_status = 'posted'
    UNION ALL
    -- Payroll: its number only, no names or words: see referenceOnStatement.
    SELECT 'salary_payment', sp.id, sp.payment_number, sp.date, -sp.total_minor, NULL, NULL, ${referenceOnStatement("sp")}, je.id, sp.bank_account_id
    FROM salary_payments sp
    INNER JOIN journal_entries je ON je.source_type = 'salary_payment' AND je.source_id = sp.id
    WHERE sp.document_status = 'posted'
    UNION ALL
    SELECT 'employee_advance', ea.id, ea.advance_number, ea.date, -ea.amount_minor, NULL, NULL, ${referenceOnStatement("ea")}, je.id, ea.bank_account_id
    FROM employee_advances ea
    INNER JOIN journal_entries je ON je.source_type = 'employee_advance' AND je.source_id = ea.id
    WHERE ea.document_status = 'posted' AND ea.bank_account_id IS NOT NULL
    UNION ALL
    SELECT 'employee_advance_repayment', er.id, ea.advance_number, er.date, er.amount_minor, NULL, NULL, ${referenceOnStatement("er")}, je.id, er.bank_account_id
    FROM employee_advance_repayments er
    INNER JOIN employee_advances ea ON ea.id = er.advance_id
    INNER JOIN journal_entries je ON je.source_type = 'employee_advance_repayment' AND je.source_id = er.id
    WHERE er.document_status = 'posted'
  `;
}

function getMovement(
  sqlite: Sqlite,
  sourceType: string,
  sourceId: string,
  bankAccountId: string,
) {
  return sqlite.prepare(`
    SELECT * FROM (${movementSql()}) movements
    WHERE source_type = ? AND source_id = ? AND bank_account_id = ?
  `).get(sourceType, sourceId, bankAccountId) as {
    source_type: MatchSourceType; source_id: string; source_number: string; date: string;
    amount_minor: number; party: string | null; description: string | null;
    reference: string | null; journal_entry_id: string; bank_account_id: string;
  } | undefined;
}

type MatchLine = { id: string; transaction_date: string; amount_minor: number; reference: string | null };

/**
 * The bank shows a payment some days after it was entered, now and then a
 * little before: only entries from 10 days before the line to 5 days after are
 * proposed. Anything else of the same amount (last month's rent, a cheque
 * cashed late) is for the person to find, with its date.
 */
const DAYS_BEFORE = 10;
const DAYS_AFTER = 5;
const OTHERS_SHOWN = 12;

const dayOf = (date: string) => Date.parse(date) / 86_400_000;
const isNear = (days: number) => days >= -DAYS_BEFORE && days <= DAYS_AFTER;

/** The open entries of an account with one of these amounts, by amount: one query however many lines there are. */
function openEntriesByAmount(sqlite: Sqlite, bankAccountId: string, amounts: Iterable<number>) {
  const rows = sqlite.prepare(`
    SELECT movements.* FROM (${movementSql()}) movements
    WHERE movements.bank_account_id = ? AND movements.amount_minor IN (SELECT value FROM json_each(?))
      AND ${MOVEMENT_UNMATCHED}
    ORDER BY movements.date DESC, movements.source_number DESC
  `).all(bankAccountId, JSON.stringify([...new Set(amounts)])) as {
    source_type: MatchSourceType; source_id: string; source_number: string; date: string;
    amount_minor: number; party: string | null; description: string | null;
    reference: string | null; journal_entry_id: string;
  }[];
  return Map.groupBy(rows, (row) => row.amount_minor);
}

/** For each line that is probably in the books already, the number of the nearest entry. */
export function findProbableEntries(sqlite: Sqlite, bankAccountId: string, lines: readonly MatchLine[]) {
  const numbers = new Map<string, string>();
  if (!lines.length) return numbers;
  const entries = openEntriesByAmount(sqlite, bankAccountId, lines.map((line) => line.amount_minor));
  for (const line of lines) {
    let nearest = Infinity;
    for (const entry of entries.get(line.amount_minor) ?? []) {
      const days = dayOf(entry.date) - dayOf(line.transaction_date);
      if (!isNear(days) || Math.abs(days) >= nearest) continue;
      nearest = Math.abs(days);
      numbers.set(line.id, entry.source_number);
    }
  }
  return numbers;
}

/**
 * The open book entries with exactly the amount of each line, best first. What
 * is `near` in date comes first and may be proposed; lines of equal amounts get
 * different proposals where there are enough entries.
 */
export function suggestMatchesForLines(businessId: string, userId: string, bankAccountId: string, lines: readonly MatchLine[]) {
  const found = new Map<string, MatchCandidate[]>();
  if (!lines.length) return found;
  const byAmount = openEntriesByAmount(getBusinessDb(businessId, userId).sqlite, bankAccountId, lines.map((line) => line.amount_minor));

  for (const line of lines) {
    const reference = line.reference?.trim().toLowerCase();
    const candidates = (byAmount.get(line.amount_minor) ?? []).map((row): MatchCandidate => {
      const days = dayOf(row.date) - dayOf(line.transaction_date);
      return {
        sourceType: row.source_type, sourceId: row.source_id, sourceNumber: row.source_number,
        date: row.date, amountMinor: row.amount_minor, party: row.party,
        description: row.description, reference: row.reference, journalEntryId: row.journal_entry_id,
        dateDistance: Math.abs(days), near: isNear(days),
        referenceMatch: Boolean(reference) && row.reference?.trim().toLowerCase() === reference,
      };
    });
    found.set(line.id, candidates.sort(better).slice(0, OTHERS_SHOWN));
  }

  const key = (candidate: MatchCandidate) => `${candidate.sourceType}:${candidate.sourceId}`;
  const pairs = [...found].flatMap(([lineId, candidates]) => candidates.filter((candidate) => candidate.near).map((candidate) => ({ lineId, candidate })));
  const settled = new Set<string>();
  for (const { lineId, candidate } of pairs.sort((a, b) => better(a.candidate, b.candidate))) {
    if (settled.has(lineId) || settled.has(key(candidate))) continue;
    settled.add(lineId).add(key(candidate));
    found.set(lineId, [candidate, ...found.get(lineId)!.filter((other) => other !== candidate)]);
  }
  return found;
}

const better = (a: MatchCandidate, b: MatchCandidate) =>
  Number(b.near) - Number(a.near) || Number(b.referenceMatch) - Number(a.referenceMatch) || a.dateDistance - b.dateDistance;

/** The same for one line; none once it is settled. */
export function suggestMatches(businessId: string, userId: string, statementLineId: string) {
  const line = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT id, bank_account_id, transaction_date, amount_minor, reference FROM bank_statement_lines WHERE id = ? AND match_status = 'unmatched'
  `).get(statementLineId) as (MatchLine & { bank_account_id: string }) | undefined;
  return line ? suggestMatchesForLines(businessId, userId, line.bank_account_id, [line]).get(line.id)! : [];
}

/**
 * Every unmatched book movement in a bank account up to `throughDate`, for the
 * reconciliation workspace. Positive amounts are money in. Whoever may not see
 * what each person earns gets payroll only where a line of the bank's own
 * statement waits with the same amount.
 */
export function listUnmatchedMovements(businessId: string, userId: string, bankAccountId: string, throughDate?: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT movements.* FROM (${movementSql()}) movements
    WHERE movements.bank_account_id = ? AND (? = '' OR movements.date <= ?)
      AND ${MOVEMENT_UNMATCHED}
      ${maySeePay(businessId, userId) ? "" : `AND (NOT ${payrollSourceSql("movements.source_type")} OR (movements.bank_account_id, movements.amount_minor) IN
        (SELECT bank_account_id, amount_minor FROM bank_statement_lines WHERE match_status = 'unmatched'))`}
    ORDER BY movements.date DESC, movements.source_number DESC
    LIMIT 500
  `).all(bankAccountId, throughDate ?? "", throughDate ?? "") as {
    source_type: MatchSourceType; source_id: string; source_number: string; date: string;
    amount_minor: number; party: string | null; description: string | null;
    reference: string | null; journal_entry_id: string;
  }[];
  return rows.map((row): MatchCandidate => ({
    sourceType: row.source_type, sourceId: row.source_id, sourceNumber: row.source_number,
    date: row.date, amountMinor: row.amount_minor, party: row.party,
    description: row.description, reference: row.reference, journalEntryId: row.journal_entry_id,
    dateDistance: 0, near: false, referenceMatch: false,
  }));
}

/**
 * Matches one statement line to one or more book movements whose amounts sum
 * exactly to the line (e.g. one deposit covering several receipts).
 */
export function confirmStatementMatches(
  businessId: string,
  userId: string,
  statementLineId: string,
  sources: readonly MatchSourceRef[],
) {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const unique = [...new Map(sources.map((source) => [`${source.sourceType}:${source.sourceId}`, source])).values()];
  if (unique.length === 0) throw new Error("Select at least one transaction to match.");
  const context = getBusinessDb(businessId, userId);
  context.sqlite.transaction(() => {
    const line = context.sqlite.prepare(`
      SELECT bank_account_id, amount_minor, match_status FROM bank_statement_lines WHERE id = ?
    `).get(statementLineId) as { bank_account_id: string; amount_minor: number; match_status: string } | undefined;
    if (!line) throw new Error("Statement line not found.");
    if (line.match_status !== "unmatched") throw new Error("Statement line is no longer unmatched.");
    let total = 0;
    const numbers: string[] = [];
    for (const source of unique) {
      const movement = getMovement(context.sqlite, source.sourceType, source.sourceId, line.bank_account_id);
      if (!movement) throw new Error("A selected transaction no longer exists, is cancelled, or uses another bank account.");
      const taken = context.sqlite.prepare(`
        SELECT 1 FROM bank_statement_match_items
        WHERE bank_account_id = ? AND source_type = ? AND source_id = ? LIMIT 1
      `).get(line.bank_account_id, source.sourceType, source.sourceId);
      if (taken) throw new Error(`${movement.source_number} is already matched to another statement line.`);
      total += movement.amount_minor;
      numbers.push(movement.source_number);
    }
    if (total !== line.amount_minor) {
      throw new Error(unique.length === 1
        ? "The selected transaction’s amount or type doesn’t match this statement line."
        : "The selected transactions must add up exactly to the statement line amount.");
    }
    const single = unique.length === 1 ? unique[0] : null;
    const result = context.sqlite.prepare(`
      UPDATE bank_statement_lines SET match_status = 'matched', matched_source_type = ?,
        matched_source_id = ? WHERE id = ? AND match_status = 'unmatched'
    `).run(single ? single.sourceType : "multiple", single ? single.sourceId : statementLineId, statementLineId);
    if (result.changes !== 1) throw new Error("Statement line changed before the match could be confirmed.");
    recordMatchItems(context.sqlite, statementLineId, line.bank_account_id, unique);
    logStatementLine(businessId, userId, context.sqlite, statementLineId, "Matched", ` to ${numbers.join(", ")}`, { sources: unique });
  }).immediate();
}

export function confirmStatementMatch(
  businessId: string,
  userId: string,
  statementLineId: string,
  sourceType: MatchSourceType,
  sourceId: string,
) {
  assertMutationPermission(businessId, userId, "banking", "edit");
  confirmStatementMatches(businessId, userId, statementLineId, [{ sourceType, sourceId }]);
}

const recordedFromLine = z.object({ statementLineId: z.string().min(1) });

/**
 * Money recorded from a statement line ("Record receipt" and "Record payment"
 * put `statementLineId` in the form's input): the line is matched to it. Only
 * when what was saved is posted on the line's account for exactly its amount;
 * the person may have changed either, or kept a draft, and then the line stays
 * to be matched by hand. Never throws: the money is saved already.
 */
export function matchRecordedLine(businessId: string, userId: string, input: unknown, sourceType: MatchSourceType, sourceIds: readonly string[]): boolean {
  const line = recordedFromLine.safeParse(input);
  return line.success && matchRecordedMoney(businessId, userId, line.data.statementLineId, sourceIds.map((sourceId) => ({ sourceType, sourceId })));
}

/** The same for money that was recorded as more than one kind of document. */
export function matchRecordedMoney(businessId: string, userId: string, statementLineId: string, sources: Parameters<typeof confirmStatementMatches>[3]): boolean {
  if (!statementLineId) return false;
  try {
    confirmStatementMatches(businessId, userId, statementLineId, sources);
    return true;
  } catch {
    return false;
  }
}

/** Records which book entries a statement line clears. */
export function recordMatchItems(sqlite: Sqlite, statementLineId: string, bankAccountId: string, sources: readonly MatchSourceRef[]) {
  const insert = sqlite.prepare(`
    INSERT INTO bank_statement_match_items (id, statement_line_id, bank_account_id, source_type, source_id, created_at)
    VALUES (?, ?, ?, ?, ?, ?)
  `);
  const now = new Date().toISOString();
  for (const source of sources) {
    // It counts by its line from now on.
    untick(sqlite, source.sourceType, source.sourceId, bankAccountId);
    insert.run(randomUUID(), statementLineId, bankAccountId, source.sourceType, source.sourceId, now);
  }
}

/** Takes the tick of an open reconciliation off an entry that is matched, changes or goes. */
function untick(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string, bankAccountId?: string) {
  sqlite.prepare(`
    DELETE FROM bank_reconciliation_items WHERE statement_line_id IS NULL AND journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = @type AND source_id = @source)
      AND reconciliation_id IN (SELECT id FROM bank_reconciliations WHERE status = 'draft' AND (@account IS NULL OR bank_account_id = @account))
  `).run({ type: sourceType, source: sourceId, account: bankAccountId ?? null });
}

/** The completed reconciliation an entry was ticked in by hand, without a bank line. */
function tickedIn(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string, bankAccountId?: string) {
  return sqlite.prepare(`
    SELECT br.id, br.bank_account_id AS accountId, br.statement_date AS date FROM journal_entries je
    INNER JOIN bank_reconciliation_items bri ON bri.journal_entry_id = je.id AND bri.statement_line_id IS NULL
    INNER JOIN bank_reconciliations br ON br.id = bri.reconciliation_id AND br.status = 'completed'
    WHERE je.source_type = @type AND je.source_id = @source AND (@account IS NULL OR br.bank_account_id = @account) LIMIT 1
  `).get({ type: sourceType, source: sourceId, account: bankAccountId ?? null }) as { id: string; accountId: string; date: string } | undefined;
}

/**
 * Called when a matched book document is voided, or its amount or account
 * changes: refused while a statement line it clears is in a completed
 * reconciliation (`held`: what can't change), otherwise those lines are open
 * again (a split line releases all of its other entries too).
 */
export function releaseStatementMatchesForSource(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string, held?: string) {
  assertNotCountedAsPaid(sqlite, sourceType, sourceId);
  for (const line of assertSourceNotReconciled(sqlite, sourceType, sourceId, held)) unmatchLine(sqlite, line.id);
  untick(sqlite, sourceType, sourceId);
}

/**
 * Called when a posted receipt, payment, refund, salary payment or advance
 * changes, with `accountOrAmount` when either does: that opens its bank lines
 * again, and so does a date after theirs, which would keep that statement from
 * ever agreeing with the books. Any other date keeps the match (`BankMatchNote`
 * says so). In a completed reconciliation all three are held.
 * `bankAccountId`: only that account's lines, for a transfer that stays as it is on its other side.
 */
export function releaseStatementMatchesForChange(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string, change: { accountOrAmount: boolean; from: string; to: string; bankAccountId?: string }) {
  if (!change.accountOrAmount && change.to === change.from) return;
  assertNotCountedAsPaid(sqlite, sourceType, sourceId, change.bankAccountId);
  const dateOf = sqlite.prepare("SELECT transaction_date FROM bank_statement_lines WHERE id = ?").pluck();
  for (const line of assertSourceNotReconciled(sqlite, sourceType, sourceId, HELD_BY_BANK, change.bankAccountId)) {
    if (change.accountOrAmount || (change.to > change.from && String(dateOf.get(line.id)) < change.to)) unmatchLine(sqlite, line.id);
  }
  untick(sqlite, sourceType, sourceId, change.bankAccountId);
}

// Match items are the source of truth; the legacy columns are also read so
// rows written outside the services (imports, manual fixes) are still found.
const LINES_OF_SOURCE = `
  SELECT statement_line_id AS id, bank_account_id AS account FROM bank_statement_match_items WHERE source_type = @type AND source_id = @source
  UNION
  SELECT id, bank_account_id FROM bank_statement_lines
  WHERE match_status IN ('matched', 'created') AND matched_source_type = @type AND matched_source_id = @source`;

/** What a first reconciliation had as `notYet` when it was completed; empty when the log no longer has it. */
export function notYetOf(sqlite: Sqlite, bankAccountId: string, reconciliationId: string): string[] {
  const details = sqlite.prepare(`
    SELECT details_json FROM activity_logs WHERE entity_type = 'bank_reconciliation' AND entity_id = ? AND action = 'reconciled'
      AND json_extract(details_json, '$.reconciliationId') = ? ORDER BY rowid DESC LIMIT 1
  `).pluck().get(bankAccountId, reconciliationId) as string | undefined;
  return (details && (JSON.parse(details) as { notYet?: string[] }).notYet) || [];
}

/**
 * An entry from before the first statement has no line to be matched with. A
 * completed reconciliation counted it as paid, unless somebody said that it
 * wasn't yet: then it can't change or go any more, or the balance agreed with
 * the bank would no longer be in the books.
 */
function assertNotCountedAsPaid(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string, bankAccountId?: string) {
  const text = countedAsPaidText(sqlite, sourceType, sourceId, bankAccountId);
  if (text) throw new Error(text);
}

/** Why it can't change or go, and what to do instead; null when no reconciliation counts it that way. */
export function countedAsPaidText(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string, bankAccountId?: string): string | null {
  const accounts = sqlite.prepare(`
    SELECT DISTINCT ba.id, ba.ledger_account_id AS ledger, je.date, je.posted_at AS postedAt FROM journal_entries je
    INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id INNER JOIN bank_accounts ba ON ba.ledger_account_id = jl.account_id
    WHERE je.source_type = ? AND je.source_id = ?
  `).all(sourceType, sourceId) as { id: string; ledger: string; date: string; postedAt: string }[];
  // Overwritten since, an entry has a new time of posting: the history knows whether it stood in this account by then.
  const stoodAt = sqlite.prepare(`
    SELECT 1 FROM document_history h, json_each(h.snapshot_json, '$.entries') e
    WHERE h.document_type = ? AND h.document_id = ? AND h.created_at > ? AND json_extract(e.value, '$.postedAt') <= ? AND instr(e.value, ?) > 0 LIMIT 1
  `);
  for (const { id: account, ledger, date, postedAt } of accounts) {
    if (bankAccountId && bankAccountId !== account) continue;
    const first = sqlite.prepare("SELECT id, statement_date AS date, completed_at AS completedAt FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'completed' ORDER BY statement_date, completed_at, rowid LIMIT 1")
      .get(account) as { id: string; date: string; completedAt: string } | undefined;
    if (!first || date > first.date) continue;
    if (postedAt > first.completedAt && !stoodAt.get(sourceType, sourceId, first.completedAt, first.completedAt, ledger)) continue;
    const firstLine = sqlite.prepare("SELECT MIN(transaction_date) FROM bank_statement_lines WHERE bank_account_id = ? AND created_at <= ?").pluck().get(account, first.completedAt) as string | null;
    if (!firstLine || date >= firstLine || notYetOf(sqlite, account, first.id).includes(sourceId)) continue;
    if (sqlite.prepare("SELECT 1 FROM bank_statement_match_items WHERE bank_account_id = ? AND source_type = ? AND source_id = ?").get(account, sourceType, sourceId)) continue;
    return `The reconciliation to ${formatDate(first.date)} counts this as paid. If the money came back, record that on the day it did. If it never moved, undo the reconciliation first.`;
  }
  return null;
}

/** Refuses when the source is in a completed reconciliation; returns the statement lines matched to it. */
function assertSourceNotReconciled(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string, held?: string, bankAccountId?: string) {
  const lines = (sqlite.prepare(LINES_OF_SOURCE).all({ type: sourceType, source: sourceId }) as { id: string; account: string }[]).filter((line) => !bankAccountId || line.account === bankAccountId);
  for (const line of lines) {
    const reconciliation = reconciliationOf(sqlite, line.id);
    if (reconciliation) throw new Error(reconciledText(reconciliation.date, held));
  }
  const ticked = tickedIn(sqlite, sourceType, sourceId, bankAccountId);
  if (ticked) throw new Error(reconciledText(ticked.date, held));
  return lines;
}

/** The completed reconciliation a receipt, payment, refund … is in. */
export function reconciliationOfSource(sqlite: Sqlite, sourceType: MatchSourceType, sourceId: string) {
  const lines = sqlite.prepare(LINES_OF_SOURCE).all({ type: sourceType, source: sourceId }) as { id: string }[];
  return lines.map((line) => reconciliationOf(sqlite, line.id)).find(Boolean) ?? tickedIn(sqlite, sourceType, sourceId) ?? null;
}

/** The completed reconciliation a statement line is in. */
function reconciliationOf(sqlite: Sqlite, statementLineId: string) {
  return sqlite.prepare(`
    SELECT br.id, br.bank_account_id AS accountId, br.statement_date AS date FROM bank_reconciliation_items bri
    INNER JOIN bank_reconciliations br ON br.id = bri.reconciliation_id AND br.status = 'completed'
    WHERE bri.statement_line_id = ? LIMIT 1
  `).get(statementLineId) as { id: string; accountId: string; date: string } | undefined;
}

export type BankMatch = {
  /** The bank lines it is matched with (two for a transfer between banks); none of an entry ticked by hand. */
  lines: { id: string; date: string; amountMinor: number; currencyCode: string }[];
  /** The completed reconciliation it is in. */
  reconciliation: { id: string; accountId: string; date: string } | null;
};

/** The bank lines a receipt, payment, refund … is matched with, for its form and its Void window; null without any. */
export function getBankMatch(businessId: string, userId: string, sourceType: MatchSourceType, sourceId: string): BankMatch | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const lines = sqlite.prepare(`
    SELECT line.id, line.transaction_date AS date, line.amount_minor AS amountMinor, ba.currency_code AS currencyCode
    FROM bank_statement_lines line INNER JOIN bank_accounts ba ON ba.id = line.bank_account_id
    WHERE line.id IN (SELECT id FROM (${LINES_OF_SOURCE})) ORDER BY line.transaction_date
  `).all({ type: sourceType, source: sourceId }) as BankMatch["lines"];
  if (!lines.length) {
    const ticked = tickedIn(sqlite, sourceType, sourceId);
    return ticked ? { lines, reconciliation: ticked } : null;
  }
  return { lines, reconciliation: lines.map((line) => reconciliationOf(sqlite, line.id)).find(Boolean) ?? null };
}

/** Asked before a record changes; the answer says after it which bank lines are open again, "" when none. */
export function watchBankMatch(businessId: string, userId: string, sourceType: MatchSourceType, sourceId: string) {
  const lines = getBankMatch(businessId, userId, sourceType, sourceId)?.lines ?? [];
  return () => {
    const left = new Set((lines.length ? getBankMatch(businessId, userId, sourceType, sourceId)?.lines : [])?.map((line) => line.id));
    const opened = lines.filter((line) => !left.has(line.id));
    return opened.length ? linesOpenText(opened) : "";
  };
}

/** The reconciliation a document or a statement line is in, by its id alone: for the link beside a refusal. */
export function findReconciliationOfRecord(businessId: string, userId: string, recordId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const lines = sqlite.prepare("SELECT statement_line_id FROM bank_statement_match_items WHERE source_id = @id UNION SELECT id FROM bank_statement_lines WHERE id = @id").pluck().all({ id: recordId }) as string[];
  const ticked = () => (sqlite.prepare("SELECT source_type FROM journal_entries WHERE source_id = ?").pluck().all(recordId) as MatchSourceType[]).map((type) => tickedIn(sqlite, type, recordId)).find(Boolean);
  return lines.map((id) => reconciliationOf(sqlite, id)).find(Boolean) ?? ticked() ?? null;
}

function unmatchLine(sqlite: Sqlite, statementLineId: string) {
  sqlite.prepare("DELETE FROM bank_statement_match_items WHERE statement_line_id = ?").run(statementLineId);
  sqlite.prepare(`
    UPDATE bank_statement_lines SET match_status = 'unmatched', matched_source_type = NULL,
      matched_source_id = NULL WHERE id = ?
  `).run(statementLineId);
}

function ensureNotReconciled(sqlite: Sqlite, statementLineId: string) {
  const reconciliation = reconciliationOf(sqlite, statementLineId);
  if (reconciliation) throw new Error(reconciledText(reconciliation.date));
}

export function ignoreStatementLine(businessId: string, userId: string, statementLineId: string) {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    ensureNotReconciled(sqlite, statementLineId);
    const result = sqlite.prepare(`
      UPDATE bank_statement_lines SET match_status = 'ignored', matched_source_type = NULL,
        matched_source_id = NULL WHERE id = ? AND match_status = 'unmatched'
    `).run(statementLineId);
    if (result.changes !== 1) throw new Error("Only an unmatched statement line can be ignored.");
    logStatementLine(businessId, userId, sqlite, statementLineId, "Ignored");
  }).immediate();
}

export function resetStatementLine(businessId: string, userId: string, statementLineId: string) {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    ensureNotReconciled(sqlite, statementLineId);
    const line = sqlite.prepare("SELECT match_status FROM bank_statement_lines WHERE id = ?").get(statementLineId) as { match_status: string } | undefined;
    if (!line) throw new Error("Statement line not found.");
    if (line.match_status === "created") throw new Error("Cancel the bank transaction created from this line before resetting it.");
    unmatchLine(sqlite, statementLineId);
    if (line.match_status !== "unmatched") logStatementLine(businessId, userId, sqlite, statementLineId, line.match_status === "ignored" ? "Took back" : "Unmatched");
  }).immediate();
}
