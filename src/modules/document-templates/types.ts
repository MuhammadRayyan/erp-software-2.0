import type { RichDoc } from "@/modules/document-sections/rich-text";
import type { ContentSection, DocumentTermsSection } from "@/modules/document-sections/sections";

interface DocumentTemplateLine {
  description: string;
  /** The description with its formatting (lists, bold…), printed in its place. */
  descriptionRich?: RichDoc;
  /** A second, smaller line under the description (e.g. the invoice's subject on a receipt). */
  note?: string;
  quantity: string;
  /** Unit of measure code (e.g. pcs, hrs), shown after the quantity. */
  unit?: string;
  unitPrice: string;
  amount: string;
  /** The amount in AED, on a tax invoice or credit note in another currency (Executive Regulation Art. 59(1)(h)); printed small under the amount. */
  baseAmount?: string;
  discount?: string;
  tax?: string;
  project?: string;
  customFields?: Array<{ name: string; value: string }>;
}

/** Where to pay, from a bank account in Banking → Accounts (see bank-details.ts). */
export interface PrintedBankDetails {
  bankName?: string;
  /** The account holder: the business's legal name. */
  accountName?: string;
  accountNumber?: string;
  iban: string;
  swiftBic?: string;
}

/** A statement of account, printed where a document has its lines: amounts without their currency, which the headings name. */
export interface PrintedStatement {
  /** One per currency: amounts in different currencies are never added. */
  currencies: {
    currencyCode: string;
    rows: { date: string; transaction: string; reference?: string; debit: string; credit: string; balance: string }[];
    debit: string;
    credit: string;
    balance: string;
    /** Not due, 1–30, 31–60, 61–90 and over 90 days, then the total. */
    aging: string[];
  }[];
}

/** A payslip, printed where a document has its lines and totals: amounts without their currency, which the headings name. */
export interface PrintedPayslip {
  currencyCode: string;
  earnings: { label: string; amount: string }[];
  deductions: { label: string; amount: string }[];
  gross: string;
  totalDeductions: string;
  net: string;
  /** Advances taken from or still open: when, how much, taken back now, left after it. */
  advances: { number: string; date: string; amount: string; deducted: string; balance: string }[];
  /** What was paid of it so far, and what is still to pay ("" when nothing is). */
  payments: { date: string; from: string; amount: string }[];
  toPay: string;
  yearToDate: { gross: string; deductions: string; net: string };
}

/** A report (profit and loss, trial balance…), printed where a document has its lines. */
export interface PrintedReport {
  tables: {
    title?: string;
    columns: { label: string; width?: string; right?: boolean }[];
    /** `heading` names the rows under it, `total` closes them, `grand` closes the table. */
    rows: { cells: string[]; kind?: "heading" | "total" | "grand"; indent?: number }[];
  }[];
}

export interface DocumentTemplateData {
  companyName: string;
  companyAddress?: string;
  companyEmail?: string;
  companyPhone?: string;
  companyWebsite?: string;
  sellerTrn?: string;
  logoUrl?: string;
  invoiceTitle: string;
  invoiceNumber: string;
  invoiceDate: string;
  /** The date of supply (sales) or tax date (purchases), only when it is not the issue date (a UAE tax invoice must show it, Art. 59(1)(f)). */
  supplyDate?: string;
  /** What `supplyDate` is: "Date of supply" on sales documents, "Tax date" on purchase documents. */
  supplyDateLabel?: string;
  /** Sales invoices and credit notes: the emirate of supply ("Dubai"), printed as the place of supply. */
  supplyEmirate?: string;
  /** The second date line's value alone ("21 Dec 2026", "INV-0040 (24 Aug 2026)"); its label is `dueLabel`. */
  dueDate?: string;
  /** What `dueDate` is, in sentence case: "Due date", "Valid until", "Delivery date", "Invoice"… (see due-date.ts). */
  dueLabel?: string;
  /** On a revision: this revision's date (invoiceDate is then the original's). */
  revisedDate?: string;
  /** Printed under the dates: the customer's PO number, our order number… (empty values left out). */
  references?: Array<{ label: string; value: string; /** Our own quote or order: printed when that is ticked. */ own?: boolean }>;
  /** Sales invoices: the numbers of the delivery notes on it ("DEL-0001, DEL-0002"). */
  deliveryNotes?: string;
  customerLabel?: string;
  customerName: string;
  customerAddress?: string;
  /** More about the party, under its name (a payslip's employee: ID, designation, department, joining date). */
  partyDetails?: Array<{ label: string; value: string }>;
  customerTrn?: string;
  customerEmail?: string;
  customerPhone?: string;
  /** One-line subject printed under the party details, above the sections and lines. */
  subject?: string;
  /** Label printed before the subject; "Subject" unless set (credit/debit notes: "Reason"). */
  subjectLabel?: string;
  lines: DocumentTemplateLine[];
  /** Column headings of these lines: they say so when a price or an amount holds VAT. */
  unitPriceLabel?: string;
  amountLabel?: string;
  /** Before VAT, and before the discount on the total when there is one. */
  subtotal: string;
  /** What the subtotal is, where it is not the total before VAT (a payslip's gross earnings). */
  subtotalLabel?: string;
  /** Discount on the total (net), e.g. "Discount (10%)", and the total before VAT after it. */
  discountLabel?: string;
  discount?: string;
  taxableAmount?: string;
  tax: string;
  total: string;
  /** Rows printed after the total (a pro forma: the advance asked for; an invoice: what was received and the balance, `paid`). */
  extraTotals?: Array<{ label: string; value: string; strong?: boolean; paid?: boolean }>;
  /** Print only `extraTotals`, not subtotal, VAT and total (a pro forma asking for the advance alone). */
  onlyExtraTotals?: boolean;
  /**
   * A sales credit note: the value on the tax invoice (after earlier credit notes), the correct value, the
   * difference and the VAT on the difference in AED (Art. 60(1)(e)), printed under the totals.
   */
  creditNoteValues?: Array<{ label: string; value: string }>;
  /** A line printed under the title, e.g. "Not a tax invoice". */
  titleNote?: string;
  /** The total in words ("AED One Hundred Only"), under the totals. */
  totalInWords?: string;
  notes?: string;
  terms?: string;
  /** Custom tables and text blocks printed above or below the line items. */
  contentSections?: ContentSection[];
  /** Where the pictures in the sections are read from (section-images.ts); set when there are any. */
  imagesPath?: string;
  /** Terms & conditions sections; printed in place of the plain terms. */
  termsSections?: DocumentTermsSection[];
  /** Foreign-currency documents: the exchange rate and the totals (and VAT) in the base currency. */
  foreignDetail?: string;
  /** Reverse charge: on a sales invoice or credit note, that the customer accounts for the VAT; on a purchase, the VAT that is not in the total. */
  reverseChargeNote?: string;
  customFields?: Array<{ name: string; value: string }>;
  status?: string;
  /** Not a paper to thank a customer on (closing-line.ts): the standard closing line is left out. */
  noThanks?: boolean;
  /** The business is on a trial plan: its PDFs print a TRIAL watermark. */
  trial?: boolean;
  bank?: PrintedBankDetails;
  /** Customer and supplier statements: printed in place of the lines and totals. */
  statement?: PrintedStatement;
  /** Payslips: printed in place of the lines, with the net pay, advances and payments under them. */
  payslip?: PrintedPayslip;
  /** What the employee signs under the totals (an advance: how it is deducted). */
  consent?: { text: string; signer: string };
  /** Reports: printed in place of everything but the header. */
  report?: PrintedReport;
}

export interface DocumentTemplateVariant {
  title: string;
  partyLabel: string;
  showDueDate: boolean;
  showBuyerTrn: boolean;
  totalLabel: string;
  showTax: boolean;
  /** Whether the type prints where to pay (the bank details block prints nothing elsewhere). */
  showBank: boolean;
  /** Whether its lines have a quantity, unit and unit price (a settlement or payslip line is an amount only). */
  showLineDetails: boolean;
}

/** Why a document has no bank details to print: the account it would print lacks its IBAN, none is chosen among the active ones, all are inactive, or there is none. */
export type MissingBankDetails = { reason: "no-iban" | "none-chosen" | "inactive" | "no-account"; id?: string; name?: string };
