import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import {
  getPartyAging,
  getPartyBaseTotals,
  getPartyStatement,
  type AgingBuckets,
  type PartyStatementConfig,
  type StatementOptions,
} from "./party-statement-service";

export type { StatementOptions, AgingBuckets };

/**
 * A supplier's balance is what is owed to them: bills and refunds received are
 * credits; payments and debit notes debits. A bill goes by the supplier's own
 * invoice number, with ours as the reference.
 */
const supplierStatement: PartyStatementConfig = {
  partyTable: "suppliers",
  partyColumn: "supplier_id",
  statementSql: `
    SELECT pi.invoice_date AS date, pi.internal_number AS entry_number,
      'purchase_invoice' AS source_type, pi.id AS source_id,
      'Purchase invoice ' || ${purchaseDocumentNameSql("pi")} AS description,
      CASE WHEN ${purchaseDocumentNameSql("pi")} = pi.internal_number THEN pi.reference ELSE pi.internal_number END AS reference,
      pi.currency_code, 0 AS debit_minor, pi.total_minor AS credit_minor,
      0 AS base_debit_minor, pi.base_total_minor AS base_credit_minor,
      0 AS sort_rank, pi.created_at AS sort_at
    FROM purchase_invoices pi
    WHERE pi.supplier_id = @partyId AND pi.document_status = 'posted'
    UNION ALL
    SELECT sp.date, sp.payment_number AS entry_number,
      'supplier_payment' AS source_type, sp.id AS source_id,
      'Payment ' || sp.payment_number AS description, sp.reference,
      sp.currency_code, sp.amount_minor AS debit_minor, 0 AS credit_minor,
      sp.base_amount_minor AS base_debit_minor, 0 AS base_credit_minor,
      2 AS sort_rank, sp.created_at AS sort_at
    FROM supplier_payments sp
    WHERE sp.supplier_id = @partyId AND sp.document_status = 'posted'
    UNION ALL
    SELECT sp.date, sp.payment_number, 'supplier_payment', sp.id, 'Small difference', NULL,
      sp.currency_code, sp.closed_minor, 0, sp.base_closed_minor, 0, 2, sp.created_at
    FROM supplier_payments sp
    WHERE sp.supplier_id = @partyId AND sp.document_status = 'posted' AND sp.closed_minor > 0
    UNION ALL
    SELECT dn.debit_note_date AS date, dn.debit_note_number AS entry_number,
      'debit_note' AS source_type, dn.id AS source_id,
      'Debit note ' || dn.debit_note_number AS description,
      CASE WHEN COALESCE(dn.reference, '') IN ('', bill.internal_number) THEN ${purchaseDocumentNameSql("bill")} ELSE dn.reference END AS reference,
      dn.currency_code, dn.total_minor AS debit_minor, 0 AS credit_minor,
      dn.base_total_minor AS base_debit_minor, 0 AS base_credit_minor,
      1 AS sort_rank, dn.created_at AS sort_at
    FROM debit_notes dn LEFT JOIN purchase_invoices bill ON bill.id = dn.purchase_invoice_id
    WHERE dn.supplier_id = @partyId AND dn.document_status = 'posted'
    UNION ALL
    SELECT sr.date, sr.refund_number AS entry_number,
      'supplier_refund' AS source_type, sr.id AS source_id,
      'Supplier refund ' || sr.refund_number AS description, sr.reference,
      sr.currency_code, 0 AS debit_minor, sr.amount_minor AS credit_minor,
      0 AS base_debit_minor, sr.released_carrying_amount_minor AS base_credit_minor,
      3 AS sort_rank, sr.created_at AS sort_at
    FROM supplier_refunds sr
    WHERE sr.supplier_id = @partyId AND sr.document_status = 'posted'
    -- Same-day entries: documents first, then what settles them, refunds last.
    ORDER BY date, sort_rank, sort_at, entry_number
  `,
  balance: "credit",
  documents: { table: "purchase_invoices" },
  payments: { table: "supplier_payments", allocationTable: "supplier_payment_allocations", allocationPaymentColumn: "payment_id", allocationDocumentColumn: "purchase_invoice_id" },
  notes: { table: "debit_notes", dateColumn: "debit_note_date", allocationTable: "debit_note_allocations", allocationNoteColumn: "debit_note_id", allocationDocumentColumn: "purchase_invoice_id" },
  refunds: { table: "supplier_refunds" },
};

export function getSupplierStatement(
  businessId: string,
  userId: string,
  supplierId: string,
  optionsOrCurrency?: string | StatementOptions,
) {
  return getPartyStatement(businessId, userId, supplierStatement, supplierId, optionsOrCurrency);
}

export function getSupplierAging(
  businessId: string,
  userId: string,
  supplierId: string,
  asOfDate?: string,
  currencyCode?: string,
): AgingBuckets {
  return getPartyAging(businessId, userId, supplierStatement, supplierId, asOfDate, currencyCode);
}

export function getSupplierAccountingSummary(businessId: string, userId: string, supplierId: string) {
  const totals = getPartyBaseTotals(businessId, userId, supplierStatement, supplierId);
  return {
    totalPurchasedMinor: totals.documents,
    totalPaidMinor: totals.payments,
    totalDebitedMinor: totals.notes,
    totalRefundedMinor: totals.refunds,
    outstandingMinor: totals.outstanding,
  };
}
