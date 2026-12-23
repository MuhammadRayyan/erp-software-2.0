import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { hasActionPermission } from "@/core/permissions/permissions";
import type { ManualJournalStatus } from "../manual-journal-input";

/** Every posted entry, and the drafts of entries made by hand. */
export function listJournalEntries(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite
    .prepare(`
      SELECT je.id, je.entry_number, je.date, je.source_type, je.source_id,
             je.description, SUM(jl.debit_minor) AS debit_minor,
             SUM(jl.credit_minor) AS credit_minor,
             COALESCE(mj.document_status, 'posted') AS status, mj.id AS manual_journal_id
      FROM journal_entries je
      INNER JOIN journal_lines jl ON jl.journal_entry_id = je.id
      LEFT JOIN manual_journals mj ON je.source_type = 'manual_journal' AND mj.id = je.source_id
      WHERE je.status = 'posted'
      GROUP BY je.id
      UNION ALL
      SELECT mj.id, mj.journal_number, mj.date, 'manual_journal', mj.id,
             COALESCE(mj.narration, ''), COALESCE(SUM(l.debit_minor), 0),
             COALESCE(SUM(l.credit_minor), 0), 'draft', mj.id
      FROM manual_journals mj
      LEFT JOIN manual_journal_lines l ON l.manual_journal_id = mj.id
      WHERE mj.document_status = 'draft'
      GROUP BY mj.id
      ORDER BY date DESC, entry_number DESC
    `)
    .all() as {
      id: string;
      entry_number: string;
      date: string;
      source_type: string;
      source_id: string;
      description: string;
      debit_minor: number;
      credit_minor: number;
      status: ManualJournalStatus;
      manual_journal_id: string | null;
    }[];
}

function journalLines(sqlite: Database.Database, entryId: string) {
  return sqlite
    .prepare(`
      SELECT jl.id, jl.description, jl.debit_minor, jl.credit_minor,
             jl.customer_id, jl.project_id, jl.reference, a.id AS account_id, a.name,
             p.code AS project_code, p.name AS project_name
      FROM journal_lines jl
      INNER JOIN accounts a ON a.id = jl.account_id
      LEFT JOIN projects p ON p.id = jl.project_id
      WHERE jl.journal_entry_id = ?
      ORDER BY jl.position
    `)
    .all(entryId) as {
      id: string;
      description: string;
      debit_minor: number;
      credit_minor: number;
      customer_id: string | null;
      project_id: string | null;
      project_code: string | null;
      project_name: string | null;
      reference: string | null;
      account_id: string;
      name: string;
    }[];
}

export type JournalLine = ReturnType<typeof journalLines>[number];

export function getJournalEntry(
  businessId: string,
  userId: string,
  journalEntryId: string,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const entry = sqlite
    .prepare("SELECT * FROM journal_entries WHERE id = ?")
    .get(journalEntryId) as
    | {
        id: string;
        entry_number: string;
        date: string;
        source_type: string;
        source_id: string;
        description: string;
        posted_at: string;
      }
    | undefined;
  if (!entry) return null;
  const lines = journalLines(sqlite, journalEntryId);
  return {
    entry,
    lines,
    debitMinor: lines.reduce((sum, line) => sum + line.debit_minor, 0),
    creditMinor: lines.reduce((sum, line) => sum + line.credit_minor, 0),
  };
}

/** A document whose ledger entries are asked for: its journal source type and id. */
export type JournalSource = { type: string; id: string };

const withVoid = (type: string) => [type, `${type}_void`];
/** What one side's receipts, payments and notes post besides themselves: refunds, and exchange differences on credit applied or removed. */
const creditEntries = (side: "customer" | "supplier", kind: "payment" | "note", names: { refundColumn: string; allocations: string; column: string; allocation: string; removal?: string }) => [
  { types: withVoid(`${side}_refund`), ids: `SELECT id FROM ${side}_refunds WHERE ${names.refundColumn} = @id` },
  {
    types: withVoid(names.allocation),
    ids: `SELECT id FROM ${names.allocations} WHERE ${names.column} = @id
      UNION SELECT allocation_id FROM credit_allocation_removals WHERE side = '${side}' AND source_kind = '${kind}' AND source_id = @id`,
  },
  ...(names.removal
    ? [{ types: withVoid(names.removal), ids: `SELECT id FROM credit_allocation_removals WHERE side = '${side}' AND source_kind = '${kind}' AND source_id = @id` }]
    : []),
];

/** The entries of a document that do not carry its own source type and id. */
const RELATED_ENTRIES: Record<string, { types: string[]; ids: string }[]> = {
  receipt: creditEntries("customer", "payment", { refundColumn: "receipt_id", allocations: "receipt_allocations", column: "receipt_id", allocation: "receipt_credit_allocation", removal: "receipt_allocation_removal" }),
  supplier_payment: creditEntries("supplier", "payment", { refundColumn: "supplier_payment_id", allocations: "supplier_payment_allocations", column: "payment_id", allocation: "supplier_payment_credit_allocation", removal: "supplier_payment_allocation_removal" }),
  sales_credit_note: creditEntries("customer", "note", { refundColumn: "credit_note_id", allocations: "sales_credit_note_allocations", column: "credit_note_id", allocation: "sales_credit_note_allocation" }),
  debit_note: creditEntries("supplier", "note", { refundColumn: "debit_note_id", allocations: "debit_note_allocations", column: "debit_note_id", allocation: "debit_note_allocation" }),
  fx_revaluation: [{ types: ["fx_revaluation_reversal", "fx_revaluation_reversal_void"], ids: "SELECT @id" }],
  // Cheques registered before they stopped posting until cleared.
  pdc: [{ types: ["pdc_receive", "pdc_clear", "pdc_bounce", "pdc_cancel"], ids: "SELECT @id" }],
};

/**
 * The ledger entries of a document with their lines, oldest first: its
 * posting, the reversal when it is void, and what its refunds and credit
 * applications posted. Empty without the right to view accounting. Postings an
 * edit replaced are listed by PostingHistory.
 */
export function listDocumentJournals(businessId: string, userId: string, sources: JournalSource[]) {
  if (!hasActionPermission(businessId, userId, "accounting", "view")) return [];
  const { sqlite } = getBusinessDb(businessId, userId);
  const entries = sources.flatMap(({ type, id }) => {
    const groups = [{ types: withVoid(type), ids: "SELECT @id" }, ...(RELATED_ENTRIES[type] ?? [])];
    return sqlite.prepare(`
      SELECT id, entry_number, date, source_type FROM journal_entries
      WHERE ${groups.map((group) => `(source_type IN (${group.types.map((name) => `'${name}'`).join(", ")}) AND source_id IN (${group.ids}))`).join(" OR ")}
      ORDER BY created_at, rowid
    `).all({ id }) as { id: string; entry_number: string; date: string; source_type: string }[];
  });
  return entries.map((entry) => ({ ...entry, lines: journalLines(sqlite, entry.id) }));
}
