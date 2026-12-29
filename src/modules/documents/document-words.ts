/**
 * The words that stand for amounts on papers, forms and lists: one word for
 * one thing, written here only. Pure, for the browser and the server. A
 * heading typed in a template still wins on the paper.
 */
export const DOCUMENT_WORDS = {
  /** Before the discount on the total, when there is one. */
  beforeDiscount: "Total before discount",
  beforeVat: "Total before VAT",
  vat: "VAT",
  /** What is still to pay. */
  balanceDue: "Balance due",
  unitPrice: "Unit price",
  unitPriceInclVat: "Unit price incl. VAT",
  amount: "Amount",
  amountInclVat: "Amount incl. VAT",
  /** The documents a receipt, payment or credit went to. */
  usedFor: "Used for",
  /** The title of a sales quote on paper. */
  quotation: "QUOTATION",
} as const;

export const totalIn = (currency: string) => `Total in ${currency}`;
export const vatIn = (currency: string) => `VAT in ${currency}`;
