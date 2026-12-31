import type { DocumentVersion } from "@/modules/history/history-service";
import { notYetOf } from "./matching-service";
import { MATCH_SOURCE_TYPES } from "./matching-types";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { isPayrollSource, maySeePay, onePayrollRow, PAYROLL_DAY } from "@/modules/accounting/services/payroll-privacy";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { formatDate } from "@/core/format";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { reconciliationInputSchema, type ReconciliationInput } from "./reconciliation-input";
import { BANK_AMOUNT_SQL, bankAccountCurrency } from "./bank-currency";
import { bankEntriesSql, ENTRY_JOINS, ENTRY_TEXTS, type EntryTexts } from "./bank-entries";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

/** Statement balances are entered in the bank account's own currency. */
function parseSignedMoney(value: string, minorUnit: number) {
  const sign = value.trim().startsWith("-") ? -1 : 1;
  return sign * parseCurrencyAmountToMinor(value.trim().replace(/^-/, ""), minorUnit, "Statement ending balance");
}

type Reconciliation = {
  id: string; bank_account_id: string; statement_date: string;
  statement_ending_balance_minor: number; status: "draft" | "completed";
  created_at: string; completed_at: string | null; bank_account_name: string;
  ledger_account_id: string; currency_code: string;
};

const log = (businessId: string, userId: string, sqlite: Sqlite, action: string, account: { id: string; name: string }, summary: string, details: Record<string, unknown>) =>
  recordActivity(businessId, { userId, action, entityType: "bank_reconciliation", entityId: account.id, entityNumber: account.name, summary, details, sqlite });

/** What a bank line matched with entry `e` calls it: money the bank took back later is a line of its own. */
const MATCHED_AS = "CASE WHEN e.source_type IN ('receipt_void', 'supplier_payment_void') THEN e.source_type ELSE e.doc_type END";
const NEWEST = "ORDER BY statement_date DESC, completed_at DESC, rowid DESC LIMIT 1";

/** A completed reconciliation ends where the next one begins: nothing is reconciled before it. */
function assertAfterLast(sqlite: Sqlite, bankAccountId: string, statementDate: string) {
  const last = sqlite.prepare(`SELECT statement_date FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'completed' AND statement_date > ? ${NEWEST}`)
    .pluck().get(bankAccountId, statementDate) as string | undefined;
  if (last) throw new Error(`This account is reconciled to ${formatDate(last)} already. Use a later date, or undo that reconciliation first.`);
}

/** The reconciliation an account has open: one at most, unless older ones were left behind. */
export function getOpenReconciliationId(businessId: string, userId: string, bankAccountId: string) {
  return getBusinessDb(businessId, userId).sqlite
    .prepare("SELECT id FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'draft' ORDER BY created_at DESC, rowid DESC LIMIT 1")
    .pluck().get(bankAccountId) as string | undefined;
}

/** Starts a reconciliation; the one still open, if any, takes the new date and balance. */
export function startReconciliation(
  businessId: string,
  userId: string,
  bankAccountId: string,
  input: ReconciliationInput,
) {
  assertMutationPermission(businessId, userId, "banking", "create");
  const data = reconciliationInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => {
    const account = sqlite.prepare("SELECT id, name, is_cash_account FROM bank_accounts WHERE id = ? AND is_active = 1")
      .get(bankAccountId) as { id: string; name: string; is_cash_account: number } | undefined;
    if (!account) throw new Error("Bank account not found or inactive.");
    if (account.is_cash_account) throw new Error("Cash accounts can’t be reconciled.");
    assertAfterLast(sqlite, bankAccountId, data.statementDate);
    const endingMinor = parseSignedMoney(data.statementEndingBalance, bankAccountCurrency(sqlite, bankAccountId).minorUnit);
    const now = new Date().toISOString();
    const open = getOpenReconciliationId(businessId, userId, bankAccountId);
    const id = open ?? randomUUID();
    if (open) {
      sqlite.prepare("UPDATE bank_reconciliations SET statement_date = ?, statement_ending_balance_minor = ?, updated_at = ? WHERE id = ?").run(data.statementDate, endingMinor, now, id);
      sqlite.prepare("DELETE FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'draft' AND id <> ?").run(bankAccountId, id);
      // With an earlier date, what was ticked after it is no longer on the statement.
      sqlite.prepare("DELETE FROM bank_reconciliation_items WHERE reconciliation_id = ? AND statement_line_id IS NULL AND journal_entry_id IN (SELECT id FROM journal_entries WHERE date > ?)").run(id, data.statementDate);
    } else {
      sqlite.prepare(`
        INSERT INTO bank_reconciliations (
          id, bank_account_id, statement_date, statement_ending_balance_minor,
          status, created_by, created_at, updated_at, completed_at
        ) VALUES (?, ?, ?, ?, 'draft', ?, ?, ?, NULL)
      `).run(id, bankAccountId, data.statementDate, endingMinor, userId, now, now);
    }
    log(businessId, userId, sqlite, open ? "updated" : "created", account, `${open ? "Changed the open reconciliation of" : "Started reconciling"} ${account.name} to ${data.statementDate}`, { reconciliationId: id });
    return id;
  }).immediate();
}

/** "Start again": the open reconciliations go. Nothing is booked by one, and what was matched stays matched. */
export function deleteOpenReconciliations(businessId: string, userId: string, bankAccountId: string) {
  // Whoever may start one may start again.
  assertMutationPermission(businessId, userId, "banking", "create");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const account = sqlite.prepare("SELECT id, name FROM bank_accounts WHERE id = ?").get(bankAccountId) as { id: string; name: string } | undefined;
    if (!account) throw new Error("Bank account not found.");
    const dates = sqlite.prepare("DELETE FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'draft' RETURNING statement_date").pluck().all(bankAccountId) as string[];
    if (dates.length) log(businessId, userId, sqlite, "deleted", account, `Deleted the open reconciliation of ${account.name} to ${dates.join(", ")}`, { dates });
  }).immediate();
}

/**
 * Undoes the newest completed reconciliation of an account: it is open again
 * and its lines stay matched, its entries ticked. One that is open already gives way (it holds
 * only a date and a balance). Returns the `notYet` with which it shows the
 * figures it was completed with.
 */
export function undoReconciliation(businessId: string, userId: string, bankAccountId: string, reconciliationId: string): string[] {
  assertMutationPermission(businessId, userId, "banking", "post");
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.transaction(() => {
    const reconciliation = reconciliationRow(sqlite, reconciliationId, bankAccountId);
    if (!reconciliation) throw new Error("Reconciliation not found.");
    if (reconciliation.status !== "completed") throw new Error("This reconciliation is open already.");
    const newest = sqlite.prepare(`SELECT id, statement_date FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'completed' ${NEWEST}`)
      .get(bankAccountId) as { id: string; statement_date: string };
    if (newest.id !== reconciliationId) throw new Error(`Undo the reconciliation of ${formatDate(newest.statement_date)} first.`);
    const snapshot = getReconciliationSnapshot(businessId, userId, reconciliationId)!;
    sqlite.prepare("DELETE FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'draft'").run(bankAccountId);
    sqlite.prepare("DELETE FROM bank_reconciliation_items WHERE reconciliation_id = ? AND statement_line_id IS NOT NULL").run(reconciliationId);
    sqlite.prepare("UPDATE bank_reconciliations SET status = 'draft', completed_at = NULL, updated_at = ? WHERE id = ?").run(new Date().toISOString(), reconciliationId);
    log(businessId, userId, sqlite, "updated", { id: bankAccountId, name: reconciliation.bank_account_name },
      `Undid the reconciliation of ${reconciliation.bank_account_name} to ${reconciliation.statement_date}`, { reconciliationId });
    if (snapshot.previous) return [];
    const [was, now] = [beforeNotYet(snapshot), beforeNotYet(getReconciliationSnapshot(businessId, userId, reconciliationId)!)];
    return [...was.filter((id) => !now.includes(id)), ...(snapshot.olderNetMinor ? [] : now.filter((id) => !was.includes(id)).map((id) => `-${id}`))];
  }).immediate();
}

const beforeNotYet = (snapshot: ReconciliationSnapshot) => snapshot.outstanding.filter((entry) => entry.is_before).map((entry) => entry.doc_id);

type SnapshotEntry = EntryTexts & {
  journal_entry_id: string; entry_number: string; date: string; source_type: string; source_id: string; amount_minor: number;
  /** The document behind it, the same after an edit. */
  doc_id: string;
  /** The bank had it already; the books have it on this later day. */
  booked_later: number;
  /** From before the first statement. */
  is_before: number;
  /** Matched with a line after the statement's date. */
  matched_later: number;
};

export type ReconciliationSnapshot = {
  reconciliation: Reconciliation;
  bookBalanceMinor: number;
  /** The last completed reconciliation before this one: its balance is where this one begins. */
  previous: { id: string; statement_date: string; statement_ending_balance_minor: number } | null;
  /** The first one begins with this instead: opening balance, and what is dated before the first imported line. */
  beforeFirst: { amountMinor: number; count: number; /** The newest of them. */ entries: SnapshotEntry[] };
  outstandingNetMinor: number;
  /** What the bank should hold: where it begins, with the matched lines. */
  clearedBookBalanceMinor: number;
  differenceMinor: number;
  cleared: (Omit<EntryTexts, "description"> & {
    statement_line_id: string; transaction_date: string; description: string;
    amount_minor: number; match_status: string; matched_source_type: string;
    matched_source_id: string; entry_number: string; journal_entry_id: string; entry_description: string | null;
  })[];
  outstanding: SnapshotEntry[];
  /** Ticked by hand as being on the statement. */
  ticked: SnapshotEntry[];
  /** Not on a statement either, but too old to be told apart from what was counted as reconciled. */
  olderNetMinor: number;
  unmatched: {
    id: string; transaction_date: string; description: string; reference: string | null;
    amount_minor: number; match_status: string;
  }[];
  /** Lines of the period somebody set aside: the statement's balance counts them, the books don't. */
  ignored: { id: string; transaction_date: string; description: string; reference: string | null; amount_minor: number }[];
  ignoredNetMinor: number;
};

function reconciliationRow(sqlite: Sqlite, reconciliationId: string, bankAccountId?: string) {
  return sqlite.prepare(`
    SELECT br.*, ba.name AS bank_account_name, ba.ledger_account_id, ba.currency_code
    FROM bank_reconciliations br
    INNER JOIN bank_accounts ba ON ba.id = br.bank_account_id
    WHERE br.id = ?${bankAccountId ? " AND br.bank_account_id = ?" : ""}
  `).get(...(bankAccountId ? [reconciliationId, bankAccountId] : [reconciliationId])) as Reconciliation | undefined;
}

const FOREVER = "9999-12-31";
const BEFORE_SHOWN = 100;

/** Entries `je` as they stood at `@asOf`: an edited one counts as it was then, once. */
const STOOD = `(je.posted_at <= @asOf OR je.source_type = 'opening_balance') AND je.source_type NOT GLOB '*_amendment'
  AND (je.source_type NOT GLOB '*_superseded' OR NOT EXISTS (
    SELECT 1 FROM journal_entries undone WHERE undone.source_type = replace(je.source_type, '_superseded', '_amendment') AND undone.source_id = je.source_id AND undone.posted_at <= @asOf
  ))`;
type KnownEntry = Omit<SnapshotEntry, "booked_later" | "is_before" | "matched_later"> & { posted_at: string };

/**
 * Entries of the account that stood at `asOf` and were overwritten or taken out
 * after it, as they were then: from the history of their documents.
 */
function changedSince(sqlite: Sqlite, ledgerAccountId: string, asOf: string): KnownEntry[] {
  if (asOf === FOREVER) return [];
  const rows = sqlite.prepare(`
    SELECT h.document_type AS type, h.document_id AS id, h.document_number AS number, h.snapshot_json AS json
    FROM document_history h WHERE h.created_at > ? AND instr(h.snapshot_json, ?) > 0 ORDER BY h.created_at, h.revision
  `).all(asOf, ledgerAccountId) as { type: string; id: string; number: string | null; json: string }[];
  const stands = sqlite.prepare("SELECT 1 FROM journal_entries WHERE entry_number = ? AND posted_at <= ?");
  const found = new Map<string, KnownEntry>();
  for (const { type, id, number, json } of rows) {
    const version = JSON.parse(json) as DocumentVersion;
    const party = version.header?.customer_id ?? version.header?.supplier_id;
    for (const entry of version.entries) {
      // The first change after that moment kept the entry as it was at it.
      if (found.has(entry.number) || entry.postedAt > asOf || entry.sourceType.endsWith("_void") || stands.get(entry.number, asOf)) continue;
      const own = entry.lines.filter((line) => line.account_id === ledgerAccountId);
      if (!own.length) continue;
      const text = (value: unknown) => (typeof value === "string" && value ? value : null);
      found.set(entry.number, {
        journal_entry_id: `history:${entry.number}`, entry_number: entry.number, date: entry.date, posted_at: entry.postedAt, source_type: entry.sourceType, source_id: id, doc_id: id,
        amount_minor: own.reduce((total, line) => total + Number(line.currency_amount_minor ?? Number(line.debit_minor) - Number(line.credit_minor)), 0),
        number, name: text(party && version.names[String(party)]) ?? text(version.header?.contact_name),
        description: PAYROLL_SOURCES.has(type) ? null : text(version.header?.description), reference: PAYROLL_SOURCES.has(type) ? null : text(version.header?.reference),
      });
    }
  }
  return [...found.values()];
}

/**
 * The same for a person: without the right to see what each person earns, the
 * payroll of a day is one entry, and a matched one says nothing beside the
 * bank's own line.
 */
export function getReconciliationSnapshot(...asked: Parameters<typeof readSnapshot>): ReconciliationSnapshot | null {
  const [businessId, userId] = asked;
  const snapshot = readSnapshot(...asked);
  if (!snapshot || maySeePay(businessId, userId)) return snapshot;
  const inOne = (rows: SnapshotEntry[]) => onePayrollRow(rows, (row) => ({ sourceType: row.source_type, key: dayOf(row) }), (own) => ({
    ...own[0], ...NO_DOCUMENT, journal_entry_id: dayOf(own[0]), source_type: PAYROLL_DAY, source_id: "", doc_id: "", description: null,
    amount_minor: own.reduce((total, row) => total + row.amount_minor, 0),
  }));
  return {
    ...snapshot,
    beforeFirst: { ...snapshot.beforeFirst, entries: inOne(snapshot.beforeFirst.entries) },
    outstanding: inOne(snapshot.outstanding),
    ticked: inOne(snapshot.ticked),
    cleared: snapshot.cleared.map((line) => (isPayrollSource(line.matched_source_type) ? { ...line, ...NO_DOCUMENT, entry_description: null } : line)),
  };
}
/** The id of the row a payroll entry is in; what can be ticked stands apart from what can't. */
const dayOf = (row: SnapshotEntry) => `${PAYROLL_DAY}-${row.date}-${row.is_before}${row.matched_later}`;
const NO_DOCUMENT = { entry_number: "", number: null, name: null, reference: null };

/** Whose name and words stay in payroll. */
const PAYROLL_SOURCES = new Set(["salary_payment", "employee_advance", "employee_advance_repayment"]);

/** Lines `line` in a reconciliation completed by `@asOf`. */
const SETTLED = `EXISTS (
  SELECT 1 FROM bank_reconciliation_items bri INNER JOIN bank_reconciliations done ON done.id = bri.reconciliation_id AND done.status = 'completed'
  WHERE bri.statement_line_id = line.id AND COALESCE(done.completed_at, '') <= @asOf
)`;

/** Entries `e` ticked by hand in the reconciliation `@id`, or in one completed by `@asOf`: on a paper statement, without a bank line. */
const TICKED = `EXISTS (
  SELECT 1 FROM bank_reconciliation_items t INNER JOIN bank_reconciliations tr ON tr.id = t.reconciliation_id AND tr.bank_account_id = @account
  WHERE t.statement_line_id IS NULL AND t.journal_entry_id = e.journal_entry_id AND (tr.id = @id OR (tr.status = 'completed' AND COALESCE(tr.completed_at, '') <= @asOf))
)`;

/**
 * What the bank should hold at the statement's date, against what it says.
 *
 * It begins with the balance of the last completed reconciliation, or for the
 * first one with what no imported line can show: the opening balance and the
 * entries dated before the first line. The matched lines and the entries ticked
 * by hand come on top. Whatever
 * else the books hold is not on the statement yet.
 *
 * Of the entries from before the first line, the bank had not paid those
 * matched with a line after the statement's date by then (a cheque cashed
 * late), nor, usually, those voided after it. `notYet` holds what a person says
 * besides: the id of a document the bank had not paid yet, `-<id>` of one it had.
 *
 * A completed one is shown as it stood when it was completed, whatever is
 * booked, edited or matched later: what was imported and posted by then counts.
 * Which of the old entries were not paid yet is in its activity log entry.
 */
function readSnapshot(
  businessId: string,
  userId: string,
  reconciliationId: string,
  bankAccountId?: string,
  notYet: readonly string[] = [],
): ReconciliationSnapshot | null {
  const { sqlite } = getBusinessDb(businessId, userId);
  const reconciliation = reconciliationRow(sqlite, reconciliationId, bankAccountId);
  if (!reconciliation) return null;
  const completed = reconciliation.status === "completed";
  const at = { account: reconciliation.bank_account_id, date: reconciliation.statement_date, asOf: (completed && reconciliation.completed_at) || FOREVER };
  const own = { ...at, id: reconciliation.id };
  const sum = (rows: readonly { amount_minor: number }[]) => rows.reduce((total, row) => total + row.amount_minor, 0);

  const previous = sqlite.prepare(`
    SELECT id, statement_date, statement_ending_balance_minor, completed_at FROM bank_reconciliations
    WHERE bank_account_id = @account AND status = 'completed' AND id <> @id AND statement_date <= @date AND COALESCE(completed_at, '') <= @asOf ${NEWEST}
  `).get(own) as { id: string; statement_date: string; statement_ending_balance_minor: number; completed_at: string | null } | undefined;

  const changed = changedSince(sqlite, reconciliation.ledger_account_id, at.asOf);
  const bookBalanceMinor = sum(changed.filter((entry) => entry.date <= at.date)) + (sqlite.prepare(`
    SELECT COALESCE(SUM(${BANK_AMOUNT_SQL}), 0) FROM journal_lines jl INNER JOIN journal_entries je ON je.id = jl.journal_entry_id
    WHERE je.status = 'posted' AND jl.account_id = @ledger AND je.date <= @date AND (je.posted_at <= @asOf OR je.source_type = 'opening_balance')
  `).pluck().get({ date: at.date, asOf: at.asOf, ledger: reconciliation.ledger_account_id }) as number);

  // Its own lines: those of a completed one, or the matched ones no completed one holds.
  const ownLines = `SELECT line.*, line.rowid AS place FROM bank_statement_lines line WHERE line.bank_account_id = @account AND ${completed
    ? "EXISTS (SELECT 1 FROM bank_reconciliation_items bri WHERE bri.reconciliation_id = @id AND bri.statement_line_id = line.id)"
    : `line.transaction_date <= @date AND line.match_status IN ('matched', 'created') AND NOT ${SETTLED}`}`;
  const cleared = sqlite.prepare(`
    SELECT line.id AS statement_line_id, line.transaction_date, line.description, line.amount_minor, line.match_status,
      mi.source_type AS matched_source_type, mi.source_id AS matched_source_id, e.entry_number, e.journal_entry_id,
      e.number, e.name, e.reference, e.what AS entry_description
    FROM (${ownLines}) line
    INNER JOIN bank_statement_match_items mi ON mi.statement_line_id = line.id
    INNER JOIN (
      SELECT journal_entry_id, entry_number, source_type, source_id, number, name, reference, description AS what
      FROM (SELECT e.*, ${ENTRY_TEXTS} FROM (${bankEntriesSql(`ba.id = @account AND (je.source_type, je.source_id) IN (
        SELECT mi.source_type, mi.source_id FROM bank_statement_match_items mi WHERE mi.statement_line_id IN (SELECT id FROM (${ownLines}))
      )`)}) e ${ENTRY_JOINS})
    ) e ON e.source_type = mi.source_type AND e.source_id = mi.source_id
    ORDER BY line.transaction_date, line.created_at, line.place
  `).all(own) as ReconciliationSnapshot["cleared"];
  // Lines the last statement had already are in its balance; its own day may have gone on after it.
  const ticked = sqlite.prepare(`
    SELECT e.journal_entry_id, e.doc_id, e.amount_minor FROM (${bankEntriesSql("ba.id = @account AND je.id IN (SELECT journal_entry_id FROM bank_reconciliation_items WHERE reconciliation_id = @id AND statement_line_id IS NULL)")}) e ORDER BY e.date, e.entry_number
  `).all({ account: at.account, id: reconciliation.id }) as { journal_entry_id: string; doc_id: string; amount_minor: number }[];
  const matchedMinor = sum(ticked) + (sqlite.prepare(`
    SELECT COALESCE(SUM(line.amount_minor), 0) FROM (${ownLines}) line
    WHERE line.transaction_date > @since OR (line.transaction_date = @since AND line.created_at > @doneAt)
  `).pluck().get({ ...own, since: previous?.statement_date ?? "", doneAt: previous?.completed_at ?? "" }) as number);

  // Entries no line of the period is matched with; an entry and its void cancel each other and are left out.
  const onStatement = `EXISTS (
    SELECT 1 FROM bank_statement_match_items mi INNER JOIN bank_statement_lines line ON line.id = mi.statement_line_id
    WHERE mi.bank_account_id = @account AND mi.source_type = ${MATCHED_AS} AND mi.source_id = e.doc_id AND line.transaction_date <= @date ${completed ? `AND ${SETTLED}` : ""}
  )`;
  const waiting = sqlite.prepare(`
    SELECT * FROM (
      SELECT journal_entry_id, doc_id, amount_minor, posted_at, SUM(amount_minor) OVER (PARTITION BY doc_type, doc_id) AS left_minor,
        doc_type = 'opening_balance' OR date < COALESCE((
          SELECT MIN(line.transaction_date) FROM bank_statement_lines line WHERE line.bank_account_id = @account AND line.created_at <= @asOf
        ), '') AS is_before,
        EXISTS (SELECT 1 FROM bank_statement_match_items mi WHERE mi.bank_account_id = @account AND mi.source_type = ${MATCHED_AS} AND mi.source_id = e.doc_id) AS matched_later,
        EXISTS (SELECT 1 FROM journal_entries undone WHERE undone.source_type = e.source_type || '_void' AND undone.source_id = e.source_id) AS voided_later
      FROM (${bankEntriesSql(`ba.id = @account AND je.date <= @date AND ${STOOD}`)}) e WHERE NOT ${onStatement} AND NOT ${TICKED}
      ORDER BY date, entry_number
    ) WHERE left_minor <> 0 AND amount_minor <> 0
  `).all(own) as { journal_entry_id: string; doc_id: string; amount_minor: number; posted_at: string; is_before: number; matched_later: number; voided_later: number }[];
  const bookedLater = sqlite.prepare(`
    SELECT journal_entry_id, doc_id, -amount_minor AS amount_minor FROM (${bankEntriesSql(`ba.id = @account AND je.date > @date AND ${STOOD}`)}) e WHERE ${onStatement} AND amount_minor <> 0
  `).all(at) as { journal_entry_id: string; doc_id: string; amount_minor: number }[];

  if (changed.length) {
    const firstLine = sqlite.prepare("SELECT MIN(transaction_date) FROM bank_statement_lines WHERE bank_account_id = ? AND created_at <= ?").pluck().get(at.account, at.asOf) as string | null;
    const matched = sqlite.prepare("SELECT 1 FROM bank_statement_match_items WHERE bank_account_id = ? AND source_type = ? AND source_id = ?");
    const cleared = sqlite.prepare(`SELECT 1 FROM bank_statement_match_items mi INNER JOIN bank_statement_lines line ON line.id = mi.statement_line_id
      WHERE mi.bank_account_id = @account AND mi.source_type = @type AND mi.source_id = @doc AND line.transaction_date <= @date AND ${SETTLED}`);
    const tickedThen = sqlite.prepare(`SELECT 1 FROM (SELECT id AS journal_entry_id FROM journal_entries WHERE entry_number = @number) e WHERE ${TICKED}`);
    for (const entry of changed) {
      if (tickedThen.get({ ...own, number: entry.entry_number })) continue;
      const settledThen = cleared.get({ ...at, type: entry.source_type, doc: entry.doc_id });
      if (entry.date > at.date) {
        if (settledThen) bookedLater.push({ journal_entry_id: entry.journal_entry_id, doc_id: entry.doc_id, amount_minor: -entry.amount_minor });
      } else if (!settledThen && entry.amount_minor) {
        waiting.push({ ...entry, is_before: entry.date < (firstLine ?? "") ? 1 : 0, matched_later: matched.get(at.account, entry.source_type, entry.doc_id) ? 1 : 0, voided_later: 0 });
      }
    }
  }
  const before = waiting.filter((entry) => entry.is_before);
  const others = [...waiting.filter((entry) => !entry.is_before), ...bookedLater];
  const first = previous ? sqlite.prepare("SELECT id FROM bank_reconciliations WHERE bank_account_id = ? AND status = 'completed' ORDER BY statement_date, completed_at, rowid LIMIT 1").pluck().get(at.account) as string : own.id;
  const settled = completed || previous;
  const named = new Set(settled ? notYetOf(sqlite, at.account, first) : notYet);
  const open = before.filter(({ doc_id: id, matched_later, voided_later }) => named.has(id) || (!settled && (matched_later || voided_later) && !named.has(`-${id}`)));
  const clearedBookBalanceMinor = completed ? reconciliation.statement_ending_balance_minor
    : (previous ? previous.statement_ending_balance_minor : sum(before) - sum(open)) + matchedMinor;
  const outstandingNetMinor = bookBalanceMinor - clearedBookBalanceMinor;
  // Of what lies before the first line, the part not counted as reconciled and not known: named where the amounts tell which entries it is.
  let olderNetMinor = outstandingNetMinor - sum(others) - sum(open);
  if (olderNetMinor) {
    const rest = before.filter((entry) => !open.includes(entry));
    const since = rest.filter((entry) => previous?.completed_at && entry.posted_at > previous.completed_at);
    const single = rest.filter((entry) => entry.amount_minor === olderNetMinor);
    const which = [rest, since, single.length === 1 ? single : []].find((entries) => entries.length > 0 && sum(entries) === olderNetMinor);
    if (which) {
      open.push(...which);
      olderNetMinor = 0;
    }
  }
  const counted = before.filter((entry) => !open.includes(entry));

  const entriesOf = (rows: readonly { journal_entry_id: string; doc_id: string; amount_minor: number; is_before?: number; matched_later?: number }[]) => {
    const found = new Map((sqlite.prepare(`
      SELECT e.journal_entry_id, e.entry_number, e.date, e.source_type, e.source_id, ${ENTRY_TEXTS}
      FROM (${bankEntriesSql("ba.id = @account AND je.id IN (SELECT value FROM json_each(@ids))")}) e ${ENTRY_JOINS}
    `).all({ account: at.account, ids: JSON.stringify(rows.map((row) => row.journal_entry_id)) }) as Omit<SnapshotEntry, "amount_minor" | "doc_id" | "booked_later" | "is_before" | "matched_later">[]).map((row) => [row.journal_entry_id, row]));
    for (const entry of changed) found.set(entry.journal_entry_id, entry);
    return rows.map((row): SnapshotEntry => {
      const entry = found.get(row.journal_entry_id)!;
      return { ...entry, doc_id: row.doc_id, amount_minor: row.amount_minor, booked_later: entry.date > at.date ? 1 : 0, is_before: row.is_before ? 1 : 0, matched_later: row.matched_later ? 1 : 0 };
    });
  };

  const unmatched = sqlite.prepare(`
    SELECT id, transaction_date, description, reference, amount_minor, match_status
    FROM bank_statement_lines line WHERE bank_account_id = @account AND transaction_date <= @date
      AND ${completed ? `match_status <> 'ignored' AND created_at <= @asOf AND NOT ${SETTLED}` : "match_status = 'unmatched'"}
    ORDER BY transaction_date, created_at
  `).all(at) as ReconciliationSnapshot["unmatched"];
  // An ignored line from before the last completed reconciliation made no difference there, unless it came later.
  const ignored = sqlite.prepare(`
    SELECT id, transaction_date, description, reference, amount_minor
    FROM bank_statement_lines WHERE bank_account_id = @account AND transaction_date <= @date AND match_status = 'ignored'
      AND created_at <= @asOf AND (transaction_date > @since OR created_at > @doneAt)
    ORDER BY transaction_date, created_at
  `).all({ ...at, since: previous?.statement_date ?? "", doneAt: previous?.completed_at ?? "" }) as ReconciliationSnapshot["ignored"];
  return {
    reconciliation,
    bookBalanceMinor,
    previous: previous ? { id: previous.id, statement_date: previous.statement_date, statement_ending_balance_minor: previous.statement_ending_balance_minor } : null,
    beforeFirst: { amountMinor: previous ? 0 : clearedBookBalanceMinor - matchedMinor, count: previous ? 0 : counted.length, entries: previous ? [] : entriesOf(counted.slice(-BEFORE_SHOWN).reverse()) },
    outstandingNetMinor,
    clearedBookBalanceMinor,
    differenceMinor: reconciliation.statement_ending_balance_minor - clearedBookBalanceMinor,
    cleared, outstanding: entriesOf([...open, ...others]).sort((a, b) => a.date.localeCompare(b.date) || a.entry_number.localeCompare(b.entry_number)), olderNetMinor, unmatched,
    ticked: entriesOf(ticked), ignored, ignoredNetMinor: sum(ignored),
  };
}

/** Whether an entry of `outstanding` can be ticked by hand: not what lies before a first statement (that has its own say), nor what a later bank line shows. */
export const canTick = (snapshot: Pick<ReconciliationSnapshot, "previous">, entry: SnapshotEntry) =>
  (entry.source_type === PAYROLL_DAY || (MATCH_SOURCE_TYPES as readonly string[]).includes(entry.source_type)) && !entry.booked_later && !entry.matched_later && (!entry.is_before || Boolean(snapshot.previous));

/** Ticks entries of an open reconciliation as being on the bank's statement, or takes the tick off. */
export function tickEntries(businessId: string, userId: string, bankAccountId: string, reconciliationId: string, journalEntryIds: readonly string[], ticked: boolean) {
  assertMutationPermission(businessId, userId, "banking", "edit");
  const { sqlite } = getBusinessDb(businessId, userId);
  sqlite.transaction(() => {
    const snapshot = readSnapshot(businessId, userId, reconciliationId, bankAccountId);
    if (!snapshot) throw new Error("Reconciliation not found.");
    if (snapshot.reconciliation.status !== "draft") throw new Error("This reconciliation is completed. Undo it first.");
    // The payroll of a day, for whoever sees only its sum, is ticked as a whole.
    const days = Map.groupBy((ticked ? snapshot.outstanding : snapshot.ticked).filter((entry) => isPayrollSource(entry.source_type) && (!ticked || canTick(snapshot, entry))), dayOf);
    const ids = journalEntryIds.flatMap((id) => days.get(id)?.map((entry) => entry.journal_entry_id) ?? [id]);
    if (ticked) {
      const open = new Map(snapshot.outstanding.map((entry) => [entry.journal_entry_id, entry]));
      const insert = sqlite.prepare("INSERT OR IGNORE INTO bank_reconciliation_items (id, reconciliation_id, statement_line_id, journal_entry_id, created_at) VALUES (?, ?, NULL, ?, ?)");
      for (const id of ids) {
        const entry = open.get(id);
        if (entry && canTick(snapshot, entry)) insert.run(randomUUID(), reconciliationId, id, new Date().toISOString());
        else if (!snapshot.ticked.some((row) => row.journal_entry_id === id)) throw new Error("This entry changed. Load the page again.");
      }
    } else {
      const remove = sqlite.prepare("DELETE FROM bank_reconciliation_items WHERE reconciliation_id = ? AND journal_entry_id = ? AND statement_line_id IS NULL");
      for (const id of ids) remove.run(reconciliationId, id);
    }
  }).immediate();
}

export function completeReconciliation(
  businessId: string,
  userId: string,
  bankAccountId: string,
  reconciliationId: string,
  notYet: readonly string[] = [],
) {
  assertMutationPermission(businessId, userId, "banking", "post");
  const context = getBusinessDb(businessId, userId);
  context.sqlite.transaction(() => {
    const snapshot = readSnapshot(businessId, userId, reconciliationId, bankAccountId, notYet);
    if (!snapshot) throw new Error("Reconciliation not found.");
    if (snapshot.reconciliation.status !== "draft") throw new Error("This reconciliation is completed already.");
    const { bank_account_name: accountName, statement_date: statementDate } = snapshot.reconciliation;
    assertAfterLast(context.sqlite, bankAccountId, statementDate);
    if (snapshot.differenceMinor !== 0) throw new Error("The reconciliation can only be completed when the difference is zero.");
    const now = new Date().toISOString();
    const insert = context.sqlite.prepare(`
      INSERT OR IGNORE INTO bank_reconciliation_items (
        id, reconciliation_id, statement_line_id, journal_entry_id, created_at
      ) VALUES (?, ?, ?, ?, ?)
    `);
    for (const line of snapshot.cleared) {
      insert.run(randomUUID(), reconciliationId, line.statement_line_id, line.journal_entry_id, now);
    }
    context.sqlite.prepare(`
      UPDATE bank_reconciliations SET status = 'completed', completed_at = ?, updated_at = ?
      WHERE id = ? AND status = 'draft'
    `).run(now, now, reconciliationId);
    const waiting = snapshot.previous ? [] : beforeNotYet(snapshot);
    log(businessId, userId, context.sqlite, "reconciled", { id: bankAccountId, name: accountName },
      `Reconciled ${accountName} to ${statementDate}`, { reconciliationId, lines: snapshot.cleared.length, ...(snapshot.ticked.length ? { ticked: snapshot.ticked.length } : {}), ...(waiting.length ? { notYet: waiting } : {}) });
  }).immediate();
}

export type ReconciliationRow = {
  id: string; statement_date: string; statement_ending_balance_minor: number;
  status: "draft" | "completed"; created_at: string; completed_at: string | null; item_count: number;
  /** The newest completed one, the only one that can be undone. */
  can_undo: number;
};

export function listReconciliations(businessId: string, userId: string, bankAccountId: string) {
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT br.*, COUNT(DISTINCT COALESCE(bri.statement_line_id, bri.id)) AS item_count,
      br.status = 'completed' AND br.id = (SELECT id FROM bank_reconciliations WHERE bank_account_id = @account AND status = 'completed' ${NEWEST}) AS can_undo
    FROM bank_reconciliations br
    LEFT JOIN bank_reconciliation_items bri ON bri.reconciliation_id = br.id
    WHERE br.bank_account_id = @account
    GROUP BY br.id ORDER BY br.statement_date DESC, br.created_at DESC
  `).all({ account: bankAccountId }) as ReconciliationRow[];
}
