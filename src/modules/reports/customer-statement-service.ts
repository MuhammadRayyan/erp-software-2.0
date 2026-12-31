import {
  getPartyAging,
  getPartyBaseTotals,
  getPartyStatement,
  type AgingBuckets,
  type PartyStatementConfig,
  type StatementOptions,
} from "./party-statement-service";

export type { StatementOptions, AgingBuckets };

/** A customer's balance is what they owe: invoices and refunds are debits; receipts and credit notes credits. */
const customerStatement: PartyStatementConfig = {
  partyTable: "customers",
  partyColumn: "customer_id",
  statementSql: `
    SELECT i.invoice_date AS date, i.invoice_number AS entry_number,
      'sales_invoice' AS source_type, i.id AS source_id,
      'Sales invoice ' || i.invoice_number AS description, i.reference,
      i.currency_code, i.total_minor AS debit_minor, 0 AS credit_minor,
      i.base_total_minor AS base_debit_minor, 0 AS base_credit_minor,
      0 AS sort_rank, i.created_at AS sort_at
    FROM sales_invoices i
    WHERE i.customer_id = @partyId AND i.document_status = 'posted'
    UNION ALL
    SELECT r.date, r.receipt_number AS entry_number,
      'receipt' AS source_type, r.id AS source_id,
      'Customer receipt ' || r.receipt_number AS description, r.reference,
      r.currency_code, 0 AS debit_minor, r.amount_minor AS credit_minor,
      0 AS base_debit_minor, r.base_amount_minor AS base_credit_minor,
      2 AS sort_rank, r.created_at AS sort_at
    FROM receipts r
    WHERE r.customer_id = @partyId AND r.document_status = 'posted'
    UNION ALL
    SELECT r.date, r.receipt_number, 'receipt', r.id, CASE r.closed_as WHEN 'bank_charge' THEN 'Bank charge' ELSE 'Small difference' END, NULL,
      r.currency_code, 0, r.closed_minor, 0, r.base_closed_minor, 2, r.created_at
    FROM receipts r
    WHERE r.customer_id = @partyId AND r.document_status = 'posted' AND r.closed_minor > 0
    UNION ALL
    SELECT scn.date, scn.credit_note_number AS entry_number,
      'sales_credit_note' AS source_type, scn.id AS source_id,
      'Sales credit note ' || scn.credit_note_number AS description, scn.reference,
      scn.currency_code, 0 AS debit_minor, scn.total_minor AS credit_minor,
      0 AS base_debit_minor, scn.base_total_minor AS base_credit_minor,
      1 AS sort_rank, scn.created_at AS sort_at
    FROM sales_credit_notes scn
    WHERE scn.customer_id = @partyId AND scn.document_status = 'posted'
    UNION ALL
    SELECT cr.date, cr.refund_number AS entry_number,
      'customer_refund' AS source_type, cr.id AS source_id,
      'Customer refund ' || cr.refund_number AS description, cr.reference,
      cr.currency_code, cr.amount_minor AS debit_minor, 0 AS credit_minor,
      cr.released_carrying_amount_minor AS base_debit_minor, 0 AS base_credit_minor,
      3 AS sort_rank, cr.created_at AS sort_at
    FROM customer_refunds cr
    WHERE cr.customer_id = @partyId AND cr.document_status = 'posted'
    -- Same-day entries: documents first, then what settles them, refunds last.
    ORDER BY date, sort_rank, sort_at, entry_number
  `,
  balance: "debit",
  documents: { table: "sales_invoices" },
  payments: { table: "receipts", allocationTable: "receipt_allocations", allocationPaymentColumn: "receipt_id", allocationDocumentColumn: "sales_invoice_id" },
  notes: { table: "sales_credit_notes", dateColumn: "date", allocationTable: "sales_credit_note_allocations", allocationNoteColumn: "credit_note_id", allocationDocumentColumn: "sales_invoice_id" },
  refunds: { table: "customer_refunds" },
};

export function getCustomerStatement(
  businessId: string,
  userId: string,
  customerId: string,
  optionsOrCurrency?: string | StatementOptions,
) {
  return getPartyStatement(businessId, userId, customerStatement, customerId, optionsOrCurrency);
}

export function getCustomerAging(
  businessId: string,
  userId: string,
  customerId: string,
  asOfDate?: string,
  currencyCode?: string,
): AgingBuckets {
  return getPartyAging(businessId, userId, customerStatement, customerId, asOfDate, currencyCode);
}

export function getCustomerAccountingSummary(
  businessId: string,
  userId: string,
  customerId: string,
) {
  const totals = getPartyBaseTotals(businessId, userId, customerStatement, customerId);
  return {
    totalInvoicedMinor: totals.documents,
    totalReceivedMinor: totals.payments,
    totalCreditedMinor: totals.notes,
    totalRefundedMinor: totals.refunds,
    outstandingMinor: totals.outstanding,
  };
}
