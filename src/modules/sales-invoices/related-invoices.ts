import "server-only";

import type Database from "better-sqlite3";
import { inForceSql, quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { paymentStatusOf } from "@/modules/shared/payment-status";
import type { DocumentStatus } from "./invoice-service";

const QUOTE_FAMILY_SQL = quoteFamilySql("sales_quotes");

/**
 * The live (not void) sales invoices of an order, or those made straight from
 * a quote, with what is paid, credited and still due: the "Related invoices"
 * table on the order and quote pages.
 */
export function listRelatedSalesInvoices(sqlite: Database.Database, link: { orderId: string } | { directFromQuoteId: string } | { quoteId: string }) {
  // An invoice made from an order also carries the order's quote: "direct from the quote" means without an order.
  // `quoteId`: every invoice of the quote, any revision, made from it directly or through one of
  // its live orders (an invoice of a cancelled order is left out, as the order is).
  const [where, params] = "orderId" in link
    ? ["si.sales_order_id = ?", [link.orderId]]
    : "directFromQuoteId" in link
      ? ["si.quote_id = ? AND si.sales_order_id IS NULL", [link.directFromQuoteId]]
      : [`((si.sales_order_id IS NULL AND si.quote_id IN (${QUOTE_FAMILY_SQL}))
          OR si.sales_order_id IN (SELECT id FROM sales_orders WHERE sales_quote_id IN (${QUOTE_FAMILY_SQL}) AND ${inForceSql("sales_orders", "document_status")}))`, [link.quoteId, link.quoteId]];
  const rows = sqlite.prepare(`SELECT si.id, si.invoice_number, si.invoice_date, si.due_date, si.document_status,
      si.subtotal_minor, si.total_minor, si.currency_code, si.sales_order_id AS order_id,
      (SELECT so.order_number FROM sales_orders so WHERE so.id = si.sales_order_id) AS order_number,
      COALESCE((SELECT SUM(ra.amount_minor) FROM receipt_allocations ra
        INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted' WHERE ra.sales_invoice_id = si.id), 0) AS received_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM sales_credit_note_allocations a
        INNER JOIN sales_credit_notes cn ON cn.id = a.credit_note_id AND cn.document_status = 'posted' WHERE a.sales_invoice_id = si.id), 0) AS settled_by_notes_minor,
      COALESCE((SELECT SUM(a.amount_minor) FROM sales_credit_note_allocations a
        INNER JOIN sales_credit_notes cn ON cn.id = a.credit_note_id AND cn.document_status = 'posted' AND cn.source_invoice_id = si.id WHERE a.sales_invoice_id = si.id), 0) AS credited_minor,
      COALESCE((SELECT SUM(cn.total_minor) FROM sales_credit_notes cn WHERE cn.source_invoice_id = si.id AND cn.document_status = 'posted'), 0) AS credit_noted_minor
    FROM sales_invoices si WHERE ${where} AND si.document_status <> 'void'
    ORDER BY si.invoice_date, si.created_at`).all(...params) as {
      id: string; invoice_number: string; invoice_date: string; due_date: string; document_status: DocumentStatus;
      subtotal_minor: number; total_minor: number; currency_code: string; order_id: string | null; order_number: string | null; received_minor: number; settled_by_notes_minor: number; credited_minor: number; credit_noted_minor: number;
    }[];
  return rows.map((invoice) => ({
    ...invoice,
    // Credited is what its own credit notes took off. Credit from elsewhere (as on the copy of a paid
    // invoice that was corrected) is money the customer paid.
    paid_minor: invoice.received_minor + invoice.settled_by_notes_minor - invoice.credited_minor,
    balance_minor: invoice.document_status === "posted" ? Math.max(0, invoice.total_minor - invoice.received_minor - invoice.settled_by_notes_minor) : null,
    // Cancelled by credit notes for its full amount: it no longer counts towards the order (as in
    // order-invoicing), so it reads as credited, not paid, and stays out of the order's payment figures.
    payment_status: invoice.document_status === "posted" && invoice.total_minor > 0 && invoice.credit_noted_minor >= invoice.total_minor
      ? "credited" as const
      : paymentStatusOf({ documentStatus: invoice.document_status, totalMinor: invoice.total_minor, settledMinor: invoice.received_minor + invoice.settled_by_notes_minor, ownNotesMinor: invoice.credited_minor, dueDate: invoice.due_date }),
  }));
}

export type RelatedSalesInvoice = ReturnType<typeof listRelatedSalesInvoices>[number];
