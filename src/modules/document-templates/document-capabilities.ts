/**
 * What each document type with PDF templates can print, in one table
 * (browser-safe). The document variant (document-variant.ts), the bank
 * details (bank-details.ts), the document data (document-data-extractor.ts)
 * and the print-field registry (print-fields.ts) all read it, so a field is
 * offered exactly where it can print. Everything not listed here prints on
 * every type (unit price, amount and totals included: delivery notes and
 * goods receipts print their value).
 */
export type DocumentCapability =
  /** The second date line: due date, valid until, delivery date, the invoice a note corrects. */
  | "secondDate"
  /** VAT per line and in the totals. */
  | "tax"
  /** The customer's TRN. */
  | "buyerTrn"
  /** The bank account from Banking → Accounts. */
  | "bankAccount"
  /** The date of supply (sales) or tax date (purchases) when it differs from the date. */
  | "supplyDate"
  /** The emirate of supply (what the VAT return reports it under). */
  | "supplyEmirate"
  /** A revision's revised date. */
  | "revisions"
  /** The reverse-charge statement. */
  | "reverseCharge"
  /** The exchange rate and base-currency amounts of a foreign-currency document. */
  | "foreign"
  /** Line discounts. */
  | "discount"
  /** The total in words. */
  | "amountInWords";

const PRICED = ["secondDate", "tax", "discount", "amountInWords"] as const;
const SALES_TAX = ["buyerTrn", "foreign"] as const;

export const DOCUMENT_CAPABILITIES: Record<string, ReadonlySet<DocumentCapability>> = {
  "sales-quote": new Set([...PRICED, ...SALES_TAX, "bankAccount", "revisions"]),
  "sales-order": new Set([...PRICED, ...SALES_TAX, "bankAccount", "revisions"]),
  "sales-proforma": new Set([...PRICED, ...SALES_TAX, "bankAccount"]),
  "sales-invoice": new Set([...PRICED, ...SALES_TAX, "bankAccount", "supplyDate", "supplyEmirate", "reverseCharge"]),
  "sales-credit-note": new Set([...PRICED, ...SALES_TAX, "supplyDate", "supplyEmirate", "reverseCharge"]),
  "delivery-note": new Set([]),
  "purchase-quote": new Set([...PRICED, "foreign", "revisions"]),
  "purchase-order": new Set([...PRICED, "foreign", "revisions"]),
  "purchase-proforma": new Set([...PRICED, "foreign"]),
  "purchase-invoice": new Set([...PRICED, "foreign", "supplyDate"]),
  "debit-note": new Set([...PRICED, "foreign", "supplyDate"]),
  "goods-receipt": new Set([]),
};

/** Whether a document type with templates can print something (types without templates: false). */
export const canPrint = (documentType: string, capability: DocumentCapability) => DOCUMENT_CAPABILITIES[documentType]?.has(capability) ?? false;

/** The document types with templates that can print something. */
export const typesThatPrint = (capability: DocumentCapability): string[] => Object.keys(DOCUMENT_CAPABILITIES).filter((type) => canPrint(type, capability));
