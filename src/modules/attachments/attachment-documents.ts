/**
 * The documents that can carry attachments (pure and client-safe).
 *
 * The key is what `document_attachments.document_type` stores, and also the
 * document's activity-log entity type. URLs use it with hyphens
 * (`/documents/sales-quote/<id>/attachments`), like the PDF and email routes.
 *
 * Each document's files sit under the business's attachments folder in
 * `documents/<folder>/<documentId>/<attachmentId>` (purchase invoices keep the
 * folder they have had since v72).
 *
 * Quotes and orders have revisions: their files belong to the whole family,
 * stored against its first revision (`rootColumn`, or the id itself on the
 * first revision), so every revision lists the same files and none is copied.
 */
import type { PermissionScope } from "@/core/permissions/module-access";

export type AttachmentFeatureKey = "sales.attachments" | "purchases.attachments" | "inventory.attachments" | "accounting.attachments" | "payroll.attachments";

export type AttachmentDocumentDefinition = {
  table: string;
  numberColumn: string;
  /** Module whose view right lists and opens the files, and whose edit right attaches and removes them. */
  module: PermissionScope;
  /** The account feature that switches the Attachments tab on and off. */
  feature: AttachmentFeatureKey;
  /** Sentence-case name in messages and the activity log ("Attached x to sales quote QT-001"). */
  label: string;
  folder: string;
  /** For documents with revisions: the column naming the family's first revision, which owns the files. */
  rootColumn?: string;
};

export const ATTACHMENT_DOCUMENTS = {
  sales_quote: { table: "sales_quotes", numberColumn: "quote_number", module: "sales", feature: "sales.attachments", label: "sales quote", folder: "sales-quotes", rootColumn: "root_quote_id" },
  sales_order: { table: "sales_orders", numberColumn: "order_number", module: "sales", feature: "sales.attachments", label: "sales order", folder: "sales-orders", rootColumn: "root_order_id" },
  sales_proforma: { table: "sales_proformas", numberColumn: "proforma_number", module: "sales", feature: "sales.attachments", label: "pro forma invoice", folder: "sales-proformas" },
  sales_invoice: { table: "sales_invoices", numberColumn: "invoice_number", module: "sales", feature: "sales.attachments", label: "sales invoice", folder: "sales-invoices" },
  sales_credit_note: { table: "sales_credit_notes", numberColumn: "credit_note_number", module: "sales", feature: "sales.attachments", label: "sales credit note", folder: "sales-credit-notes" },
  receipt: { table: "receipts", numberColumn: "receipt_number", module: "sales", feature: "sales.attachments", label: "receipt", folder: "receipts" },
  customer_refund: { table: "customer_refunds", numberColumn: "refund_number", module: "sales", feature: "sales.attachments", label: "customer refund", folder: "customer-refunds" },
  purchase_quote: { table: "purchase_quotes", numberColumn: "quote_number", module: "purchases", feature: "purchases.attachments", label: "purchase quote", folder: "purchase-quotes", rootColumn: "root_quote_id" },
  purchase_order: { table: "purchase_orders", numberColumn: "order_number", module: "purchases", feature: "purchases.attachments", label: "purchase order", folder: "purchase-orders", rootColumn: "root_order_id" },
  purchase_proforma: { table: "purchase_proformas", numberColumn: "proforma_number", module: "purchases", feature: "purchases.attachments", label: "supplier pro forma", folder: "purchase-proformas" },
  purchase_invoice: { table: "purchase_invoices", numberColumn: "internal_number", module: "purchases", feature: "purchases.attachments", label: "purchase invoice", folder: "purchase-invoices" },
  debit_note: { table: "debit_notes", numberColumn: "debit_note_number", module: "purchases", feature: "purchases.attachments", label: "debit note", folder: "debit-notes" },
  supplier_payment: { table: "supplier_payments", numberColumn: "payment_number", module: "purchases", feature: "purchases.attachments", label: "payment", folder: "supplier-payments" },
  supplier_refund: { table: "supplier_refunds", numberColumn: "refund_number", module: "purchases", feature: "purchases.attachments", label: "supplier refund", folder: "supplier-refunds" },
  delivery_note: { table: "delivery_notes", numberColumn: "delivery_number", module: "delivery-notes", feature: "sales.attachments", label: "delivery note", folder: "delivery-notes" },
  goods_receipt: { table: "goods_receipts", numberColumn: "receipt_number", module: "goods-receipts", feature: "purchases.attachments", label: "goods receipt", folder: "goods-receipts" },
  manual_journal: { table: "manual_journals", numberColumn: "journal_number", module: "accounting", feature: "accounting.attachments", label: "journal entry", folder: "manual-journals" },
  bank_transaction: { table: "bank_transactions", numberColumn: "transaction_number", module: "banking", feature: "accounting.attachments", label: "bank transaction", folder: "bank-transactions" },
  bank_transfer: { table: "bank_transfers", numberColumn: "transfer_number", module: "banking", feature: "accounting.attachments", label: "bank transfer", folder: "bank-transfers" },
  employee: { table: "employees", numberColumn: "name", module: "payroll", feature: "payroll.attachments", label: "employee", folder: "employees" },
  payslip: { table: "payslips", numberColumn: "payslip_number", module: "payroll", feature: "payroll.attachments", label: "payslip", folder: "payslips" },
  employee_advance: { table: "employee_advances", numberColumn: "advance_number", module: "payroll", feature: "payroll.attachments", label: "advance", folder: "employee-advances" },
  salary_payment: { table: "salary_payments", numberColumn: "payment_number", module: "payroll", feature: "payroll.attachments", label: "salary payment", folder: "salary-payments" },
} as const satisfies Record<string, AttachmentDocumentDefinition>;

export type AttachmentDocumentType = keyof typeof ATTACHMENT_DOCUMENTS;

export const attachmentDocumentTypes = Object.keys(ATTACHMENT_DOCUMENTS) as AttachmentDocumentType[];

export function isAttachmentDocumentType(value: unknown): value is AttachmentDocumentType {
  return typeof value === "string" && Object.hasOwn(ATTACHMENT_DOCUMENTS, value);
}

export function attachmentDocument(documentType: AttachmentDocumentType): AttachmentDocumentDefinition {
  return ATTACHMENT_DOCUMENTS[documentType];
}

/** "sales_quote" → "sales-quote", the form used in URLs. */
export function attachmentUrlType(documentType: AttachmentDocumentType) {
  return documentType.replace(/_/g, "-");
}

/** A URL's document type ("sales-quote"), or null when it can't carry attachments. */
export function attachmentDocumentTypeFromUrl(value: string): AttachmentDocumentType | null {
  const key = value.replace(/-/g, "_");
  return isAttachmentDocumentType(key) ? key : null;
}

/** Per file and per document (a revised document's family counts as one), so a business's storage grows slowly. */
export const ATTACHMENT_LIMITS = { maxBytes: 10 * 1024 * 1024, perDocument: 10, nameLength: 120 } as const;
