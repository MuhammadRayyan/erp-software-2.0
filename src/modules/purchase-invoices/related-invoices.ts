import { supplierDateSql } from "./late-bill";
import type Database from "better-sqlite3";
import { inForceSql, quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { paymentStatusOf } from "@/modules/shared/payment-status";

/**
 * Live bills of a purchase order (`orderId`) or of a purchase quote, any
 * revision, through any of its live orders (`quoteId`), each with the order it came through,
 * what was paid and debited, and what is still owed.
 */
export function listRelatedPurchaseInvoices(sqlite: Database.Database, link: { orderId: string } | { quoteId: string }) {
  const [where, id] = "orderId" in link
    ? ["pi.purchase_order_id = ?", link.orderId]
    : [`pi.purchase_order_id IN (SELECT id FROM purchase_orders WHERE purchase_quote_id IN (${quoteFamilySql("purchase_quotes")}) AND ${inForceSql("purchase_orders", "status")})`, link.quoteId];
  const rows = sqlite.prepare(`SELECT pi.id, pi.internal_number, pi.supplier_invoice_number, ${supplierDateSql("pi")} AS invoice_date, pi.due_date, pi.document_status,
      pi.subtotal_minor, pi.total_minor, pi.currency_code, pi.purchase_order_id AS order_id,
      (SELECT po.order_number FROM purchase_orders po WHERE po.id = pi.purchase_order_id) AS order_number,
      COALESCE((SELECT SUM(spa.amount_minor) FROM supplier_payment_allocations spa
        INNER JOIN supplier_payments sp ON sp.id = spa.payment_id AND sp.document_status = 'posted' WHERE spa.purchase_invoice_id = pi.id), 0) AS payments_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM debit_note_allocations a
        INNER JOIN debit_notes dn ON dn.id = a.debit_note_id AND dn.document_status = 'posted' WHERE a.purchase_invoice_id = pi.id), 0) AS settled_by_notes_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM debit_note_allocations a
        INNER JOIN debit_notes dn ON dn.id = a.debit_note_id AND dn.document_status = 'posted' AND dn.purchase_invoice_id = pi.id WHERE a.purchase_invoice_id = pi.id), 0) AS debited_minor,
      COALESCE((SELECT SUM(dn.total_minor) FROM debit_notes dn WHERE dn.purchase_invoice_id = pi.id AND dn.document_status = 'posted'), 0) AS debit_noted_minor
    FROM purchase_invoices pi WHERE ${where} AND pi.document_status <> 'void'
    ORDER BY pi.invoice_date, pi.created_at`).all(id) as {
      id: string; internal_number: string; supplier_invoice_number: string; invoice_date: string; due_date: string; document_status: string;
      subtotal_minor: number; total_minor: number; currency_code: string; order_id: string | null; order_number: string | null;
      payments_minor: number; settled_by_notes_minor: number; debited_minor: number; debit_noted_minor: number;
    }[];
  return rows.map((bill) => ({
    ...bill,
    // Debited is what its own debit notes took off; credit from elsewhere (another bill's note) was paid.
    paid_minor: bill.payments_minor + bill.settled_by_notes_minor - bill.debited_minor,
    balance_minor: bill.document_status === "posted" ? Math.max(0, bill.total_minor - bill.payments_minor - bill.settled_by_notes_minor) : null,
    // Cancelled by debit notes for its full amount: it no longer counts towards the order (as in order-invoicing).
    payment_status: bill.document_status === "posted" && bill.total_minor > 0 && bill.debit_noted_minor >= bill.total_minor ? "debited"
      : paymentStatusOf({ documentStatus: bill.document_status, totalMinor: bill.total_minor, settledMinor: bill.payments_minor + bill.settled_by_notes_minor, ownNotesMinor: bill.debited_minor, dueDate: bill.due_date }),
  }));
}

export type RelatedPurchaseInvoice = ReturnType<typeof listRelatedPurchaseInvoices>[number];
