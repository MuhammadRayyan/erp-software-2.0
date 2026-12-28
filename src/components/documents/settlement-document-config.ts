/** What the page of a receipt, payment or refund says and links to. */
export type SettlementViewConfig = {
  /** Its pages inside the business. */
  basePath: string;
  /** PDF document type. */
  pdfType: "sales-receipt" | "supplier-payment" | "customer-refund" | "supplier-refund";
  /** Title-case name in buttons and dialogs ("Receipt", "Supplier Payment"). */
  documentType: string;
  /** Short title-case noun for buttons ("Receipt", "Payment"). */
  shortNoun: string;
  /** Lower-case nouns for sentences and lists. */
  noun: string;
  /** Longer lower-case name for messages ("receipt", "supplier payment"). */
  longNoun: string;
  /** Toast after posting. */
  postedMessage: string;
  /** What voiding does to the documents it settles or pays back; their numbers follow. */
  voidEffect: string;
};

/**
 * Labels and routes that differ between a customer receipt and a supplier
 * payment. Everything else about the two (form, list, header and row actions)
 * is shared and reads from here.
 */
export type SettlementDocumentConfig = SettlementViewConfig & {
  direction: "receipt" | "payment";
  nounPlural: string;
  longNounPlural: string;
  party: "customer" | "supplier";
  partyPath: "/customers" | "/suppliers";
  /** What a settlement reopens when reversed. */
  settledShort: string;
  storageKey: string;
  exportFilename: string;
  minWidth: string;
};

export const RECEIPT_CONFIG: SettlementDocumentConfig = {
  direction: "receipt",
  basePath: "/sales/receipts",
  pdfType: "sales-receipt",
  documentType: "Receipt",
  shortNoun: "Receipt",
  noun: "receipt",
  nounPlural: "receipts",
  longNoun: "receipt",
  longNounPlural: "receipts",
  postedMessage: "Receipt posted",
  party: "customer",
  partyPath: "/customers",
  voidEffect: "These invoices open again",
  settledShort: "invoice",
  storageKey: "sales-receipts",
  exportFilename: "receipts",
  minWidth: "min-w-table-xl",
};

export const SUPPLIER_PAYMENT_CONFIG: SettlementDocumentConfig = {
  direction: "payment",
  basePath: "/purchases/payments",
  pdfType: "supplier-payment",
  documentType: "Payment",
  shortNoun: "Payment",
  noun: "payment",
  nounPlural: "payments",
  longNoun: "payment",
  longNounPlural: "payments",
  postedMessage: "Payment posted",
  party: "supplier",
  partyPath: "/suppliers",
  voidEffect: "These purchase invoices open again",
  settledShort: "bill",
  storageKey: "purchase-payments",
  exportFilename: "supplier-payments",
  minWidth: "min-w-table-2xl",
};

const REFUND = {
  documentType: "Refund",
  shortNoun: "Refund",
  noun: "refund",
  longNoun: "refund",
  postedMessage: "Refund posted",
  voidEffect: "The credit comes back on",
};

export const REFUND_CONFIG: Record<"customer" | "supplier", SettlementViewConfig> = {
  customer: { ...REFUND, basePath: "/sales/refunds", pdfType: "customer-refund" },
  supplier: { ...REFUND, basePath: "/purchases/refunds", pdfType: "supplier-refund" },
};
