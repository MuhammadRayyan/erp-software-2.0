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
  /** What a pro forma asks for: nothing is owed on it yet. */
  amountDue: "Amount due",
  /** Money that came in for an invoice, and credit used on it. */
  received: "Received",
  credited: "Credited",
  /** On an invoice for goods of which an earlier one asked for a part. */
  alreadyInvoiced: "Less: already invoiced",
  unitPrice: "Unit price",
  unitPriceInclVat: "Unit price incl. VAT",
  amount: "Amount",
  amountInclVat: "Amount incl. VAT",
  /** The documents a receipt, payment or credit went to. */
  usedFor: "Used for",
  /** The other way round, on the invoice: the receipts, payments and credit that settle it. */
  paidWith: "Paid with",
  /** Money of a customer or supplier that settles nothing yet: on a receipt, payment, note, their page and the ageing. */
  unused: "Unused",
  /** Puts unused money on an invoice, from its receipt, payment or note … */
  useOnInvoice: "Use on an invoice",
  /** … and from the invoice itself. */
  useHere: "Use it here",
  /** What of a receipt or payment goes to one invoice. */
  forThisInvoice: "For this invoice",
  /** What a customer or supplier owes, or is owed, in all. */
  owesYou: "Owes you",
  youOwe: "You owe",
  /** The title of a sales quote on paper. */
  quotation: "QUOTATION",
} as const;

/**
 * Convert: one word for making the next document from this one, on its page and
 * in its row's menu. It always opens the next one's form, filled in with what
 * is left; nothing is stored before Save, and Cancel leads back.
 */
export const CONVERT = "Convert";
export const convertTo = (noun: string) => `${CONVERT} to ${noun}`;

export const totalIn = (currency: string) => `Total in ${currency}`;
export const vatIn = (currency: string) => `VAT in ${currency}`;
