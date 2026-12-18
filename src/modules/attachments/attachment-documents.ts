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
 */
import type { ModuleKey } from "@/core/permissions/module-access";

export type AttachmentFeatureKey = "sales.attachments" | "purchases.attachments" | "inventory.attachments";

export type AttachmentDocumentDefinition = {
  table: string;
  numberColumn: string;
  /** Module whose view right lists and opens the files, and whose edit right attaches and removes them. */
  module: ModuleKey;
  /** The account feature that switches the Attachments tab on and off. */
  feature: AttachmentFeatureKey;
  /** Sentence-case name in messages and the activity log ("Attached x to sales quote QT-001"). */
  label: string;
  folder: string;
};

export const ATTACHMENT_DOCUMENTS = {
  sales_quote: { table: "sales_quotes", numberColumn: "quote_number", module: "sales", feature: "sales.attachments", label: "sales quote", folder: "sales-quotes" },
  sales_order: { table: "sales_orders", numberColumn: "order_number", module: "sales", feature: "sales.attachments", label: "sales order", folder: "sales-orders" },
  sales_proforma: { table: "sales_proformas", numberColumn: "proforma_number", module: "sales", feature: "sales.attachments", label: "pro forma invoice", folder: "sales-proformas" },
  sales_invoice: { table: "sales_invoices", numberColumn: "invoice_number", module: "sales", feature: "sales.attachments", label: "sales invoice", folder: "sales-invoices" },
  sales_credit_note: { table: "sales_credit_notes", numberColumn: "credit_note_number", module: "sales", feature: "sales.attachments", label: "sales credit note", folder: "sales-credit-notes" },
  receipt: { table: "receipts", numberColumn: "receipt_number", module: "sales", feature: "sales.attachments", label: "receipt", folder: "receipts" },
  purchase_quote: { table: "purchase_quotes", numberColumn: "quote_number", module: "purchases", feature: "purchases.attachments", label: "purchase quote", folder: "purchase-quotes" },
  purchase_order: { table: "purchase_orders", numberColumn: "order_number", module: "purchases", feature: "purchases.attachments", label: "purchase order", folder: "purchase-orders" },
  purchase_proforma: { table: "purchase_proformas", numberColumn: "proforma_number", module: "purchases", feature: "purchases.attachments", label: "supplier pro forma", folder: "purchase-proformas" },
  purchase_invoice: { table: "purchase_invoices", numberColumn: "internal_number", module: "purchases", feature: "purchases.attachments", label: "purchase invoice", folder: "purchase-invoices" },
  debit_note: { table: "debit_notes", numberColumn: "debit_note_number", module: "purchases", feature: "purchases.attachments", label: "debit note", folder: "debit-notes" },
  supplier_payment: { table: "supplier_payments", numberColumn: "payment_number", module: "purchases", feature: "purchases.attachments", label: "supplier payment", folder: "supplier-payments" },
  delivery_note: { table: "delivery_notes", numberColumn: "delivery_number", module: "inventory", feature: "inventory.attachments", label: "delivery note", folder: "delivery-notes" },
  goods_receipt: { table: "goods_receipts", numberColumn: "receipt_number", module: "inventory", feature: "inventory.attachments", label: "goods receipt", folder: "goods-receipts" },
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

/** Per file and per document, so a business's storage grows slowly. */
export const ATTACHMENT_LIMITS = { maxBytes: 10 * 1024 * 1024, perDocument: 10 } as const;
