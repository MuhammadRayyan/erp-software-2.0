import "server-only";

import type Database from "better-sqlite3";
import { andList } from "@/lib/and-list";
import { SALES_ORDER_SIDE, notFullyCredited } from "@/modules/documents/engine/order-invoicing";
import { listInvoiceNotes, notesCancelling, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";

type Sqlite = Database.Database;

/** Where a document that can be emailed keeps its number and status. `postedOnly`: its text says that money moved. */
const TABLES: Record<string, { table: string; number: string; status?: string; postedOnly?: boolean }> = {
  "sales-quote": { table: "sales_quotes", number: "quote_number" },
  "sales-order": { table: "sales_orders", number: "order_number" },
  "sales-proforma": { table: "sales_proformas", number: "proforma_number" },
  "sales-invoice": { table: "sales_invoices", number: "invoice_number" },
  "sales-credit-note": { table: "sales_credit_notes", number: "credit_note_number" },
  "delivery-note": { table: "delivery_notes", number: "delivery_number" },
  "purchase-quote": { table: "purchase_quotes", number: "quote_number" },
  "purchase-order": { table: "purchase_orders", number: "order_number", status: "status" },
  "purchase-proforma": { table: "purchase_proformas", number: "proforma_number" },
  "purchase-invoice": { table: "purchase_invoices", number: "internal_number" },
  "debit-note": { table: "debit_notes", number: "debit_note_number" },
  "goods-receipt": { table: "goods_receipts", number: "receipt_number" },
  receipt: { table: "receipts", number: "receipt_number", postedOnly: true },
  "sales-receipt": { table: "receipts", number: "receipt_number", postedOnly: true },
  "supplier-payment": { table: "supplier_payments", number: "payment_number", postedOnly: true },
  "purchase-payment": { table: "supplier_payments", number: "payment_number", postedOnly: true },
  payment: { table: "supplier_payments", number: "payment_number", postedOnly: true },
  "customer-refund": { table: "customer_refunds", number: "refund_number", postedOnly: true },
  "supplier-refund": { table: "supplier_refunds", number: "refund_number", postedOnly: true },
};

/** Statuses after which a document has no Email: nobody should be asked to pay or deliver on it. */
export const isTakenBack = (status: string) => status === "void" || status === "cancelled";

/** What stands on the paper about to go out: its number, and why it can't (null: it can). Null for a type without a row of its own (statements). */
export function checkDocumentEmail(sqlite: Sqlite, documentType: string, documentId: string): { number: string; refusal: string | null } | null {
  const source = TABLES[documentType];
  if (!source) return null;
  const row = sqlite.prepare(`SELECT ${source.number} AS number, ${source.status ?? "document_status"} AS status, ${documentType === "sales-invoice" ? "total_minor" : "0"} AS total
    FROM ${source.table} WHERE id = ?`).get(documentId) as { number: string; status: string; total: number } | undefined;
  if (!row) return { number: "", refusal: "This document no longer exists." };
  const { number, status } = row;
  if (isTakenBack(status)) return { number, refusal: `${number} is ${status}, so it can't be emailed.` };
  if (source.postedOnly && status !== "posted") return { number, refusal: `${number} isn't posted yet. Post it first, then email it.` };
  const notes = documentType === "sales-invoice" && status === "posted" ? notesCancelling(listInvoiceNotes(sqlite, SALES_NOTES, documentId), row.total) : [];
  if (notes.length) {
    const names = andList(notes.map((note) => note.number));
    return { number, refusal: `${number} is cancelled with credit note${notes.length > 1 ? "s" : ""} ${names}. Email ${names} instead.` };
  }
  return { number, refusal: null };
}

/** Which of these invoices a batch leaves out, and why in one word: one question for all of them. */
export function invoicesLeftOut(sqlite: Sqlite, ids: readonly string[]): Map<string, string> {
  const rows = sqlite.prepare(`SELECT si.id, si.document_status AS status, TRIM(COALESCE(c.email, '')) AS email, ${notFullyCredited(SALES_ORDER_SIDE)} AS live
    FROM sales_invoices si INNER JOIN customers c ON c.id = si.customer_id WHERE si.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as { id: string; status: string; email: string; live: number }[];
  const reason = (row: (typeof rows)[number]) =>
    row.status === "void" ? "void"
    : row.status !== "posted" ? "a draft"
    : !row.live ? "cancelled with a credit note"
    : !row.email ? "no email address"
    : "";
  return new Map(rows.map((row) => [row.id, reason(row)] as const).filter(([, why]) => why));
}
