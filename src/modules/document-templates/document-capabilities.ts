/**
 * What each document type with PDF templates can print, in one table
 * (browser-safe). The document variant (document-variant.ts), the bank
 * details (bank-details.ts), the document data (document-data-extractor.ts)
 * and the print-field registry (print-fields.ts) all read it, so a field is
 * offered exactly where it can print. Everything not listed here prints on
 * every type.
 */
export type DocumentCapability =
  /** A number, lines with an amount, totals, notes and a signature: every type but a statement of account. */
  | "document"
  /** The transactions, balances and aging of a statement of account. */
  | "statement"
  /** Earnings beside deductions, net pay, advances and payments. */
  | "payslip"
  /** About an employee: their ID and job under the name, not how to reach them, and no words meant for customers. */
  | "employee"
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
  /** The numbers of the delivery notes on it. */
  | "deliveryNotes"
  /** The numbers of our own quote and order it was made from, beside the customer's. */
  | "ownNumbers"
  /** What was received and the balance due. */
  | "paid"
  /** A revision's revised date. */
  | "revisions"
  /** The reverse-charge statement. */
  | "reverseCharge"
  /** The exchange rate and base-currency amounts of a foreign-currency document. */
  | "foreign"
  /** Line discounts. */
  | "discount"
  /** The total in words. */
  | "amountInWords"
  /** The subject, custom fields, sections and terms. */
  | "content"
  /** Quantity, unit, unit price, project and custom fields per line (a settlement or payslip line is an amount only). */
  | "lineDetails"
  /** A second line under a line's description. */
  | "lineNotes";

const ITEMS = ["document", "content", "lineDetails", "lineNotes"] as const;
const PRICED = [...ITEMS, "secondDate", "tax", "discount", "amountInWords"] as const;
const SETTLEMENT = ["document", "lineNotes", "secondDate", "foreign", "amountInWords"] as const;
const SALES_TAX = ["buyerTrn", "foreign"] as const;

export const DOCUMENT_CAPABILITIES: Record<string, ReadonlySet<DocumentCapability>> = {
  "sales-quote": new Set([...PRICED, ...SALES_TAX, "bankAccount", "revisions"]),
  "sales-order": new Set([...PRICED, ...SALES_TAX, "bankAccount", "revisions"]),
  "sales-proforma": new Set([...PRICED, ...SALES_TAX, "bankAccount", "ownNumbers"]),
  "sales-invoice": new Set([...PRICED, ...SALES_TAX, "bankAccount", "supplyDate", "supplyEmirate", "deliveryNotes", "ownNumbers", "paid", "reverseCharge"]),
  "sales-credit-note": new Set([...PRICED, ...SALES_TAX, "supplyDate", "supplyEmirate", "reverseCharge"]),
  "delivery-note": new Set([...ITEMS, "ownNumbers"]),
  "sales-receipt": new Set(SETTLEMENT),
  "purchase-quote": new Set([...PRICED, "foreign", "revisions", "reverseCharge"]),
  "purchase-order": new Set([...PRICED, "foreign", "revisions", "reverseCharge"]),
  "purchase-proforma": new Set([...PRICED, "foreign", "reverseCharge"]),
  "purchase-invoice": new Set([...PRICED, "foreign", "supplyDate", "reverseCharge"]),
  "debit-note": new Set([...PRICED, "foreign", "supplyDate", "reverseCharge"]),
  "goods-receipt": new Set(ITEMS),
  "supplier-payment": new Set(SETTLEMENT),
  payslip: new Set(["document", "employee", "payslip", "secondDate", "amountInWords"]),
  "employee-advance": new Set(["document", "employee", "secondDate", "amountInWords"]),
  "customer-statement": new Set(["statement", "buyerTrn", "bankAccount"]),
  "supplier-statement": new Set(["statement", "buyerTrn"]),
};

/** Older names of a type in PDF links (/documents/receipt/…): the type everything is stored and printed under. */
const TYPE_ALIASES: Record<string, string> = { receipt: "sales-receipt", "purchase-payment": "supplier-payment", payment: "supplier-payment" };
export const canonicalDocumentType = (documentType: string): string => (Object.hasOwn(TYPE_ALIASES, documentType) ? TYPE_ALIASES[documentType] : documentType);

/**
 * Documents that print with another type's templates, wording and fields, so
 * that nobody has a second design to look after: money going out prints as a
 * payment, money coming in as a receipt.
 */
const PRINTS_AS: Record<string, string> = {
  "customer-refund": "supplier-payment",
  "supplier-refund": "sales-receipt",
  "money-out": "supplier-payment",
  "money-in": "sales-receipt",
};
/** The type whose templates a document prints with: its own, for all but the ones above. */
export const templateTypeOf = (documentType: string): string => (Object.hasOwn(PRINTS_AS, documentType) ? PRINTS_AS[documentType] : documentType);

/** Whether a document type with templates can print something (unknown types: false). */
export const canPrint = (documentType: string, capability: DocumentCapability) => DOCUMENT_CAPABILITIES[templateTypeOf(documentType)]?.has(capability) ?? false;

/** The document types with templates that can print something. */
export const typesThatPrint = (capability: DocumentCapability): string[] => Object.keys(DOCUMENT_CAPABILITIES).filter((type) => canPrint(type, capability));

const PURCHASE_TYPES = new Set(["supplier-refund", "purchase-quote", "purchase-order", "purchase-proforma", "purchase-invoice", "debit-note", "goods-receipt", "supplier-payment", "supplier-statement"]);
/** The documents of buying: there we are the customer. */
export const isPurchase = (documentType: string | null | undefined) => Boolean(documentType && PURCHASE_TYPES.has(documentType));
