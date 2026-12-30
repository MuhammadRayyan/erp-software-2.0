/**
 * Canonical e-invoice snapshot (E-invoicing plan, Phase 1 step 1).
 *
 * Written to `einvoice_documents.canonical_json` inside the posting
 * transaction and never rebuilt from live master data afterwards (except by
 * an explicit amendment or "re-check" while the document is still editable).
 * The XML generator of each PINT version reads only this structure.
 *
 * Rules:
 * - JSON-serialisable; amounts, prices, quantities and rates are decimal
 *   strings (never floats): amounts with 2 decimals ("1050.00"), prices with
 *   up to 12, quantities as stored (10^4 scale, trailing zeros removed).
 * - Version-stamped: a change of shape bumps CANONICAL_VERSION, and readers
 *   handle every version still stored.
 * - Fields added later are optional (seller TIN, delivery address, earlier
 *   invoices, the seller's VAT registration), so older snapshots stay readable
 *   and the version stays 1.
 * - Amounts are in the document currency with that currency's own decimals
 *   (2 for AED and USD, 0 for JPY, 3 for KWD), except the two AED line amounts
 *   and the `fx` block, which are AED.
 */
export const CANONICAL_VERSION = 1;

type PintVatCategory = "S" | "Z" | "E" | "O" | "AE";
type DocumentKind = "invoice" | "credit_note";
/** 380 tax invoice, 381 tax credit note, 480 / 81 out-of-scope invoice / credit note. */
export type DocumentTypeCode = "380" | "381" | "480" | "81";

export type CanonicalAddress = {
  line1: string | null;
  line2: string | null;
  city: string | null;
  /** PINT subdivision (emirate code like "DXB" for AE; free text abroad). */
  subdivision: string | null;
  postalCode: string | null;
  countryCode: string | null;
};

type CanonicalLegalRegistration = {
  id: string;
  /** BTAE-15 / BTAE-16: TL, EID, PAS, CD (PINT AE 1.0.5 dropped the buyer-only CL, ibr-183-ae). */
  type: string | null;
  /** BTAE-11 / BTAE-12 issuing authority; for PAS the ISO issuing country (BTAE-18 / BTAE-19). */
  authority: string | null;
};

export type CanonicalParty = {
  /** IBT-027 / IBT-044: legal (registration) name. */
  legalName: string;
  /** IBT-028 / IBT-045: trading name, only when it differs from the legal name. */
  tradingName: string | null;
  /** IBT-031 / IBT-048: VAT identifier (TRN; a foreign buyer's own VAT number). */
  trn: string | null;
  /**
   * IBT-032: the seller's tax registration identifier, its 10-digit TIN, sent
   * with tax scheme TAX when the seller is not VAT registered (ibr-148-ae,
   * ibr-177-ae; MoF Guidelines V2.1 §18.1.1). Typed by the user, never derived.
   */
  taxRegistrationId?: string | null;
  /** IBT-034 / IBT-049. */
  endpoint: { scheme: string; id: string } | null;
  /**
   * IBT-046: buyer identifier, sent when the buyer has no TRN (ibr-135-ae):
   * the buyer's UAE TIN (MoF Guidelines V2.1 §18.2.1). Snapshots built before
   * business schema v79 may hold the registration number here.
   */
  identifier: string | null;
  /** IBT-046-1: ISO/IEC 6523 scheme of the identifier, 0235 for a UAE TIN; none for a foreign tax number. Absent in older snapshots. */
  identifierScheme?: string | null;
  legalRegistration: CanonicalLegalRegistration | null;
  address: CanonicalAddress;
};

export type CanonicalBuyer = CanonicalParty & {
  partyKind: "business" | "government" | "consumer";
  /** Customer record id (traceability only, never emitted). */
  customerId: string;
};

export type CanonicalVat = {
  category: PintVatCategory;
  /** Percent as a decimal string ("5.00"); null for E and O. */
  rate: string | null;
  exemptionReasonCode: string | null;
  exemptionReason: string | null;
};

export type CanonicalLine = {
  /** IBT-126: position + 1 (line UUIDs change on every save). */
  id: string;
  sourceLineId: string;
  /** IBT-129 */
  quantity: string;
  /** IBT-130 UN/ECE unit code; C62 ("one") when the line's unit has no code. Null in older snapshots only (readiness issue). */
  unitCode: string | null;
  unitLabel: string | null;
  /** IBT-131 line net amount (tax exclusive, after the line allowance). */
  netAmount: string;
  /** IBT-146 net price (tax exclusive; derived with up to 12 decimals for tax-inclusive lines). */
  netPrice: string;
  /** IBT-148 gross price (= net price: price discounts are not used). */
  grossPrice: string;
  /** IBT-149 */
  baseQuantity: string;
  /** IBG-27 line allowance (reason 95): the line discount, tax exclusive. */
  allowance: { amount: string; reasonCode: "95"; reason: string } | null;
  item: {
    /** IBT-153: item name, else the first line of the description. */
    name: string;
    /** IBT-154: the line description. */
    description: string;
    /** IBT-155 seller item id (SKU). */
    sellerItemId: string | null;
    /** BTAE-13: G goods, S services, B both; null for free-text lines. Goods without an HS code go out without it (the kind would ask for the code). */
    type: "G" | "S" | "B" | null;
    /** IBT-158, listID HS. */
    hsCode: string | null;
    /** BTAE-17, scheme SAC. */
    serviceAccountingCode: string | null;
    itemId: string | null;
  };
  vat: CanonicalVat;
  /** The tax code the line carries, to name and open it (never emitted). Absent in older snapshots. */
  taxCode?: { id: string; name: string } | null;
  /** BTAE-08: line VAT in AED (omitted from the XML for category E). */
  lineVatAed: string;
  /** BTAE-10: line amount in AED **including** VAT. On foreign-currency documents the lines add up to the ledger's AED total. */
  lineAmountAed: string;
};

export type CanonicalVatBreakdown = CanonicalVat & {
  /** IBT-116 */
  taxableAmount: string;
  /** IBT-117 */
  taxAmount: string;
};

/** IBG-20 document level allowance: the discount on the total, one per VAT category (reason 95). */
export type CanonicalAllowance = { amount: string; reasonCode: "95"; reason: string; vat: CanonicalVat };

export type CanonicalDocument = {
  canonicalVersion: typeof CANONICAL_VERSION;
  specificationVersion: string;
  documentKind: DocumentKind;
  /** IBT-003 */
  typeCode: DocumentTypeCode;
  /** IBT-001 */
  number: string;
  /** BTAE-07 */
  uuid: string;
  /** IBT-002 */
  issueDate: string;
  /** IBT-007: only when strictly before the issue date, never on credit notes. */
  vatPointDate: string | null;
  /** IBT-009 */
  dueDate: string | null;
  /** IBT-005 */
  currency: string;
  /** IBT-006 */
  taxCurrency: "AED";
  /**
   * Foreign-currency documents only (null for AED): BTAE-04 the rate to AED
   * with at most 6 decimals (ibr-002-ae), IBT-111 the VAT total in AED and
   * the AED total including VAT, both the amounts the ledger posted.
   */
  fx: { rate: string; taxAmountAed: string; totalAmountAed: string } | null;
  /** BTAE-02: eight 0/1 flags; "00000000" for standard transactions, "00000001" for an export. */
  transactionFlags: string;
  /** False when the seller is not VAT registered (480 / 81, category O only). Absent in older snapshots: registered. */
  sellerVatRegistered?: boolean;
  /** IBG-13 / IBG-15 deliver-to address: the customer's address, on exports (ibr-152-ae). */
  delivery?: CanonicalAddress | null;
  /** IBG-03 on an invoice: earlier posted invoices of the same sales order (MoF Guidelines V2.1 §17.1.1). */
  precedingInvoices?: { number: string; issueDate: string; id: string }[];
  /** IBT-010 */
  buyerReference: string | null;
  /** IBT-013: the customer's PO number (sales_invoices.reference). */
  orderReference: string | null;
  /** IBT-022: the invoice subject, or the credit note's reason text. */
  note: string | null;
  seller: CanonicalParty;
  buyer: CanonicalBuyer;
  /**
   * IBG-16 payment instructions (invoices): IBT-081 means, IBT-084 IBAN,
   * IBT-085 account holder, IBT-086 SWIFT/BIC (absent on snapshots built
   * before PINT AE 1.0.5 support). The bank account is the one the PDF prints.
   */
  payment: { meansCode: string; accountId: string | null; accountName: string | null; financialInstitutionId?: string | null } | null;
  /** IBT-020 */
  paymentTerms: string | null;
  /** Credit notes: BTAE-03 reason and IBG-03 preceding invoice. */
  creditNote: {
    reasonCode: string | null;
    reasonText: string | null;
    precedingInvoice: { number: string; issueDate: string; id: string } | null;
  } | null;
  vatBreakdown: CanonicalVatBreakdown[];
  /** IBG-20; absent on snapshots built before document discounts (v59). */
  allowances?: CanonicalAllowance[];
  totals: {
    /** IBT-106 */
    lineExtension: string;
    /** IBT-107: sum of the document level allowances; absent when there are none. */
    allowanceTotal?: string;
    /** IBT-109 */
    taxExclusive: string;
    /** IBT-110 */
    tax: string;
    /** IBT-112 */
    taxInclusive: string;
    /** IBT-115 */
    payable: string;
  };
  lines: CanonicalLine[];
  /** Where the snapshot came from (never emitted). */
  source: {
    type: "sales_invoice" | "sales_credit_note";
    id: string;
    calculationVersion: number;
    amountsIncludeTax: boolean;
    builtAt: string;
  };
};

export function parseCanonical(json: string | null | undefined): CanonicalDocument | null {
  if (!json) return null;
  const parsed = JSON.parse(json) as CanonicalDocument;
  if (parsed.canonicalVersion !== CANONICAL_VERSION) {
    throw new Error(`Unsupported canonical e-invoice version ${String(parsed.canonicalVersion)}.`);
  }
  return parsed;
}
