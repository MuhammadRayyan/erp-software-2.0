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
import { postReceipt } from "@/modules/accounting/services/receipt-posting-service";
import {
  receiptInputSchema,
  applyReceiptCreditInputSchema,
  type ReceiptInput,
  type ApplyReceiptCreditInput,
} from "./receipt-input";

export const receiptConfig: SettlementConfig = {
  partyType: "customer",
  partyTable: "customers",
  partyIdColumn: "customer_id",
  documentTable: "sales_invoices",
  documentIdColumn: "sales_invoice_id",
  documentNumberColumn: "invoice_number",
  openAmountExpr: `
    SELECT i.total_minor - COALESCE(SUM(
      CASE WHEN r.document_status = 'posted' THEN ra.foreign_amount_allocated ELSE 0 END
    ), 0) - COALESCE((
      SELECT SUM(scna.foreign_amount_allocated)
      FROM sales_credit_note_allocations scna
      INNER JOIN sales_credit_notes scn
        ON scn.id = scna.credit_note_id AND scn.document_status = 'posted'
      WHERE scna.sales_invoice_id = i.id
    ), 0) AS foreign_open_minor,
    i.base_total_minor - COALESCE(SUM(
      CASE WHEN r.document_status = 'posted' THEN ra.base_carrying_amount_released ELSE 0 END
    ), 0) - COALESCE((
      SELECT SUM(scna.base_carrying_amount_released)
      FROM sales_credit_note_allocations scna
      INNER JOIN sales_credit_notes scn
        ON scn.id = scna.credit_note_id AND scn.document_status = 'posted'
      WHERE scna.sales_invoice_id = i.id
    ), 0) AS base_carrying_minor
    FROM sales_invoices i
    LEFT JOIN receipt_allocations ra ON ra.sales_invoice_id = i.id
    LEFT JOIN receipts r ON r.id = ra.receipt_id
    WHERE i.id = ? GROUP BY i.id
  `,
  paymentTable: "receipts",
  paymentNumberColumn: "receipt_number",
  allocationTable: "receipt_allocations",
  allocationPaymentIdColumn: "receipt_id",
  postSettlement: (sqlite, { number, partyId, ...rest }) => postReceipt(sqlite, { ...rest, receiptNumber: number, customerId: partyId }),
};

/** Receipts on the shared settlement commands: sales permissions, receipt approvals and activity wording. */
const receiptDocument: SettlementDocumentDefinition<ReceiptInput> & SettlementCreditDefinition<ApplyReceiptCreditInput> & SettlementListDefinition = {
  engine: allocationEngine(receiptConfig),
  settlement: receiptConfig,
  module: "sales",
  entityType: "receipt",
  partyKey: "customerId",
  recordNoun: "payment receipt",
  draftNoun: "receipt",
  fallbackNumber: "Receipt",
  settledVerb: "settles",
  parseInput: (input) => receiptInputSchema.parse(input),
  parseCreditInput: (input) => {
    const data = applyReceiptCreditInputSchema.parse(input);
    return { paymentId: data.receiptId, documentId: data.invoiceId, amount: data.amount };
  },
  list: {
    tableName: "receipts",
    docAlias: "r",
    numberCol: "receipt_number",
    partyTable: "customers",
    partyAlias: "c",
    partyFk: "customer_id",
    partyNameCol: "customer_name",
  },
};

export function createReceipt(businessId: string, userId: string, input: ReceiptInput) {
  return createSettlementDocument(businessId, userId, receiptDocument, input);
}

export function updateReceipt(businessId: string, userId: string, receiptId: string, input: ReceiptInput) {
  return updateSettlementDocument(businessId, userId, receiptDocument, receiptId, input);
}

export function postPendingReceipt(businessId: string, userId: string, receiptId: string) {
  postPendingSettlementDocument(businessId, userId, receiptDocument, receiptId);
}

export function revertReceiptToDraft(businessId: string, userId: string, receiptId: string) {
  revertSettlementDocumentToDraft(businessId, userId, receiptDocument, receiptId);
}

export function submitOrPostDraftReceipt(
  businessId: string,
  userId: string,
  receiptId: string,
  intent: "post" | "submit_approval" = "post",
) {
  return submitOrPostDraftSettlementDocument(businessId, userId, receiptDocument, receiptId, intent);
}

export function deleteDraftReceipt(businessId: string, userId: string, receiptId: string) {
  deleteDraftSettlementDocument(businessId, userId, receiptDocument, receiptId);
}

export function voidReceipt(businessId: string, userId: string, receiptId: string) {
  voidSettlementDocument(businessId, userId, receiptDocument, receiptId);
}

export function applyReceiptCredit(
  businessId: string,
  userId: string,
  input: ApplyReceiptCreditInput,
) {
  return applySettlementDocumentCredit(businessId, userId, receiptDocument, input);
}

export type ReceiptListFilters = SettlementListFilters;

export type ReceiptListRow = {
  id: string;
  receipt_number: string;
  date: string;
  amount_minor: number;
  base_amount_minor: number;
  currency_code: string;
  currency_minor_unit: number;
  reference: string | null;
  document_status: "draft" | "pending_approval" | "posted" | "void";
  created_at: string;
  customer_id: string;
  customer_name: string;
  bank_account_id: string;
  bank_account_name: string;
};

/**
 * Paginated receipt list result. The rows slice contains just the rows for
 * the requested page; `total` is the filtered count across matching rows.
 */
export type PaginatedReceipts = PaginatedSettlementList<ReceiptListRow>;

/**
 * Paginated list of receipts for the list page with SQL search, status/date
 * filtering, sorting, and DB-wide totals across all matching rows.
 */
export function listReceiptsPaginated(
  businessId: string,
  userId: string,
  filters: ReceiptListFilters & { page?: number; pageSize?: number } = {},
): PaginatedReceipts {
  return listSettlementDocumentsPaginated<ReceiptListRow>(businessId, userId, receiptDocument, filters);
}

export function listReceipts(businessId: string, userId: string, filters?: ReceiptListFilters): ReceiptListRow[] {
  return listSettlementDocuments<ReceiptListRow>(businessId, userId, receiptDocument, filters);
}

type ReceiptDetailRecord = {
  id: string;
  receipt_number: string;
  customer_id: string;
  customer_name: string;
  customer_email: string | null;
  date: string;
  bank_account_id: string;
  bank_account_code: string | null;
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

export function getReceipt(businessId: string, userId: string, receiptId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rawReceipt = sqlite.prepare(`
    SELECT r.*, c.name AS customer_name, c.email AS customer_email,
      COALESCE((SELECT ba.name FROM bank_accounts ba WHERE ba.ledger_account_id = a.id AND ba.is_active = 1 ORDER BY ba.name LIMIT 1), a.name) AS bank_account_name
    FROM receipts r
    INNER JOIN customers c ON c.id = r.customer_id
    INNER JOIN accounts a ON a.id = r.bank_account_id
    WHERE r.id = ?
  `).get(receiptId) as any;
  if (!rawReceipt) return null;
  const allocations = sqlite.prepare(`
    SELECT ra.id, ra.amount_minor, ra.base_carrying_amount_released,
      i.id AS invoice_id, i.invoice_number,
      -- The invoice's subject, else the one on the order or quote it came from.
      COALESCE(NULLIF(i.subject, ''), NULLIF(so.subject, ''), NULLIF(sq.subject, '')) AS invoice_subject
    FROM receipt_allocations ra
    INNER JOIN sales_invoices i ON i.id = ra.sales_invoice_id
    LEFT JOIN sales_orders so ON so.id = i.sales_order_id
    LEFT JOIN sales_quotes sq ON sq.id = COALESCE(i.quote_id, so.sales_quote_id)
    WHERE ra.receipt_id = ?
    ORDER BY i.invoice_number
  `).all(receiptId) as {
    id: string;
    amount_minor: number;
    base_carrying_amount_released: number;
    invoice_id: string;
    invoice_number: string;
    invoice_subject: string | null;
  }[];
  const journals = sqlite.prepare(`
    SELECT id, entry_number, source_type, date
    FROM journal_entries
    WHERE source_id = ? AND source_type IN ('receipt', 'receipt_void')
    ORDER BY CASE source_type WHEN 'receipt' THEN 0 ELSE 1 END
  `).all(receiptId) as {
    id: string;
    entry_number: string;
    source_type: "receipt" | "receipt_void";
    date: string;
  }[];

  const totalAllocatedMinor = allocations.reduce((sum, a) => sum + a.amount_minor, 0);
  const refunded = sqlite.prepare(`
    SELECT COALESCE(SUM(amount_minor), 0) AS total FROM ${REFUND_LINES.customer} WHERE receipt_id = ? AND document_status = 'posted'
  `).get(receiptId) as { total: number };
  const unallocatedAmountMinor = Math.max(0, Number(rawReceipt.amount_minor) - totalAllocatedMinor - refunded.total);

  const receipt: ReceiptDetailRecord = {
    ...rawReceipt,
    bank_account_code: rawReceipt.bank_account_code ?? null,
    total_allocated_minor: totalAllocatedMinor,
    unallocated_amount_minor: unallocatedAmountMinor,
  };

  return { receipt, allocations, journals, amendmentJournals: listAmendmentHistory(sqlite, "receipt", receiptId) };
}

export type CustomerUnallocatedCredit = {
  receiptId: string;
  receiptNumber: string;
  date: string;
  currencyCode: string;
  currencyMinorUnit: number;
  totalAmountMinor: number;
  /** Allocated to invoices plus refunded. */
  allocatedAmountMinor: number;
  unallocatedAmountMinor: number;
  reference: string | null;
  description: string | null;
};

export function getCustomerUnallocatedCredit(
  businessId: string,
  userId: string,
  customerId: string,
): CustomerUnallocatedCredit[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT r.id, r.receipt_number, r.date, r.amount_minor, r.currency_code,
      c.minor_unit AS currency_minor_unit, r.reference, r.description,
      COALESCE((
        SELECT SUM(ra.foreign_amount_allocated)
        FROM receipt_allocations ra
        WHERE ra.receipt_id = r.id
      ), 0) + COALESCE((
        SELECT SUM(cr.amount_minor)
        FROM ${REFUND_LINES.customer} cr
        WHERE cr.receipt_id = r.id AND cr.document_status = 'posted'
      ), 0) AS allocated_minor
    FROM receipts r
    INNER JOIN currencies c ON c.code = r.currency_code
    WHERE r.customer_id = ? AND r.document_status = 'posted'
    ORDER BY r.date ASC, r.created_at ASC, r.rowid ASC
  `).all(customerId) as Array<{
    id: string;
    receipt_number: string;
    date: string;
    amount_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    reference: string | null;
    description: string | null;
    allocated_minor: number;
  }>;

  return rows
    .filter((r) => r.amount_minor > r.allocated_minor)
    .map((r) => ({
      receiptId: r.id,
      receiptNumber: r.receipt_number,
      date: r.date,
      currencyCode: r.currency_code,
      currencyMinorUnit: r.currency_minor_unit,
      totalAmountMinor: r.amount_minor,
      allocatedAmountMinor: r.allocated_minor,
      unallocatedAmountMinor: r.amount_minor - r.allocated_minor,
      reference: r.reference,
      description: r.description,
    }));
}

export function listReceiptsForCustomer(
  businessId: string,
  userId: string,
  customerId: string,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return sqlite.prepare(`
    SELECT r.id, r.receipt_number, r.date, r.amount_minor, r.currency_code,
      cur.minor_unit AS currency_minor_unit, r.reference,
      COALESCE((
        SELECT GROUP_CONCAT(i.invoice_number, ', ')
        FROM receipt_allocations ra
        INNER JOIN sales_invoices i ON i.id = ra.sales_invoice_id
        WHERE ra.receipt_id = r.id
      ), 'Unallocated') AS invoice_number,
      (
        SELECT ra.sales_invoice_id
        FROM receipt_allocations ra
        WHERE ra.receipt_id = r.id
        LIMIT 1
      ) AS invoice_id,
      COALESCE((
        SELECT SUM(ra.foreign_amount_allocated)
        FROM receipt_allocations ra
        WHERE ra.receipt_id = r.id
      ), 0) AS allocated_amount_minor
    FROM receipts r
    INNER JOIN currencies cur ON cur.code = r.currency_code
    WHERE r.customer_id = ? AND r.document_status = 'posted'
    ORDER BY r.date DESC, r.created_at DESC, r.rowid DESC
  `).all(customerId) as Array<{
    id: string;
    receipt_number: string;
    date: string;
    amount_minor: number;
    currency_code: string;
    currency_minor_unit: number;
    reference: string | null;
    invoice_id: string | null;
    invoice_number: string;
    allocated_amount_minor: number;
  }>;
}
