/**
 * What each refund took from each credit, as a table to select from: a line
 * for every receipt, payment or note a refund pays back, with the refund's own
 * date, number and status. A refund can pay back several credits, so ask here
 * what a credit has left and never read the refund itself for it.
 */
export const REFUND_LINES = {
  customer: `(SELECT l.refund_id AS id, l.credit_note_id, l.receipt_id, l.amount_minor, l.released_carrying_amount_minor, l.realized_fx_amount_minor,
      r.refund_number, r.customer_id, r.date, r.document_status, r.created_at
    FROM customer_refund_lines l INNER JOIN customer_refunds r ON r.id = l.refund_id)`,
  supplier: `(SELECT l.refund_id AS id, l.debit_note_id, l.supplier_payment_id, l.amount_minor, l.released_carrying_amount_minor, l.realized_fx_amount_minor,
      r.refund_number, r.supplier_id, r.date, r.document_status, r.created_at
    FROM supplier_refund_lines l INNER JOIN supplier_refunds r ON r.id = l.refund_id)`,
} as const;
