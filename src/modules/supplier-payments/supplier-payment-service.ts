import { type SettlementConfig } from "@/modules/settlement/settlement-service";
import { REFUND_LINES } from "@/modules/settlement/refund-sql";
import { allocationEngine } from "@/modules/settlement/settlement-engine";
import {
  applySettlementDocumentCredit,
  createSettlementDocument,
  deleteDraftSettlementDocument,
  listSettlementDocuments,
  listSettlementDocumentsPaginated,
  postPendingSettlementDocument,
  revertSettlementDocumentToDraft,
  submitOrPostDraftSettlementDocument,
  updateSettlementDocument,
  voidSettlementDocument,
  type PaginatedSettlementList,
  type SettlementCreditDefinition,
  type SettlementDocumentDefinition,
  type SettlementListDefinition,
  type SettlementListFilters,
} from "@/modules/settlement/settlement-document-service";
import { getBusinessDb } from "@/core/db/business";
import { listAmendmentHistory } from "@/modules/accounting/services/posting-amendment-service";
import { postSupplierPayment } from "@/modules/accounting/services/supplier-payment-posting-service";
import { supplierPaymentInputSchema, type SupplierPaymentInput, type ApplySupplierPaymentCreditInput } from "./supplier-payment-input";

export const supplierPaymentConfig: SettlementConfig = {
  partyType: "supplier",
  partyTable: "suppliers",
  partyIdColumn: "supplier_id",
  documentTable: "purchase_invoices",
  documentIdColumn: "purchase_invoice_id",
  documentNumberColumn: "internal_number",
  openAmountExpr: `
    SELECT pi.total_minor - COALESCE(SUM(
      CASE WHEN sp.document_status = 'posted' THEN spa.foreign_amount_allocated ELSE 0 END
    ), 0) - COALESCE((
      SELECT SUM(dna.amount_minor)
      FROM debit_note_allocations dna
      INNER JOIN debit_notes dn ON dn.id = dna.debit_note_id AND dn.document_status = 'posted'
      WHERE dna.purchase_invoice_id = pi.id
    ), 0) AS foreign_open_minor,
    pi.base_total_minor - COALESCE(SUM(
      CASE WHEN sp.document_status = 'posted' THEN spa.base_carrying_amount_released ELSE 0 END
    ), 0) - COALESCE((
      SELECT SUM(dna.base_carrying_amount_released)
      FROM debit_note_allocations dna
      INNER JOIN debit_notes dn ON dn.id = dna.debit_note_id AND dn.document_status = 'posted'
      WHERE dna.purchase_invoice_id = pi.id
    ), 0) AS base_carrying_minor
    FROM purchase_invoices pi
    LEFT JOIN supplier_payment_allocations spa ON spa.purchase_invoice_id = pi.id
    LEFT JOIN supplier_payments sp ON sp.id = spa.payment_id
    WHERE pi.id = ? GROUP BY pi.id
  `,
  paymentTable: "supplier_payments",
  paymentNumberColumn: "payment_number",
  allocationTable: "supplier_payment_allocations",
  allocationPaymentIdColumn: "payment_id",
  postSettlement: (sqlite, { number, partyId, ...rest }) => postSupplierPayment(sqlite, { ...rest, paymentNumber: number, supplierId: partyId }),
};

/** Supplier payments on the shared settlement commands: purchases permissions, payment approvals and activity wording. */
const supplierPaymentDocument: SettlementDocumentDefinition<SupplierPaymentInput> & SettlementCreditDefinition<ApplySupplierPaymentCreditInput> & SettlementListDefinition = {
  engine: allocationEngine(supplierPaymentConfig),
  settlement: supplierPaymentConfig,
  module: "purchases",
  entityType: "supplier_payment",
  partyKey: "supplierId",
  recordNoun: "payment",
  draftNoun: "payment",
  fallbackNumber: "Payment",
  settledVerb: "settles",
  parseInput: (input) => {
    const data = supplierPaymentInputSchema.parse(input);
    // A single bill may come as `purchaseInvoiceId` (Record Payment sheet) or `invoiceId`.
    const effectiveInvoiceId = data.purchaseInvoiceId || data.invoiceId;
    const allocations = data.allocations && data.allocations.length > 0
      ? data.allocations
      : effectiveInvoiceId
      ? [{ invoiceId: effectiveInvoiceId, amount: data.amount }]
      : [];
    return { ...data, allocations };
  },
  // Not schema-validated (callers pass typed input), as before the commands were shared.
  parseCreditInput: (data) => ({ paymentId: data.paymentId, documentId: data.invoiceId, amount: data.amount }),
  list: {
    tableName: "supplier_payments",
    docAlias: "sp",
    numberCol: "payment_number",
    partyTable: "suppliers",
    partyAlias: "s",
    partyFk: "supplier_id",
    partyNameCol: "supplier_name",
  },
};

export function createSupplierPayment(businessId: string, userId: string, input: SupplierPaymentInput) {
  return createSettlementDocument(businessId, userId, supplierPaymentDocument, input);
}

export function updateSupplierPayment(businessId: string, userId: string, paymentId: string, input: SupplierPaymentInput) {
  return updateSettlementDocument(businessId, userId, supplierPaymentDocument, paymentId, input);
}

export function postPendingSupplierPayment(businessId: string, userId: string, paymentId: string) {
  postPendingSettlementDocument(businessId, userId, supplierPaymentDocument, paymentId);
}

export function revertSupplierPaymentToDraft(businessId: string, userId: string, paymentId: string) {
  revertSettlementDocumentToDraft(businessId, userId, supplierPaymentDocument, paymentId);
}

export function submitOrPostDraftSupplierPayment(
  businessId: string,
  userId: string,
  paymentId: string,
  intent: "post" | "submit_approval" = "post",
) {
  return submitOrPostDraftSettlementDocument(businessId, userId, supplierPaymentDocument, paymentId, intent);
}

export function deleteDraftSupplierPayment(businessId: string, userId: string, paymentId: string) {
  deleteDraftSettlementDocument(businessId, userId, supplierPaymentDocument, paymentId);
}

export function voidSupplierPayment(businessId: string, userId: string, paymentId: string) {
  voidSettlementDocument(businessId, userId, supplierPaymentDocument, paymentId);
}

export function applySupplierPaymentCredit(
  businessId: string,
  userId: string,
  data: ApplySupplierPaymentCreditInput,
) {
  return applySettlementDocumentCredit(businessId, userId, supplierPaymentDocument, data);
}

export type SupplierPaymentListFilters = SettlementListFilters;

export type SupplierPaymentListRow = {
  id: string;
  payment_number: string;
  date: string;
  amount_minor: number;
  base_amount_minor: number;
  currency_code: string;
  currency_minor_unit: number;
  reference: string | null;
  document_status: "draft" | "pending_approval" | "posted" | "void";
  created_at: string;
  supplier_id: string;
  supplier_name: string;
  bank_account_id: string;
  bank_account_name: string;
};

/**
 * Paginated supplier-payment list result. The rows slice contains just the
 * rows for the requested page; `total` is the filtered count across matching rows.
 */
export type PaginatedSupplierPayments = PaginatedSettlementList<SupplierPaymentListRow>;

/**
 * Paginated list of supplier payments with SQL search, status/date filtering,
 * sorting, and DB-wide totals across all matching rows.
 */
export function listSupplierPaymentsPaginated(
  businessId: string,
  userId: string,
  filters: SupplierPaymentListFilters & { page?: number; pageSize?: number } = {},
): PaginatedSupplierPayments {
  return listSettlementDocumentsPaginated<SupplierPaymentListRow>(businessId, userId, supplierPaymentDocument, filters);
}

export function listAllSupplierPayments(businessId: string, userId: string, filters?: SupplierPaymentListFilters): SupplierPaymentListRow[] {
  return listSettlementDocuments<SupplierPaymentListRow>(businessId, userId, supplierPaymentDocument, filters);
}

type SupplierPaymentDetailRecord = {
  id: string;
  payment_number: string;
  supplier_id: string;
  supplier_name: string;
  supplier_email: string | null;
  date: string;
  bank_account_id: string;
  bank_account_name: string;
  amount_minor: number;
  currency_code: string;
  exchange_rate_to_base: string;
  exchange_rate_date: string;
  exchange_rate_source: string;
  base_amount_minor: number;
  released_carrying_amount_minor: number;
  realized_fx_amount_minor: number;
  reference: string | null;
  description: string | null;
  document_status: "draft" | "pending_approval" | "posted" | "void";
  created_by: string;
  created_at: string;
  posted_at: string | null;
  voided_at: string | null;
  total_allocated_minor: number;
  unallocated_amount_minor: number;
};

export function getSupplierPayment(
  businessId: string,
  userId: string,
  paymentId: string,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const payment = sqlite.prepare(`
    SELECT sp.*, s.name AS supplier_name, s.email AS supplier_email,
      COALESCE((SELECT ba.name FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_active = 1 ORDER BY ba.name LIMIT 1), a.name) AS bank_account_name
    FROM supplier_payments sp
    INNER JOIN suppliers s ON s.id = sp.supplier_id
    INNER JOIN accounts a ON a.id = sp.bank_account_id
    WHERE sp.id = ?
  `).get(paymentId) as any;
  if (!payment) return null;
  const allocations = sqlite.prepare(`
    SELECT spa.id, spa.amount_minor, spa.base_carrying_amount_released,
      pi.id AS invoice_id, pi.internal_number, pi.supplier_invoice_number,
      -- The bill's subject, else the one on the purchase order it came from (as receipts do).
      COALESCE(NULLIF(pi.subject, ''), NULLIF(po.subject, '')) AS invoice_subject
    FROM supplier_payment_allocations spa
    INNER JOIN purchase_invoices pi ON pi.id = spa.purchase_invoice_id
    LEFT JOIN purchase_orders po ON po.id = pi.purchase_order_id
    WHERE spa.payment_id = ?
    ORDER BY pi.internal_number
  `).all(paymentId) as {
    id: string;
    amount_minor: number;
    base_carrying_amount_released: number;
    invoice_id: string;
    internal_number: string;
    supplier_invoice_number: string;
    invoice_subject: string | null;
  }[];
  const journals = sqlite.prepare(`
    SELECT id, entry_number, source_type, date
    FROM journal_entries
    WHERE source_id = ? AND source_type IN ('supplier_payment', 'supplier_payment_void')
    ORDER BY CASE source_type WHEN 'supplier_payment' THEN 0 ELSE 1 END
  `).all(paymentId) as {
    id: string;
    entry_number: string;
    source_type: "supplier_payment" | "supplier_payment_void";
    date: string;
  }[];

  const totalAllocatedMinor = allocations.reduce((sum, a) => sum + a.amount_minor, 0);
  const refunded = sqlite.prepare(`
    SELECT COALESCE(SUM(amount_minor), 0) AS total FROM ${REFUND_LINES.supplier} WHERE supplier_payment_id = ? AND document_status = 'posted'
  `).get(paymentId) as { total: number };
  const unallocatedAmountMinor = Math.max(0, Number(payment.amount_minor) - totalAllocatedMinor - refunded.total);

  const detailRecord: SupplierPaymentDetailRecord = {
    ...payment,
    total_allocated_minor: totalAllocatedMinor,
    unallocated_amount_minor: unallocatedAmountMinor,
  };

  return { payment: detailRecord, allocations, journals, amendmentJournals: listAmendmentHistory(sqlite, "supplier_payment", paymentId) };
}

export type SupplierUnallocatedPrepayment = {
  paymentId: string;
  paymentNumber: string;
  date: string;
  currencyCode: string;
  unallocatedAmountMinor: number;
};

export function getSupplierUnallocatedCredit(
  businessId: string,
  userId: string,
  supplierId: string,
): SupplierUnallocatedPrepayment[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT
      sp.id AS payment_id,
      sp.payment_number,
      sp.date,
      sp.currency_code,
      sp.amount_minor,
      COALESCE((
        SELECT SUM(spa.foreign_amount_allocated)
        FROM supplier_payment_allocations spa
        WHERE spa.payment_id = sp.id
      ), 0) + COALESCE((
        SELECT SUM(sr.amount_minor)
        FROM ${REFUND_LINES.supplier} sr
        WHERE sr.supplier_payment_id = sp.id AND sr.document_status = 'posted'
      ), 0) AS total_allocated_minor
    FROM supplier_payments sp
    WHERE sp.supplier_id = ? AND sp.document_status = 'posted'
    ORDER BY sp.date ASC, sp.created_at ASC, sp.rowid ASC
  `).all(supplierId) as Array<{
    payment_id: string;
    payment_number: string;
    date: string;
    currency_code: string;
    amount_minor: number;
    total_allocated_minor: number;
  }>;

  return rows
    .map((r) => ({
      paymentId: r.payment_id,
      paymentNumber: r.payment_number,
      date: r.date,
      currencyCode: r.currency_code,
      unallocatedAmountMinor: Math.max(0, r.amount_minor - r.total_allocated_minor),
    }))
    .filter((r) => r.unallocatedAmountMinor > 0);
}

export function listSupplierPayments(
  businessId: string,
  userId: string,
  supplierId: string,
) {
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT sp.id, sp.payment_number, sp.date, sp.amount_minor, sp.currency_code,
      cur.minor_unit AS currency_minor_unit, sp.reference,
      COALESCE((
        SELECT group_concat(pi.internal_number, ', ')
        FROM supplier_payment_allocations spa
        INNER JOIN purchase_invoices pi ON pi.id = spa.purchase_invoice_id
        WHERE spa.payment_id = sp.id
      ), 'Unallocated') AS internal_number,
      (
        SELECT spa.purchase_invoice_id
        FROM supplier_payment_allocations spa
        WHERE spa.payment_id = sp.id
        LIMIT 1
      ) AS invoice_id,
      COALESCE((
        SELECT SUM(spa.foreign_amount_allocated)
        FROM supplier_payment_allocations spa
        WHERE spa.payment_id = sp.id
      ), 0) AS allocated_amount_minor
    FROM supplier_payments sp
    INNER JOIN currencies cur ON cur.code = sp.currency_code
    WHERE sp.supplier_id = ? AND sp.document_status = 'posted'
    ORDER BY sp.date DESC, sp.created_at DESC, sp.rowid DESC
  `).all(supplierId) as Array<{
    id: string;
    payment_number: string;
    date: string;
    amount_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    reference: string | null;
    invoice_id: string | null;
    internal_number: string;
    allocated_amount_minor: number;
  }>;
}
