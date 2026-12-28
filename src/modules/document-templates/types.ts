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
  references?: Array<{ label: string; value: string }>;
  /** Sales invoices: the numbers of the delivery notes on it ("DEL-0001, DEL-0002"). */
  deliveryNotes?: string;
  customerLabel?: string;
  customerName: string;
  customerAddress?: string;
  customerTrn?: string;
  customerEmail?: string;
  customerPhone?: string;
  /** One-line subject printed under the party details, above the sections and lines. */
  subject?: string;
  /** Label printed before the subject; "Subject" unless set (credit/debit notes: "Reason"). */
  subjectLabel?: string;
  lines: DocumentTemplateLine[];
  /** Before the discount on the total when there is one. */
  subtotal: string;
  /** What the subtotal is, where it is not "Subtotal" (a payslip's gross earnings). */
  subtotalLabel?: string;
  /** Discount on the total (net), e.g. "Discount (10%)", and the taxable amount after it. */
  discountLabel?: string;
  discount?: string;
  taxableAmount?: string;
  tax: string;
  total: string;
  /** Rows printed after the total (a pro forma: the advance asked for; an invoice: advances received and the balance). */
  extraTotals?: Array<{ label: string; value: string; strong?: boolean }>;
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
  /** A sales invoice or credit note with reverse-charge lines: the statement that the customer accounts for the VAT. */
  reverseChargeNote?: string;
  customFields?: Array<{ name: string; value: string }>;
  status?: string;
  /** The business is on a trial plan: its PDFs print a TRIAL watermark. */
  trial?: boolean;
  bank?: PrintedBankDetails;
  /** Customer and supplier statements: printed in place of the lines and totals. */
  statement?: PrintedStatement;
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
