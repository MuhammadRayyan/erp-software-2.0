import { REFUND_OR_CANCEL } from "@/lib/undo-words";
import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { moneyText } from "@/core/format";
import { shortList } from "@/lib/and-list";
import { LinkedError, type DocumentLink } from "@/lib/document-links";
import { sideSql, sourceSql, type PartySide } from "@/modules/settlement/credit-sources";
import { evaluateApprovalRequirement } from "@/modules/approvals/approval-policy";
import { convertDocumentLinesToBase } from "@/modules/currency/conversion";
import { storedRateSnapshot } from "@/modules/currency/validation";
import { notFullyCredited, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE, type OrderSide } from "@/modules/documents/engine/order-invoicing";

/**
 * The credit notes of a sales invoice and the debit notes of a purchase
 * invoice: one set of rules for both sides.
 *
 * A note issued against an invoice takes back that invoice's sale (or cost) and
 * VAT, whether or not its credit is still applied to it: when the invoice was
 * paid, the credit stays on the note and no allocation points back. So what
 * cancels an invoice is counted from the notes, not from the allocations.
 *
 * An invoice they cancel can have a corrected copy that stands in for it. Then
 * the notes stay as they are while that copy is live, or both would count.
 */

type Sqlite = Database.Database;

export type NoteSide = {
  order: OrderSide;
  notes: string;
  /** The note's link to the invoice it is issued against. */
  invoiceColumn: string;
  numberColumn: string;
  dateColumn: string;
  allocations: string;
  allocationNote: string;
  allocationInvoice: string;
  /** "Credit note" / "Debit note". */
  label: string;
  /** "invoice" / "purchase invoice". */
  invoiceLabel: string;
  party: PartySide;
  /** Whose approval rule a note follows: that of the invoice it takes back, or it would be a way to cancel one alone. */
  approval: "sales_invoice" | "purchase_invoice";
};

export const SALES_NOTES: NoteSide = {
  order: SALES_ORDER_SIDE,
  notes: "sales_credit_notes", invoiceColumn: "source_invoice_id", numberColumn: "credit_note_number", dateColumn: "date",
  allocations: "sales_credit_note_allocations", allocationNote: "credit_note_id", allocationInvoice: "sales_invoice_id",
  label: "Credit note", invoiceLabel: "invoice", party: "customer", approval: "sales_invoice",
};

export const PURCHASE_NOTES: NoteSide = {
  order: PURCHASE_ORDER_SIDE,
  notes: "debit_notes", invoiceColumn: "purchase_invoice_id", numberColumn: "debit_note_number", dateColumn: "debit_note_date",
  allocations: "debit_note_allocations", allocationNote: "debit_note_id", allocationInvoice: "purchase_invoice_id",
  label: "Debit note", invoiceLabel: "purchase invoice", party: "supplier", approval: "purchase_invoice",
};

export type InvoiceNote = {
  id: string;
  number: string;
  date: string;
  status: string;
  totalMinor: number;
  /** What the note settles of this invoice; null when it is not applied to it. */
  allocatedMinor: number | null;
  allocationId: string | null;
  /** Issued against this invoice, not only applied to it. */
  issued: boolean;
};

type NoteMoney = Parameters<typeof storedRateSnapshot>[1];
type NoteLines = Parameters<typeof convertDocumentLinesToBase>[0];

/** A stored note's total in the base currency, as approval rules count it. Its `base_total_minor` is what it takes off the ledger, which follows the payments. */
export const noteBaseTotal = (sqlite: Sqlite, note: NoteMoney, lines: NoteLines) => convertDocumentLinesToBase(lines, storedRateSnapshot(sqlite, note)).baseTotalMinor;

/** Whether this person can't post the draft alone, for its page. */
export function draftNoteNeedsApprover(businessId: string, userId: string, side: NoteSide, note: NoteMoney & { documentStatus: string }, lines: NoteLines): boolean {
  if (note.documentStatus !== "draft") return false;
  const { sqlite } = getBusinessDb(businessId, userId);
  return evaluateApprovalRequirement(businessId, userId, side.approval, noteBaseTotal(sqlite, note, lines), sqlite).requiresApproval;
}

/** Every note issued against the invoice or applied to it, newest first, whatever its status. */
export function listInvoiceNotes(sqlite: Sqlite, side: NoteSide, invoiceId: string): InvoiceNote[] {
  const rows = sqlite.prepare(`
    SELECT n.id, n.${side.numberColumn} AS number, n.${side.dateColumn} AS date, n.document_status AS status,
      n.total_minor AS totalMinor, a.id AS allocationId, a.amount_minor AS allocatedMinor, COALESCE(n.${side.invoiceColumn} = ?, 0) AS issued
    FROM ${side.notes} n
    LEFT JOIN ${side.allocations} a ON a.${side.allocationNote} = n.id AND a.${side.allocationInvoice} = ?
    WHERE n.id IN (
      SELECT id FROM ${side.notes} WHERE ${side.invoiceColumn} = ?
      UNION SELECT ${side.allocationNote} FROM ${side.allocations} WHERE ${side.allocationInvoice} = ?
    )
    ORDER BY n.${side.dateColumn} DESC, n.created_at DESC
  `).all(invoiceId, invoiceId, invoiceId, invoiceId) as (Omit<InvoiceNote, "issued"> & { issued: number })[];
  return rows.map((row) => ({ ...row, issued: Boolean(row.issued) }));
}

/** The posted notes that cancel the invoice: issued against it for its full amount; empty when they do not. */
export function notesCancelling(notes: InvoiceNote[], invoiceTotalMinor: number): InvoiceNote[] {
  const posted = notes.filter((note) => note.issued && note.status === "posted");
  return invoiceTotalMinor > 0 && sumOf(posted) >= invoiceTotalMinor ? posted : [];
}

/** The posted notes issued against this invoice that are applied to it, and what they take off its balance together. */
export function notesOnInvoice(notes: readonly InvoiceNote[]): { numbers: string[]; totalMinor: number } {
  const own = notes.filter((note) => note.issued && note.status === "posted" && (note.allocatedMinor ?? 0) > 0);
  return { numbers: own.map((note) => note.number), totalMinor: own.reduce((sum, note) => sum + note.allocatedMinor!, 0) };
}

const sumOf = (notes: { totalMinor: number }[]) => notes.reduce((sum, note) => sum + note.totalMinor, 0);

function postedNotesAgainst(sqlite: Sqlite, side: NoteSide, invoiceId: string) {
  return sqlite.prepare(`SELECT id, ${side.numberColumn} AS number, total_minor AS totalMinor FROM ${side.notes}
    WHERE ${side.invoiceColumn} = ? AND document_status = 'posted' ORDER BY ${side.dateColumn}, created_at`).all(invoiceId) as { id: string; number: string; totalMinor: number }[];
}

/** "Credit note CN-0004 is" / "Credit notes CN-0004, CN-0005 are": the notes with the verb that fits. */
function named(side: NoteSide, notes: { number: string }[], one: string, many: string) {
  const several = notes.length > 1;
  return `${side.label}${several ? "s" : ""} ${notes.map((note) => note.number).join(", ")} ${several ? many : one}`;
}

/** A draft note on the invoice, which could never be posted once that is cancelled. */
export function draftNoteOn(sqlite: Sqlite, side: NoteSide, invoiceId: string): { message: string; link: DocumentLink } | null {
  const draft = sqlite.prepare(`SELECT id, ${side.numberColumn} AS number FROM ${side.notes} WHERE ${side.invoiceColumn} = ? AND document_status = 'draft' ORDER BY created_at LIMIT 1`).get(invoiceId) as { id: string; number: string } | undefined;
  return draft ? { message: `${side.label} ${draft.number} is a draft on this ${side.invoiceLabel}. Delete or post it first.`, link: noteLinks(side, [draft])[0] } : null;
}

/** Why the posted or draft notes issued against the invoice stop it from being voided, or null. */
export function noteVoidBlock(sqlite: Sqlite, side: NoteSide, invoice: { id: string; totalMinor: number }): string | null {
  const notes = postedNotesAgainst(sqlite, side, invoice.id);
  if (!notes.length) return draftNoteOn(sqlite, side, invoice.id)?.message ?? null;
  return sumOf(notes) >= invoice.totalMinor
    ? `${named(side, notes, "already cancels", "already cancel")} this ${side.invoiceLabel}. Cancel ${notes.length > 1 ? "them" : "it"} first.`
    : `${named(side, notes, "is", "are")} issued against this ${side.invoiceLabel}. Use ${REFUND_OR_CANCEL}.`;
}

/** What is applied to an invoice from elsewhere: receipts (payments), and notes issued against other invoices. A rest that wasn't worth chasing was never paid. */
function paidOn(sqlite: Sqlite, side: NoteSide, invoiceId: string): { amountMinor: number; link: DocumentLink }[] {
  const t = sideSql[side.party];
  const payment = sourceSql(side.party, "payment");
  const rows = sqlite.prepare(`
    SELECT p.id, p.${t.paymentNumberColumn} AS number, SUM(${payment.allocationForeignExpr}) - CASE WHEN p.closed_as = 'write_off' AND p.closed_document_id = @id THEN p.closed_minor ELSE 0 END AS amount, 1 AS paid FROM ${t.paymentAllocationTable} a INNER JOIN ${t.paymentTable} p ON p.id = a.${t.paymentAllocationColumn}
    WHERE a.${t.allocationDocumentColumn} = @id AND p.document_status = 'posted' GROUP BY p.id
    UNION ALL SELECT n.id, n.${side.numberColumn}, a.amount_minor, 0 FROM ${side.allocations} a INNER JOIN ${side.notes} n ON n.id = a.${side.allocationNote}
    WHERE a.${side.allocationInvoice} = @id AND n.document_status = 'posted' AND n.${side.invoiceColumn} IS NOT @id`).all({ id: invoiceId }) as { id: string; number: string; amount: number; paid: number }[];
  const sections = side.party === "customer" ? ["receipts", "credit-notes"] : ["payments", "debit-notes"];
  return rows.filter((row) => row.amount > 0).map((row) => ({ amountMinor: row.amount, link: { number: row.number, path: `${t.module}/${sections[row.paid ? 0 : 1]}/${row.id}` } }));
}

const noteLinks = (side: NoteSide, notes: readonly { id: string; number: string }[]): DocumentLink[] =>
  notes.map((note) => ({ number: note.number, path: `${side.party === "customer" ? "sales/credit-notes" : "purchases/debit-notes"}/${note.id}` }));

/**
 * An edited invoice keeps its party while money or a note is on it, and a total
 * no lower than what was paid and credited.
 */
export function assertSettledStillFits(
  sqlite: Sqlite,
  side: NoteSide,
  invoiceId: string,
  edited: { partyChanged: boolean; totalMinor: number; currencyCode: string; minorUnit: number },
) {
  const notes = postedNotesAgainst(sqlite, side, invoiceId);
  const paid = paidOn(sqlite, side, invoiceId);
  const money = (minor: number) => moneyText(minor, edited.currencyCode, edited.minorUnit);
  const numbers = shortList(paid.map((entry) => entry.link.number));
  if (edited.partyChanged && notes.length) {
    throw new LinkedError(`${named(side, notes, "is", "are")} issued against this ${side.invoiceLabel}, so its ${side.party} stays. For another ${side.party}, use ${REFUND_OR_CANCEL}.`, noteLinks(side, notes));
  }
  if (edited.partyChanged && paid.length) {
    throw new LinkedError(`${numbers} ${paid.length > 1 ? "are" : "is"} on this ${side.invoiceLabel}. Take ${paid.length > 1 ? "them" : "it"} off first, then change the ${side.party}.`, paid.map((entry) => entry.link));
  }
  const paidMinor = sumOf(paid.map((entry) => ({ totalMinor: entry.amountMinor })));
  const noted = sumOf(notes);
  // The notes' own part of the balance; what they have left is the party's credit and holds nothing here.
  const ownMinor = notes.length ? Math.min(noted, notesOnInvoice(listInvoiceNotes(sqlite, side, invoiceId)).totalMinor) : 0;
  if (edited.totalMinor >= paidMinor + ownMinor && edited.totalMinor >= noted) return;
  const who = side.party === "customer" ? "The customer" : "You";
  const links = [...paid.map((entry) => entry.link), ...noteLinks(side, notes)];
  if (!notes.length) throw new LinkedError(`${who} already paid ${money(paidMinor)} (${numbers}), so the total can't be lower. Use ${REFUND_OR_CANCEL}.`, links);
  const taken = `${named(side, notes, "takes", "take")} ${money(noted)} off this ${side.invoiceLabel}`;
  if (edited.totalMinor < noted || !paid.length) throw new LinkedError(`${taken}, so its total can't be lower than that.`, links);
  throw new LinkedError(`${who} already paid ${money(paidMinor)} (${numbers}) and ${taken.charAt(0).toLowerCase()}${taken.slice(1)}, so the total can't be lower than ${money(paidMinor + ownMinor)}. Use ${REFUND_OR_CANCEL}.`, links);
}

/** The live corrected copy that stands in for an invoice: its own, or the copy of a void one. */
export function liveCopyOf(sqlite: Sqlite, { invoices, invoiceNumber, replaces }: OrderSide, invoiceId: string) {
  return sqlite.prepare(`WITH RECURSIVE copies(id, status, step) AS (
      SELECT id, document_status, 1 FROM ${invoices} WHERE ${replaces} = ?
      UNION SELECT r.id, r.document_status, step + 1 FROM copies INNER JOIN ${invoices} r ON r.${replaces} = copies.id WHERE copies.status = 'void')
    SELECT i.id, i.${invoiceNumber} AS number FROM copies INNER JOIN ${invoices} i ON i.id = copies.id
    WHERE copies.status <> 'void' ORDER BY step, i.created_at DESC LIMIT 1`).get(invoiceId) as { id: string; number: string } | undefined;
}

/**
 * After a posted note was voided or reduced (call inside its transaction):
 * refuses when the invoice it was issued against would count again beside its
 * corrected copy, the same sale (or cost) and its VAT twice.
 */
export function assertNoteNotNeeded(sqlite: Sqlite, { order }: NoteSide, invoiceId: string | null | undefined) {
  if (!invoiceId) return;
  const invoice = sqlite.prepare(`SELECT si.${order.invoiceNumber} AS number FROM ${order.invoices} si WHERE si.id = ? AND si.document_status = 'posted' AND ${notFullyCredited(order)}`).get(invoiceId) as { number: string } | undefined;
  const copy = invoice && liveCopyOf(sqlite, order, invoiceId);
  if (copy) throw new Error(`${invoice.number} has a corrected copy, ${copy.number}. Cancel or delete ${copy.number} first.`);
}

/**
 * Why a debit note can't cancel the bill, or null. Every line with goods is
 * booked on the inventory account, received or not, and so is what a goods
 * receipt on it moved; a debit note takes neither off.
 */
export function debitNoteStockBlock(sqlite: Sqlite, billId: string): string | null {
  const holds = sqlite.prepare(`SELECT 1 WHERE EXISTS (SELECT 1 FROM purchase_invoice_lines l INNER JOIN accounts a ON a.id = l.expense_account_id AND a.type <> 'expense' WHERE l.purchase_invoice_id = @bill AND l.item_id IS NOT NULL)
    OR EXISTS (SELECT 1 FROM goods_receipts gr INNER JOIN inventory_movements m ON m.source_type = 'goods_receipt' AND m.source_id = gr.id WHERE gr.purchase_invoice_id = @bill AND gr.document_status <> 'void')`).get({ bill: billId });
  return holds ? "It has inventory items, and a debit note can't take their cost off the inventory account. Reopen the closed period or VAT return, then cancel it." : null;
}
