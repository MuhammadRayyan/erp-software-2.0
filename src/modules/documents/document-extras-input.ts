import { z } from "zod";

/**
 * Optional parts of a document form saved next to the document itself (client
 * safe; see document-extras.ts for saving). Absent fields leave what the
 * document already has, so saves from other paths (conversions, imports, API)
 * do not clear them.
 */
export const documentHeaderCustomFieldsShape = {
  /** Header custom field values keyed by definition id. */
  customFields: z.record(z.string(), z.string().max(5000)).optional(),
};

export type DocumentExtras = {
  customFields?: Record<string, string>;
};

/** Custom-field entity holding each document type's header fields. */
export const HEADER_CUSTOM_FIELD_ENTITY = {
  "sales-invoice": "sales_invoice",
  "sales-quote": "sales_quote",
  "sales-order": "sales_order",
  "sales-credit-note": "sales_credit_note",
  "purchase-quote": "purchase_quote",
  "purchase-order": "purchase_order",
  "purchase-invoice": "purchase_invoice",
  "debit-note": "debit_note",
  "sales-proforma": "sales_proforma",
  "purchase-proforma": "purchase_proforma",
  "delivery-note": "delivery_note",
  "goods-receipt": "goods_receipt",
  "sales-receipt": "receipt",
  "supplier-payment": "supplier_payment",
} as const;

/** Header custom fields of a document form (from getDocumentFormExtras). */
export type DocumentFormExtras = {
  customFields: { id: string; name: string; fieldType: "text" | "number" | "date" | "select" | "checkbox"; selectOptions: string[]; isRequired: boolean }[];
  customFieldValues: Record<string, string>;
};
