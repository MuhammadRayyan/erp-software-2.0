import type { ContentSection, DocumentTermsSection } from "@/modules/document-sections/sections";

interface DocumentTemplateLine {
  description: string;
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
  dueDate?: string;
  /** On a revision: this revision's date (invoiceDate is then the original's). */
  revisedDate?: string;
  /** Printed under the dates: the customer's PO number, our order number… (empty values left out). */
  references?: Array<{ label: string; value: string }>;
  customerLabel?: string;
  customerName: string;
  partyHref?: string;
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
  /** A line printed under the title, e.g. "Not a tax invoice". */
  titleNote?: string;
  /** The total in words ("AED One Hundred Only"), under the totals. */
  totalInWords?: string;
  notes?: string;
  terms?: string;
  /** Custom tables and text blocks printed above or below the line items (quotes). */
  contentSections?: ContentSection[];
  /** Terms & conditions sections (quotes); printed in place of notes and terms. */
  termsSections?: DocumentTermsSection[];
  foreignDetail?: string;
  customFields?: Array<{ name: string; value: string }>;
  status?: string;
  /** The business is on a trial plan: its PDFs print a TRIAL watermark. */
  trial?: boolean;
  bank?: PrintedBankDetails;
}

export interface DocumentTemplateVariant {
  title: string;
  partyLabel: string;
  showDueDate: boolean;
  showBuyerTrn: boolean;
  totalLabel: string;
  showTax: boolean;
}
