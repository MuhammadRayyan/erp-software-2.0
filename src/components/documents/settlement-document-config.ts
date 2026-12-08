/**
 * Labels and routes that differ between a customer receipt and a supplier
 * payment. Everything else about the two (form, list, header and row actions)
 * is shared and reads from here.
 */
export type SettlementDocumentConfig = {
  direction: "receipt" | "payment";
  /** List path inside the business. */
  basePath: string;
  /** PDF document type. */
  pdfType: "sales-receipt" | "supplier-payment";
  /** Title-case name in buttons and dialogs ("Receipt", "Supplier Payment"). */
  documentType: string;
  /** Short title-case noun for buttons ("Receipt", "Payment"). */
  shortNoun: string;
  /** Lower-case nouns for sentences and lists. */
  noun: string;
  nounPlural: string;
  /** Longer lower-case name for messages ("receipt", "supplier payment"). */
  longNoun: string;
  longNounPlural: string;
  /** Toast after posting. */
  postedMessage: string;
  party: "customer" | "supplier";
  partyPath: "/customers" | "/suppliers";
  /** What a settlement reopens when reversed ("invoices", "purchase invoices", "bill"). */
  settledPlural: string;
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
  postedMessage: "Receipt posted to ledger.",
  party: "customer",
  partyPath: "/customers",
  settledPlural: "invoices",
  settledShort: "invoice",
  storageKey: "sales-receipts",
  exportFilename: "receipts",
  minWidth: "min-w-table-xl",
};

export const SUPPLIER_PAYMENT_CONFIG: SettlementDocumentConfig = {
  direction: "payment",
  basePath: "/purchases/payments",
  pdfType: "supplier-payment",
  documentType: "Supplier Payment",
  shortNoun: "Payment",
  noun: "payment",
  nounPlural: "payments",
  longNoun: "supplier payment",
  longNounPlural: "supplier payments",
  postedMessage: "Supplier payment posted to ledger.",
  party: "supplier",
  partyPath: "/suppliers",
  settledPlural: "purchase invoices",
  settledShort: "bill",
  storageKey: "purchase-payments",
  exportFilename: "supplier-payments",
  minWidth: "min-w-table-2xl",
};
