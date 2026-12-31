import type Database from "better-sqlite3";
import { formatDate, moneyText } from "@/core/format";
import type { DocumentLink } from "@/lib/document-links";
import { getCurrency } from "@/modules/currency/currency";
import { REFUND_LINES } from "./refund-sql";

/**
 * What a customer or supplier has left on each receipt, payment and note, and
 * the names of the tables behind it. Read by party credit, refunds and the
 * settlement engines, so it imports none of them.
 */

export type PartySide = "customer" | "supplier";
export type CreditSourceKind = "payment" | "note";

export const sideSql = {
  customer: {
    noteTable: "sales_credit_notes",
    noteNumberColumn: "credit_note_number",
    noteDateColumn: "date",
    noteAllocationTable: "sales_credit_note_allocations",
    noteAllocationColumn: "credit_note_id",
    noteAllocationBaseExpr: "COALESCE(a.settlement_base_amount, a.base_carrying_amount_released)",
    noteSourceColumn: "source_invoice_id",
    noteFxSourceType: "sales_credit_note_allocation" as const,
    noteEntityType: "sales_credit_note",
    paymentTable: "receipts",
    paymentNumberColumn: "receipt_number",
    paymentAllocationTable: "receipt_allocations",
    paymentAllocationColumn: "receipt_id",
    paymentFxSourceType: "receipt_credit_allocation",
    paymentRemovalSourceType: "receipt_allocation_removal",
    paymentEntityType: "receipt",
    partyColumn: "customer_id",
    allocationDocumentColumn: "sales_invoice_id",
    refundTable: "customer_refunds" as const,
    refundLineTable: "customer_refund_lines",
    refundNoteColumn: "credit_note_id",
    refundPaymentColumn: "receipt_id",
    documentTable: "sales_invoices",
    documentNumberColumn: "invoice_number",
    documentEntityType: "sales_invoice",
    module: "sales" as const,
  },
  supplier: {
    noteTable: "debit_notes",
    noteNumberColumn: "debit_note_number",
    noteDateColumn: "debit_note_date",
    noteAllocationTable: "debit_note_allocations",
    noteAllocationColumn: "debit_note_id",
    noteAllocationBaseExpr: "a.settlement_base_amount",
    noteSourceColumn: "purchase_invoice_id",
    noteFxSourceType: "debit_note_allocation" as const,
    noteEntityType: "debit_note",
    paymentTable: "supplier_payments",
    paymentNumberColumn: "payment_number",
    paymentAllocationTable: "supplier_payment_allocations",
    paymentAllocationColumn: "payment_id",
    paymentFxSourceType: "supplier_payment_credit_allocation",
    paymentRemovalSourceType: "supplier_payment_allocation_removal",
    paymentEntityType: "supplier_payment",
    partyColumn: "supplier_id",
    allocationDocumentColumn: "purchase_invoice_id",
    refundTable: "supplier_refunds" as const,
    refundLineTable: "supplier_refund_lines",
    refundNoteColumn: "debit_note_id",
    refundPaymentColumn: "supplier_payment_id",
    documentTable: "purchase_invoices",
    documentNumberColumn: "internal_number",
    documentEntityType: "purchase_invoice",
    module: "purchases" as const,
  },
};

/** SQL names for one source kind on one side. */
export function sourceSql(side: PartySide, kind: CreditSourceKind) {
  const t = sideSql[side];
  return kind === "note"
    ? {
        table: t.noteTable,
        numberColumn: t.noteNumberColumn,
        dateColumn: t.noteDateColumn,
        totalColumn: "total_minor",
        baseTotalColumn: "base_total_minor",
        allocationTable: t.noteAllocationTable,
        allocationColumn: t.noteAllocationColumn,
        allocationForeignExpr: "a.amount_minor",
        allocationBaseExpr: t.noteAllocationBaseExpr,
        refundColumn: t.refundNoteColumn,
        fxSourceType: t.noteFxSourceType,
        entityType: t.noteEntityType,
      }
    : {
        table: t.paymentTable,
        numberColumn: t.paymentNumberColumn,
        dateColumn: "date",
        totalColumn: "amount_minor",
        baseTotalColumn: "base_amount_minor",
        allocationTable: t.paymentAllocationTable,
        allocationColumn: t.paymentAllocationColumn,
        allocationForeignExpr: "COALESCE(a.foreign_amount_allocated, a.amount_minor)",
        allocationBaseExpr: "COALESCE(a.settlement_base_amount, a.base_carrying_amount_released, a.amount_minor)",
        refundColumn: t.refundPaymentColumn,
        fxSourceType: t.paymentFxSourceType,
        entityType: t.paymentEntityType,
      };
}

type CreditRow = {
  id: string;
  number: string;
  party_id: string;
  date: string;
  document_status: string;
  currency_code: string;
  total_minor: number;
  base_total_minor: number;
  allocated_minor: number;
  allocated_base_minor: number;
  refunded_minor: number;
  refunded_base_minor: number;
  /** Of a closed rest: it is in what is allocated, and never came. */
  closed_minor: number;
  base_closed_minor: number;
};

export type CreditState = {
  kind: CreditSourceKind;
  sourceId: string;
  number: string;
  partyId: string;
  date: string;
  currencyCode: string;
  documentStatus: string;
  totalMinor: number;
  baseTotalMinor: number;
  allocatedMinor: number;
  refundedMinor: number;
  unallocatedMinor: number;
  unallocatedBaseMinor: number;
};

/** A note's credit state; `noteId` is kept for existing callers. */
export type NoteCreditState = CreditState & { noteId: string };

function creditRows(sqlite: Database.Database, side: PartySide, kind: CreditSourceKind, where: string, params: unknown[], onlyOpen = false) {
  const s = sourceSql(side, kind);
  const t = sideSql[side];
  const rows = `
    SELECT n.id, n.${s.numberColumn} AS number, n.${t.partyColumn} AS party_id, n.${s.dateColumn} AS date,
      n.document_status, n.currency_code, n.${s.totalColumn} AS total_minor, n.${s.baseTotalColumn} AS base_total_minor,
      ${kind === "payment" ? "n.closed_minor AS closed_minor, n.base_closed_minor" : "0 AS closed_minor, 0"} AS base_closed_minor,
      COALESCE((SELECT SUM(${s.allocationForeignExpr}) FROM ${s.allocationTable} a WHERE a.${s.allocationColumn} = n.id), 0) AS allocated_minor,
      COALESCE((SELECT SUM(${s.allocationBaseExpr}) FROM ${s.allocationTable} a WHERE a.${s.allocationColumn} = n.id), 0) AS allocated_base_minor,
      COALESCE((SELECT SUM(r.amount_minor) FROM ${REFUND_LINES[side]} r WHERE r.${s.refundColumn} = n.id AND r.document_status = 'posted'), 0) AS refunded_minor,
      COALESCE((SELECT SUM(r.released_carrying_amount_minor) FROM ${REFUND_LINES[side]} r WHERE r.${s.refundColumn} = n.id AND r.document_status = 'posted'), 0) AS refunded_base_minor
    FROM ${s.table} n
    WHERE ${where}
    ORDER BY n.${s.dateColumn}, n.created_at`;
  return sqlite.prepare(onlyOpen ? `SELECT * FROM (${rows}) WHERE total_minor + closed_minor > allocated_minor + refunded_minor` : rows).all(...params) as CreditRow[];
}

function toState(kind: CreditSourceKind, row: CreditRow): CreditState {
  return {
    kind,
    sourceId: row.id,
    number: row.number,
    partyId: row.party_id,
    date: row.date,
    currencyCode: row.currency_code,
    documentStatus: row.document_status,
    totalMinor: row.total_minor,
    baseTotalMinor: row.base_total_minor,
    allocatedMinor: row.allocated_minor,
    refundedMinor: row.refunded_minor,
    unallocatedMinor: Math.max(0, row.total_minor + row.closed_minor - row.allocated_minor - row.refunded_minor),
    unallocatedBaseMinor: Math.max(0, row.base_total_minor + row.base_closed_minor - row.allocated_base_minor - row.refunded_base_minor),
  };
}

export function getCreditState(sqlite: Database.Database, side: PartySide, kind: CreditSourceKind, sourceId: string): CreditState | null {
  const row = creditRows(sqlite, side, kind, "n.id = ?", [sourceId])[0];
  return row ? toState(kind, row) : null;
}

/**
 * Posted receipts / payments and notes with something left on them, oldest
 * first: one party's, or everybody's in the same two queries.
 */
export function listOpenCredits(sqlite: Database.Database, side: PartySide, partyId?: string): CreditState[] {
  const where = `n.document_status = 'posted'${partyId ? ` AND n.${sideSql[side].partyColumn} = ?` : ""}`;
  const params = partyId ? [partyId] : [];
  return (["payment", "note"] as const)
    .flatMap((kind) => creditRows(sqlite, side, kind, where, params, true).map((row) => toState(kind, row)))
    .sort((a, b) => a.date.localeCompare(b.date) || a.number.localeCompare(b.number));
}

/** What stands on a document of money and notes, the newest first. */
export type DocumentShare = { kind: CreditSourceKind; allocationId: string; sourceId: string; number: string; amountMinor: number; /** A note issued against this very document. */ own: number; /** It closed the rest of another document, so all of it has to stay in use. */ held: number };
export function listDocumentShares(sqlite: Database.Database, side: PartySide, documentId: string): DocumentShare[] {
  const t = sideSql[side];
  const payment = sourceSql(side, "payment");
  return sqlite.prepare(`
    SELECT * FROM (
      SELECT 'payment' AS kind, a.id AS allocationId, p.id AS sourceId, p.${t.paymentNumberColumn} AS number, ${payment.allocationForeignExpr} AS amountMinor, 0 AS own,
        p.closed_minor > 0 AND p.closed_document_id IS NOT @id AS held, p.date AS date, p.created_at AS made
      FROM ${t.paymentAllocationTable} a INNER JOIN ${t.paymentTable} p ON p.id = a.${t.paymentAllocationColumn} AND p.document_status = 'posted' WHERE a.${t.allocationDocumentColumn} = @id
      UNION ALL
      SELECT 'note', a.id, n.id, n.${t.noteNumberColumn}, a.amount_minor, n.${t.noteSourceColumn} IS @id, 0, n.${t.noteDateColumn}, n.created_at
      FROM ${t.noteAllocationTable} a INNER JOIN ${t.noteTable} n ON n.id = a.${t.noteAllocationColumn} AND n.document_status = 'posted' WHERE a.${t.allocationDocumentColumn} = @id
    ) ORDER BY date DESC, made DESC, allocationId
  `).all({ id: documentId }) as DocumentShare[];
}

/** What the posted notes issued against an invoice have left together. */
export function ownNoteCreditMinor(sqlite: Database.Database, side: PartySide, documentId: string): number {
  const t = sideSql[side];
  const notes = sqlite.prepare(`SELECT id FROM ${t.noteTable} WHERE ${t.noteSourceColumn} = ? AND document_status = 'posted'`).pluck().all(documentId) as string[];
  return notes.reduce((sum, noteId) => sum + Math.max(0, getCreditState(sqlite, side, "note", noteId)!.unallocatedMinor), 0);
}

/**
 * A refund voided later still counts on the days before that, taken from this
 * receipt, payment or note. Dated after the refund, the source would not be
 * there yet on those days and the aging report would no longer equal the ledger.
 */
export function assertNotAfterVoidedRefund(sqlite: Database.Database, side: PartySide, kind: CreditSourceKind, sourceId: string, date: string) {
  const t = sideSql[side];
  const refund = sqlite.prepare(`
    SELECT r.refund_number AS number, r.date FROM ${REFUND_LINES[side]} r
    INNER JOIN journal_entries je ON je.source_type = '${side}_refund_void' AND je.source_id = r.id
    WHERE r.${sourceSql(side, kind).refundColumn} = ? AND r.document_status = 'void' AND r.date < ? AND je.date > r.date
    ORDER BY r.date LIMIT 1
  `).get(sourceId, date) as { number: string; date: string } | undefined;
  if (!refund) return;
  const noun = (kind === "note" ? t.noteEntityType : t.paymentEntityType).replace("sales_", "").replace("supplier_", "").replace("_", " ");
  const on = formatDate(refund.date);
  throw new Error(`Refund ${refund.number} was taken from this ${noun} on ${on} and cancelled later, so the ${noun} can't be dated after that. Choose ${on} or earlier.`);
}

export function formatMinor(sqlite: Database.Database, amountMinor: number, currencyCode: string) {
  return moneyText(amountMinor, currencyCode, getCurrency(sqlite, currencyCode, false).minor_unit);
}

/** Where part of a note's credit went: another document it was applied to, or a refund. */
export type CreditUse = { kind: "document" | "refund"; amountMinor: number; baseMinor: number; /** Of the refund, or of the document. */ date: string; link: DocumentLink };

type UseRow = { id: string; number: string; date: string; amount: number; base: number };

/** What of a posted note is used beyond the document it was issued against. */
export function noteCreditUses(sqlite: Database.Database, side: PartySide, noteId: string, sourceDocumentId: string | null): CreditUse[] {
  const t = sideSql[side];
  const applied = sqlite.prepare(`
    SELECT d.id, d.${t.documentNumberColumn} AS number, d.invoice_date AS date, a.amount_minor AS amount, ${t.noteAllocationBaseExpr} AS base
    FROM ${t.noteAllocationTable} a INNER JOIN ${t.documentTable} d ON d.id = a.${t.allocationDocumentColumn}
    WHERE a.${t.noteAllocationColumn} = ? AND (? IS NULL OR d.id <> ?) ORDER BY d.invoice_date, d.created_at
  `).all(noteId, sourceDocumentId, sourceDocumentId) as UseRow[];
  const refunded = sqlite.prepare(`
    SELECT id, refund_number AS number, date, amount_minor AS amount, released_carrying_amount_minor AS base
    FROM ${REFUND_LINES[side]} WHERE ${t.refundNoteColumn} = ? AND document_status = 'posted' ORDER BY date, created_at
  `).all(noteId) as UseRow[];
  const usedBy = (kind: CreditUse["kind"], section: string) => (row: UseRow): CreditUse =>
    ({ kind, date: row.date, amountMinor: row.amount, baseMinor: row.base, link: { number: row.number, path: `${t.module}/${section}/${row.id}` } });
  return [...applied.map(usedBy("document", "invoices")), ...refunded.map(usedBy("refund", "refunds"))];
}
