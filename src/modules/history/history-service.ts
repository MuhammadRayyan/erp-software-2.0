import "server-only";

import { createHash, randomUUID } from "node:crypto";
import type Database from "better-sqlite3";
import { getSystemDb } from "@/core/db/system";
import { users } from "@/core/db/system-schema";
import { eq } from "drizzle-orm";
import { currentActor } from "@/core/db/actor";
import type { ModuleKey } from "@/core/permissions/module-access";

/**
 * The history of posted documents. An edit overwrites the document and its
 * journal entry, so the version before it is kept here in full, with who
 * changed it and when. Voiding and deleting do the same.
 *
 * A version is written in the transaction of the change: no copy, no change.
 * The database refuses to change or delete one (triggers of migration 97); the
 * activity log, which can be shortened, is the diary beside it.
 *
 * Call `keepVersion` before anything of the document is written.
 */

type Row = Record<string, unknown>;
type DocumentSpec = {
  label: string;
  table: string;
  number: string;
  /** Lines and allocations: table and the column that names the document. */
  children?: readonly (readonly [table: string, column: string])[];
  module: ModuleKey;
};

export const HISTORY_DOCUMENTS = {
  sales_invoice: { label: "Sales invoice", table: "sales_invoices", number: "invoice_number", children: [["sales_invoice_lines", "invoice_id"]], module: "sales" },
  sales_credit_note: { label: "Credit note", table: "sales_credit_notes", number: "credit_note_number", children: [["sales_credit_note_lines", "credit_note_id"], ["sales_credit_note_allocations", "credit_note_id"]], module: "sales" },
  receipt: { label: "Receipt", table: "receipts", number: "receipt_number", children: [["receipt_allocations", "receipt_id"]], module: "sales" },
  customer_refund: { label: "Customer refund", table: "customer_refunds", number: "refund_number", children: [["customer_refund_lines", "refund_id"]], module: "sales" },
  purchase_invoice: { label: "Purchase invoice", table: "purchase_invoices", number: "internal_number", children: [["purchase_invoice_lines", "purchase_invoice_id"]], module: "purchases" },
  debit_note: { label: "Debit note", table: "debit_notes", number: "debit_note_number", children: [["debit_note_lines", "debit_note_id"], ["debit_note_allocations", "debit_note_id"]], module: "purchases" },
  supplier_payment: { label: "Payment", table: "supplier_payments", number: "payment_number", children: [["supplier_payment_allocations", "payment_id"]], module: "purchases" },
  supplier_refund: { label: "Supplier refund", table: "supplier_refunds", number: "refund_number", children: [["supplier_refund_lines", "refund_id"]], module: "purchases" },
  bank_transaction: { label: "Other money", table: "bank_transactions", number: "transaction_number", children: [["bank_transaction_lines", "bank_transaction_id"]], module: "banking" },
  bank_transfer: { label: "Transfer", table: "bank_transfers", number: "transfer_number", module: "banking" },
  manual_journal: { label: "Journal entry", table: "manual_journals", number: "journal_number", children: [["manual_journal_lines", "manual_journal_id"]], module: "accounting" },
  payslip: { label: "Payslip", table: "payslips", number: "payslip_number", children: [["payslip_lines", "payslip_id"]], module: "payroll" },
  employee_advance: { label: "Advance", table: "employee_advances", number: "advance_number", module: "payroll" },
  salary_payment: { label: "Salary payment", table: "salary_payments", number: "payment_number", children: [["salary_payment_lines", "payment_id"]], module: "payroll" },
  delivery_note: { label: "Delivery note", table: "delivery_notes", number: "delivery_number", children: [["delivery_note_lines", "delivery_note_id"]], module: "sales" },
  goods_receipt: { label: "Goods receipt", table: "goods_receipts", number: "receipt_number", children: [["goods_receipt_lines", "goods_receipt_id"]], module: "purchases" },
  stock_adjustment: { label: "Stock adjustment", table: "stock_adjustments", number: "adjustment_number", module: "inventory" },
} as const satisfies Record<string, DocumentSpec>;

export type HistoryType = keyof typeof HISTORY_DOCUMENTS;
export type HistoryAction = "edited" | "voided" | "deleted";
export const isHistoryType = (type: string): type is HistoryType => Object.hasOwn(HISTORY_DOCUMENTS, type);
const specOf = (type: HistoryType): DocumentSpec => HISTORY_DOCUMENTS[type];

export type JournalCopy = { number: string; date: string; sourceType: string; description: string; postedAt: string; lines: Row[] };
export type DocumentVersion = {
  /** Absent on versions from before 30 December 2026: then only the entry and the VAT were kept. */
  header?: Row;
  children: Record<string, Row[]>;
  entries: JournalCopy[];
  vat: Row[];
  files: string[];
  /** Names of what the ids stand for, as they were then. */
  names: Record<string, string>;
};

/** What a column's id is called: table and the expression of its name. */
const NAME_SOURCES: readonly (readonly [column: RegExp, table: string, name: string])[] = [
  [/(^|_)bank_account_id$/, "bank_accounts", "name"],
  [/(^|_)account_id$/, "accounts", "name"],
  [/^tax_code_id$/, "tax_codes", "name"],
  [/^customer_id$/, "customers", "name"],
  [/^supplier_id$/, "suppliers", "name"],
  [/^project_id$/, "projects", "CASE WHEN COALESCE(code, '') = '' THEN name ELSE code || ' · ' || name END"],
  [/^employee_id$/, "employees", "name"],
  [/^item_id$/, "inventory_items", "name"],
  [/^location_id$/, "inventory_locations", "name"],
  [/^(sales_invoice_id|source_invoice_id)$/, "sales_invoices", "invoice_number"],
  [/^purchase_invoice_id$/, "purchase_invoices", "internal_number"],
  [/^credit_note_id$/, "sales_credit_notes", "credit_note_number"],
  [/^debit_note_id$/, "debit_notes", "debit_note_number"],
  [/^receipt_id$/, "receipts", "receipt_number"],
  [/^supplier_payment_id$/, "supplier_payments", "payment_number"],
  [/^payslip_id$/, "payslips", "payslip_number"],
  [/^advance_id$/, "employee_advances", "advance_number"],
  [/^sales_order_id$/, "sales_orders", "order_number"],
  [/^purchase_order_id$/, "purchase_orders", "order_number"],
  [/^(quote_id|sales_quote_id)$/, "sales_quotes", "quote_number"],
];

function namesOf(sqlite: Database.Database, rows: readonly Row[]) {
  const names: Record<string, string> = {};
  for (const row of rows) {
    for (const [column, value] of Object.entries(row)) {
      if (typeof value !== "string" || !value || names[value] !== undefined || !column.endsWith("_id")) continue;
      const source = NAME_SOURCES.find(([pattern]) => pattern.test(column));
      if (!source) continue;
      const name = sqlite.prepare(`SELECT ${source[2]} FROM ${source[1]} WHERE id = ?`).pluck().get(value);
      if (name) names[value] = String(name);
    }
  }
  return names;
}

/** The document as it is now, with everything it has in the books. Null when it isn't there. */
export function readVersion(sqlite: Database.Database, type: HistoryType, id: string): DocumentVersion | null {
  const spec = specOf(type);
  const header = sqlite.prepare(`SELECT * FROM ${spec.table} WHERE id = ?`).get(id) as Row | undefined;
  if (!header) return null;
  const children: Record<string, Row[]> = {};
  for (const [table, column] of spec.children ?? []) {
    const ordered = table.endsWith("_lines") ? "position, rowid" : "rowid";
    children[table] = sqlite.prepare(`SELECT * FROM ${table} WHERE ${column} = ? ORDER BY ${ordered}`).all(id) as Row[];
  }
  // Exchange differences stand beside a receipt, payment or note under the id of an allocation.
  const allocationIds = Object.entries(children).filter(([table]) => table.endsWith("_allocations")).flatMap(([, rows]) => rows.map((row) => row.id as string));
  const removalIds = sqlite.prepare("SELECT id FROM credit_allocation_removals WHERE source_id = ?").pluck().all(id) as string[];
  const beside = [...allocationIds, ...removalIds];
  const own = [type, `${type}_void`];
  const entryRows = sqlite.prepare(`
    SELECT id, entry_number AS number, date, source_type AS sourceType, description, posted_at AS postedAt FROM journal_entries
    WHERE (source_type IN (?, ?) AND source_id = ?)${beside.length ? ` OR ((source_type LIKE '%_allocation' OR source_type LIKE '%_allocation_removal') AND source_id IN (${beside.map(() => "?").join(", ")}))` : ""}
    ORDER BY rowid
  `).all(...own, id, ...beside) as (Omit<JournalCopy, "lines"> & { id: string })[];
  const linesOf = sqlite.prepare("SELECT account_id, description, debit_minor, credit_minor, customer_id, supplier_id, project_id, reference, currency_amount_minor FROM journal_lines WHERE journal_entry_id = ? ORDER BY position");
  const entries = entryRows.map(({ id: entryId, ...entry }) => ({ ...entry, lines: linesOf.all(entryId) as Row[] }));
  const vat = sqlite.prepare("SELECT * FROM tax_entries WHERE source_type IN (?, ?) AND source_id = ? ORDER BY rowid").all(...own, id) as Row[];
  const files = sqlite.prepare("SELECT original_name FROM document_attachments WHERE document_type IN (?, ?) AND document_id = ? ORDER BY original_name").pluck().all(type, type.replaceAll("_", "-"), id) as string[];
  const names = namesOf(sqlite, [header, ...Object.values(children).flat(), ...entries.flatMap((entry) => entry.lines)]);
  return { header, children, entries, vat, files, names };
}

/** Columns that change without anybody changing the document. */
const NOT_CONTENT = new Set(["updated_at", "posted_at", "id", "created_at"]);
/** Equal for two versions with the same content, whoever saved them and when. */
export const contentHash = (version: DocumentVersion) => createHash("sha256").update(JSON.stringify([version.header, version.children, version.entries, version.vat, version.files], (key, value) => (NOT_CONTENT.has(key) || key === "postedAt" ? undefined : value))).digest("hex");

/**
 * Keeps the document as it stands, before `action` changes it. A document that
 * is still a draft has no history: nothing of it was ever in the books. Whether
 * the save changes anything isn't known yet, so it is always kept; a step that
 * changed nothing is left out when the history is read (`contentHash`).
 */
export function keepVersion(sqlite: Database.Database, input: { type: HistoryType; id: string; action: HistoryAction; userId?: string; reason?: string | null }) {
  if (!sqlite.inTransaction) throw new Error("A version must be kept in the transaction that changes the document.");
  const version = readVersion(sqlite, input.type, input.id);
  const status = version?.header!.document_status;
  if (!version || (status !== "posted" && !(input.action === "deleted" && status === "void"))) return;
  const last = sqlite.prepare("SELECT revision, action FROM document_history WHERE document_type = ? AND document_id = ? ORDER BY revision DESC LIMIT 1")
    .get(input.type, input.id) as { revision: number; action: string } | undefined;
  // Being deleted, it leaves the books by way of a void: one step.
  if (last?.action === "deleted" && input.action === "voided") return;
  sqlite.prepare(`
    INSERT INTO document_history (id, document_type, document_id, document_number, revision, action, reason, user_id, user_name, created_at, content_hash, snapshot_json)
    VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
  `).run(randomUUID(), input.type, input.id, String(version.header![specOf(input.type).number] ?? ""), (last?.revision ?? 0) + 1, input.action, input.reason?.trim() || null,
    ...actor(input.userId), new Date().toISOString(), contentHash(version), JSON.stringify(version));
}

/** Id and name of who changes it: the person signed in, or nobody (work the app does by itself). */
function actor(userId = currentActor()): [id: string, name: string] {
  if (!userId) return ["", "Automatic"];
  return [userId, getSystemDb().select({ name: users.name }).from(users).where(eq(users.id, userId)).get()?.name ?? "Team member"];
}

/**
 * An entry that belongs to no document of its own (the exchange difference of
 * credit put on an invoice) is kept under its own source when it is replaced.
 */
export function keepEntry(sqlite: Database.Database, sourceType: string, sourceId: string) {
  const entry = sqlite.prepare("SELECT id, entry_number AS number, date, source_type AS sourceType, description, posted_at AS postedAt FROM journal_entries WHERE source_type = ? AND source_id = ?")
    .get(sourceType, sourceId) as (Omit<JournalCopy, "lines"> & { id: string }) | undefined;
  if (!entry) return;
  const { id: entryId, ...copy } = entry;
  const lines = sqlite.prepare("SELECT account_id, description, debit_minor, credit_minor, customer_id, supplier_id, project_id, reference, currency_amount_minor FROM journal_lines WHERE journal_entry_id = ? ORDER BY position").all(entryId) as Row[];
  const version: DocumentVersion = { children: {}, entries: [{ ...copy, lines }], vat: [], files: [], names: namesOf(sqlite, lines) };
  const last = sqlite.prepare("SELECT COALESCE(MAX(revision), 0) FROM document_history WHERE document_type = ? AND document_id = ?").pluck().get(sourceType, sourceId) as number;
  sqlite.prepare(`
    INSERT INTO document_history (id, document_type, document_id, document_number, revision, action, reason, user_id, user_name, created_at, content_hash, snapshot_json)
    VALUES (?, ?, ?, ?, ?, 'edited', NULL, ?, ?, ?, ?, ?)
  `).run(randomUUID(), sourceType, sourceId, entry.number, last + 1, ...actor(), new Date().toISOString(), contentHash(version), JSON.stringify(version));
}

/**
 * The entry about to be overwritten or taken out must stand in a kept version:
 * a save that forgot `keepVersion` fails here instead of losing it.
 */
export function assertVersionKept(sqlite: Database.Database, type: string, id: string, entryNumber: string) {
  if (!isHistoryType(type)) return;
  const json = sqlite.prepare("SELECT snapshot_json FROM document_history WHERE document_type = ? AND document_id = ? ORDER BY revision DESC LIMIT 1").pluck().get(type, id) as string | undefined;
  const kept = json && (JSON.parse(json) as DocumentVersion).entries.find((entry) => entry.number === entryNumber);
  if (!kept) throw new Error("This could not be written to the history, so nothing was changed. Try again.");
  const current = sqlite.prepare("SELECT account_id, debit_minor, credit_minor FROM journal_lines l INNER JOIN journal_entries e ON e.id = l.journal_entry_id WHERE e.entry_number = ? ORDER BY l.position").all(entryNumber) as Row[];
  const bare = (rows: readonly Row[]) => JSON.stringify(rows.map((row) => [row.account_id, row.debit_minor, row.credit_minor]));
  if (bare(kept.lines) !== bare(current)) throw new Error("This could not be written to the history, so nothing was changed. Try again.");
}

export type HistoryEntry = { id: string; revision: number; action: HistoryAction; reason: string | null; userName: string; at: string; number: string; contentHash: string; version: DocumentVersion };

/** Every version, also those before a save that changed nothing. */
export function readHistory(sqlite: Database.Database, type: HistoryType, id: string): HistoryEntry[] {
  return (sqlite.prepare(`
    SELECT id, revision, action, reason, user_name AS userName, created_at AS at, document_number AS number, content_hash AS contentHash, snapshot_json AS json
    FROM document_history WHERE document_type = ? AND document_id = ? ORDER BY revision
  `).all(type, id) as (Omit<HistoryEntry, "version"> & { json: string })[]).map(({ json, ...entry }) => ({ ...entry, version: JSON.parse(json) as DocumentVersion }));
}

/** How often a document was changed after posting, for "Amended 2×": saves that changed nothing don't count. */
export function countEdits(sqlite: Database.Database, type: HistoryType, id: string): number {
  const kept = sqlite.prepare("SELECT action, content_hash AS hash FROM document_history WHERE document_type = ? AND document_id = ? ORDER BY revision").all(type, id) as { action: string; hash: string }[];
  if (!kept.length) return 0;
  const now = readVersion(sqlite, type, id);
  const hashes = [...kept.map((row) => row.hash), now ? contentHash(now) : ""];
  return kept.filter((row, index) => row.action === "edited" && row.hash !== hashes[index + 1]).length;
}
