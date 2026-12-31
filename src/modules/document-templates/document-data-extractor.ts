import { isPriceRequest } from "@/modules/purchase-quotes/price-request";
import { documentTitle, isDraftNumber, shownNumber } from "@/lib/document-name";
import { hasActionPermission } from "@/core/permissions/permissions";
import { scopeOfOtherMoney } from "@/modules/banking/other-money-rights";
import { sellerTrnOn } from "@/modules/shared/document-party-snapshot";
import { canPrint, canonicalDocumentType, isPurchase, type DocumentCapability } from "./document-capabilities";
import { paidPart } from "@/modules/settlement/closed-rest";
import { REFUND_LINES } from "@/modules/settlement/refund-sql";
import { isTrialBusiness } from "@/core/permissions/account-state";
import { missingBankDetails, printedBankDetails } from "./bank-details";
import { companyDetails } from "./company-details";
import type { RichDoc } from "@/modules/document-sections/rich-text";
import { formattedDescription } from "@/modules/documents/line-description";
import { linePartText, type LinePart } from "@/modules/documents/line-part";
import { documentImagesPath } from "@/modules/document-sections/section-images";
import { parseContentSections, parseDocumentTermsSections, printableContentSections, printableTermsSections, termsSectionsToPlainText, type ContentSection, type DocumentTermsSection } from "@/modules/document-sections/sections";
import { documentDiscountSummary, lineDocumentDiscountGross } from "@/modules/accounting/calculations/document-pricing";
import { getBusinessDb } from "@/core/db/business";
import { formatAmount, formatMoney, getBusinessTodayIso, getCurrencyMinorUnit } from "@/core/format";
import { amountInWords } from "@/lib/amount-in-words";
import { addMinor, calculateTax, multiplyMoneyByQuantity, quantityMicrosToInput, rateBasisPointsToPercent } from "@/modules/accounting/calculations/money";
import { formatPartyAddress } from "@/modules/shared/party-identity";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { getPurchaseOrder } from "@/modules/purchase-orders/purchase-order-service";
import { creditReasonText } from "@/modules/sales-credit-notes/credit-reasons";
import { getCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { getInvoice, settledForInvoice } from "@/modules/sales-invoices/invoice-service";
import { getSalesQuote, salesQuoteDocument } from "@/modules/sales-quotes/quote-service";
import { getSalesProforma } from "@/modules/sales-proformas/proforma-service";
import { getPurchaseProforma } from "@/modules/purchase-proformas/proforma-service";
import { proformaRequestLabel } from "@/modules/proformas/proforma-math";
import { purchaseQuoteDocument } from "@/modules/purchase-quotes/purchase-quote-service";
import { salesOrderDocument } from "@/modules/sales-orders/sales-order-service";
import { purchaseOrderDocument } from "@/modules/purchase-orders/purchase-order-service";
import { tradeDocumentRevisionDates, type TradeDocumentConfig } from "@/modules/documents/engine/trade-document-engine";
import { getSalesOrder } from "@/modules/sales-orders/sales-order-service";
import { getPurchaseQuote } from "@/modules/purchase-quotes/purchase-quote-service";
import { getGoodsReceipt } from "@/modules/inventory/goods-receipt-service";
import { getDeliveryNote } from "@/modules/inventory/delivery-note-service";
import { maySeeCosts } from "@/modules/inventory/item-costs";
import { SUPPLIER_NOTE_NUMBER } from "@/modules/debit-notes/debit-note-input";
import { getDebitNote } from "@/modules/debit-notes/debit-note-service";
import { getReceipt } from "@/modules/receipts/receipt-service";
import { getSupplierPayment } from "@/modules/supplier-payments/supplier-payment-service";
import { getRefund } from "@/modules/settlement/refund-service";
import { getBankTransaction } from "@/modules/banking/bank-transaction-service";
import { getCustomer } from "@/modules/customers/customer-service";
import { getSupplier } from "@/modules/suppliers/supplier-service";
import { periodLabel } from "@/modules/payroll/payroll-periods";
import { getAdvance } from "@/modules/payroll/services/advance-service";
import { getEmployee, type EmployeeRecord } from "@/modules/payroll/services/employee-service";
import { getPayslipWithLines } from "@/modules/payroll/services/payslip-service";
import { getCustomFieldPairsForEntity, getLineCustomFieldPairsByLineId } from "@/modules/custom-fields/custom-field-service";
import { HEADER_CUSTOM_FIELD_ENTITY } from "@/modules/documents/document-extras-input";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { documentDates } from "@/modules/business-profile/document-dates";
import { getDocumentFieldOverrides, getDocumentTemplateOptions, getDocumentTemplateSettings } from "./template-service";
import type { DocumentTemplatePickerData } from "./components/document-template-picker";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { type TemplateSettings } from "./template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "./types";
import { resolveDocumentVariant } from "./document-variant";
import { buildStatementData, isStatementType, statementQuery } from "./statement-data";
import type { StatementOptions } from "@/modules/reports/party-statement-service";
import { foreignCurrencyDetail } from "./foreign-detail";
import { thanksOn } from "./closing-line";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";
import { ownPurchaseNumber, purchaseDocumentName } from "@/modules/documents/engine/purchase-document-name";
import { convertDocumentLinesToBase, convertToBase, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { hasRate } from "@/modules/currency/rates";
import type { RateSnapshot } from "@/modules/currency/validation";
import { aedLineAmounts } from "@/modules/einvoicing/mapping/aed-lines";
import { pintVatCategory } from "@/modules/einvoicing/domain/codelists";
import { documentTypeCode, isOutOfScopeType } from "@/modules/einvoicing/domain/document-type";
import { emirateLabels, emirates, type Emirate, type VatCategory } from "@/modules/tax/uae-vat-config";
export { resolveDocumentVariant };

export interface ExtractedDocumentData {
  data: DocumentTemplateData;
  filename: string;
  number: string;
  currency: string;
  title: string;
  status?: string;
  totalMinor: number;
  /** A statement's balance in every currency, in one line. */
  balanceText?: string;
}

export interface DocumentViewBundle extends ExtractedDocumentData {
  settings: TemplateSettings;
  variant: DocumentTemplateVariant;
  documentType: string;
  documentId: string;
  pdfUrl: string;
  templatePicker: DocumentTemplatePickerData;
}

/** A document's sections as printed (hidden and empty ones left out). */
function printableDocumentSections(header: { contentSections?: unknown; termsSections?: unknown }) {
  return {
    contentSections: printableContentSections(parseContentSections(header.contentSections ?? null)),
    termsSections: printableTermsSections(parseDocumentTermsSections(header.termsSections ?? null)),
  };
}

/** A line that is only an amount: of a receipt, payment, refund or payslip. */
/** The customer on a sales invoice or credit note. A posted one says what it said when it was posted: a detail he got since isn't on it (`buyer-details.ts`). */
function printedCustomer(
  document: { documentStatus: string; customerLegalName: string | null; customerTrn: string | null; customerAddress: string | null },
  customer: { name: string; trn: string | null } & Parameters<typeof formatPartyAddress>[0],
) {
  const { customerLegalName: name, customerTrn: trn, customerAddress: address } = document;
  const kept = Boolean(name) && !["draft", "pending_approval"].includes(document.documentStatus);
  return {
    name: name || customer.name,
    trn: trn || (kept ? undefined : customer.trn) || undefined,
    address: address || (kept ? undefined : formatPartyAddress(customer)) || undefined,
  };
}

/** A trade document's line as every one of them stores it. */
type PricedLine = {
  id: string; description: string | null; descriptionRich?: string | null; taxCodeId?: string | null; quantityMicros: number; unitPriceMinor: number;
  netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number; documentDiscountNetMinor?: number | null; documentDiscountTaxMinor?: number | null; documentDiscountGrossMinor?: number | null;
  discountType?: string | null; discountValue?: string | null; project?: { name: string } | null;
} & Partial<LinePart>;

const amountLine = (description: string, amountMinor: number, currency: string, note?: string) => ({
  description, note, quantity: "1", unitPrice: formatMoney(amountMinor, currency), amount: formatMoney(amountMinor, currency),
});

/**
 * Lines of a receipt / supplier payment: what it settled, what was refunded
 * from it, and the credit still left (amount − allocated − refunded).
 */
function settlementRows(input: {
  allocations: { description: string; note?: string; amountMinor: number }[];
  refunds: { refund_number: string; date: string; amount_minor: number }[];
  totalMinor: number;
  allocatedMinor: number;
  emptyLabel: string;
  currency: string;
  formatDate: (value: string) => string;
}) {
  const line = (description: string, amountMinor: number, note?: string) => amountLine(description, amountMinor, input.currency, note);
  if (!input.allocations.length && !input.refunds.length) return [line(input.emptyLabel, input.totalMinor)];
  const refundedMinor = input.refunds.reduce((sum, r) => sum + Number(r.amount_minor), 0);
  const creditMinor = input.totalMinor - input.allocatedMinor - refundedMinor;
  return [
    ...input.allocations.map((a) => line(a.description, a.amountMinor, a.note)),
    ...input.refunds.map((r) => line(`Refunded ${r.refund_number} (${input.formatDate(r.date)})`, Number(r.amount_minor))),
    ...(creditMinor > 0 ? [line(DOCUMENT_WORDS.unused, creditMinor)] : []),
  ];
}

/** Who the employee is, under the name on payroll documents. */
const employeeDetails = (employee: EmployeeRecord, formatDate: (value: string) => string, lastDay?: string | null) => [
  { label: "Employee ID", value: employee.code ?? "" },
  { label: "Designation", value: employee.designation ?? "" },
  { label: "Department", value: employee.departmentName ?? "" },
  { label: "Joining date", value: employee.joiningDate ? formatDate(employee.joiningDate) : "" },
  { label: "Last working day", value: lastDay ? formatDate(lastDay) : "" },
].filter((row) => row.value);

type PrintedTaxCode = { name: string; rate_basis_points: number; vat_category: string | null };

/**
 * What a line's tax column prints: the tax code with its rate, as a UAE tax
 * invoice must show the rate of tax per line (Executive Regulation Art.
 * 59(1)(h)). The rate is added when the code's name does not already say it
 * ("Standard" → "Standard 5%", "VAT 5%" stays); exempt supplies say "Exempt".
 */
export function lineTaxLabel(code: PrintedTaxCode): string {
  const name = code.name.trim();
  const rate = code.vat_category === "exempt" ? "Exempt" : code.vat_category === "out_of_scope" ? "Out of scope" : `${rateBasisPointsToPercent(code.rate_basis_points)}%`;
  const said = rate.endsWith("%")
    ? new RegExp(`(^|[^\\d.])${rate.replace(".", "\\.")}`).test(name)
    : name.toLowerCase().includes(rate.toLowerCase());
  if (!name) return rate;
  return said ? name : `${name} ${rate}`;
}

/**
 * The emirate a sales invoice or credit note prints as its place of supply,
 * as its label ("Dubai"). Posted (or voided): what its VAT entries reported,
 * else the emirate chosen on it. A draft prints as it will post: the emirate
 * chosen on it, else the business's default when a line is standard-rated
 * (posting reports the emirate only for those; tax-entry-service.ts). None:
 * undefined.
 */
export function printedSupplyEmirate(
  sqlite: ReturnType<typeof getBusinessDb>["sqlite"],
  document: { sourceType: "sales_invoice" | "sales_credit_note"; id: string; status: string | null | undefined; emirate: string | null | undefined; taxCodeIds: (string | null | undefined)[] },
): string | undefined {
  const label = (slug: unknown) => (typeof slug === "string" && (emirates as readonly string[]).includes(slug) ? emirateLabels[slug as Emirate] : undefined);
  if (document.status !== "draft" && document.status !== "pending_approval") {
    const reported = sqlite
      .prepare("SELECT supply_emirate FROM tax_entries WHERE source_type = ? AND source_id = ? AND supply_emirate IS NOT NULL ORDER BY created_at LIMIT 1")
      .pluck()
      .get(document.sourceType, document.id);
    return label(reported) ?? label(document.emirate);
  }
  if (label(document.emirate)) return label(document.emirate);
  const ids = [...new Set(document.taxCodeIds.filter((taxCodeId): taxCodeId is string => Boolean(taxCodeId)))];
  const standard = ids.length > 0 && Boolean(
    sqlite.prepare(`SELECT 1 FROM tax_codes WHERE vat_category = 'standard' AND id IN (${ids.map(() => "?").join(",")}) LIMIT 1`).get(...ids),
  );
  if (!standard) return undefined;
  return label(sqlite.prepare("SELECT default_supply_emirate FROM business_tax_settings WHERE id = 'default'").pluck().get());
}

/** The reverse-charge statement on a tax invoice (see where it is set for the source). */
export const REVERSE_CHARGE_NOTE = "Reverse charge: the recipient is required to account for the VAT on this supply under Article 48 of Federal Decree-Law No. 8 of 2017 on Value Added Tax.";

export function buildDocumentTemplateData(
  businessId: string,
  userId: string,
  businessName: string,
  baseCurrency: string,
  requestedType: string,
  documentId: string,
  /** Statements only: the period and currency. */
  options?: StatementOptions,
): ExtractedDocumentData {
  const documentType = canonicalDocumentType(requestedType);
  if (isStatementType(documentType)) return buildStatementData(businessId, userId, businessName, documentType, documentId, options);
  const formatDate = documentDates(getBusinessDb(businessId, userId).sqlite);
  let currency = baseCurrency;
  let title = "";
  /** Our number, by which the file is saved. */
  let number = "";
  /** What stands on the paper: the supplier's number on his papers. */
  let printedNumber: string | undefined;
  let partyLabel = "BILL TO";
  let partyName = "";
  let partyAddress: string | undefined = undefined;
  let partyTrn: string | undefined = undefined;
  let partyEmail: string | undefined = undefined;
  let partyPhone: string | undefined = undefined;
  let docNotes: string | undefined = undefined;
  let docTerms: string | undefined = undefined;
  let contentSections: ContentSection[] = [];
  let termsSections: DocumentTermsSection[] = [];
  let dateLabel = "";
  // The second date line: what it is ("Due date", "Valid until"…) and its value.
  let dueLabel: string | undefined = undefined;
  let dueValue: string | undefined = undefined;
  // Sales invoices and credit notes: the lines' tax codes, to print the reverse-charge statement.
  let salesTaxCodeIds: (string | null | undefined)[] = [];
  // The same two: their lines and rate as stored, for the amounts in AED.
  let salesLines: { header: Parameters<typeof aedLineAmounts>[0]; rows: Parameters<typeof aedLineAmounts>[1] } | null = null;
  const storedSalesLines = (header: { exchangeRateToBase: string; baseSubtotalMinor: number; baseTaxMinor: number }, lines: readonly PricedLine[]) => ({
    header: { currency_code: currency, exchange_rate_to_base: header.exchangeRateToBase, base_subtotal_minor: header.baseSubtotalMinor, base_tax_minor: header.baseTaxMinor },
    rows: lines.map((line) => ({
      net_amount_minor: line.netAmountMinor, tax_amount_minor: line.taxAmountMinor, gross_amount_minor: line.grossAmountMinor,
      document_discount_net_minor: line.documentDiscountNetMinor ?? 0, document_discount_tax_minor: line.documentDiscountTaxMinor ?? 0, document_discount_gross_minor: line.documentDiscountGrossMinor ?? 0,
    })),
  });
  let foreignDetail: string | undefined = undefined;
  let status: string | undefined = undefined;
  let subtotalMinor = 0;
  let subtotalLabel: string | undefined = undefined;
  let documentDiscount: { netMinor: number; label: string } | null = null;
  // A payslip's deductions, printed between the gross earnings and the net pay.
  let deductionsMinor = 0;
  let payslip: DocumentTemplateData["payslip"];
  let consent: DocumentTemplateData["consent"];
  let partyDetails: DocumentTemplateData["partyDetails"];
  let taxMinor = 0;
  // Purchases: the part of the VAT we report ourselves (reverse charge, import), in the business's own currency.
  let ownVatBaseMinor = 0;
  let totalMinor = 0;
  // A pro forma: the advance asked for, under the totals (or in their place), and the amount spelt out.
  let extraTotals: DocumentTemplateData["extraTotals"];
  let onlyExtraTotals = false;
  /** This person may not see what goods were bought for: no amount leaves here, whatever the template or the document switches on. */
  let costsHidden = false;
  let titleNote: string | undefined = undefined;
  let wordsMinor: number | null = null;
  // Unit codes for line units (unit_id on every document line table).
  const unitCodes = new Map((getBusinessDb(businessId, userId).sqlite.prepare("SELECT id, code FROM units_of_measure").all() as { id: string; code: string }[]).map((unit) => [unit.id, unit.code]));
  // Every line without a unit of its own gets the business's default one; when no line has another, nobody chose a unit.
  const defaultUnitId = getBusinessDb(businessId, userId).sqlite.prepare("SELECT id FROM units_of_measure WHERE is_default = 1").pluck().get() as string | undefined;
  let unitChosen = false;
  const currencyDecimals = () => (getBusinessDb(businessId, userId).sqlite.prepare("SELECT minor_unit FROM currencies WHERE code = ?").pluck().get(currency) as number | undefined) ?? getCurrencyMinorUnit(currency);
  const rateSnapshot = (rate: unknown): RateSnapshot => ({
    currencyCode: currency, currencyMinorUnit: currencyDecimals(), baseCurrencyCode: baseCurrency, baseMinorUnit: getCurrencyMinorUnit(baseCurrency),
    exchangeRateToBase: String(rate), exchangeRateDate: "", exchangeRateSource: "Manual",
  });
  // Tax codes, for the tax column (name with its rate).
  const taxCodes = new Map((getBusinessDb(businessId, userId).sqlite.prepare("SELECT id, name, rate_basis_points, vat_category FROM tax_codes").all() as (PrintedTaxCode & { id: string })[]).map((code) => [code.id, code]));
  const taxOf = (line: unknown) => {
    const record = line as { taxCodeId?: string | null; tax_code_id?: string | null; taxCode?: { id?: string; name?: string } | null };
    const code = taxCodes.get(record.taxCodeId ?? record.tax_code_id ?? record.taxCode?.id ?? "");
    if (code) return lineTaxLabel(code);
    // A line that carries only its tax code's name still prints it.
    return record.taxCode?.name || undefined;
  };
  // The rate and the totals in the business's own currency.
  const inBase = (input: Omit<Parameters<typeof foreignCurrencyDetail>[0], "currency" | "baseCurrency">) => foreignCurrencyDetail({ currency, baseCurrency, ...input });
  // Which columns hold VAT, so that their headings say so.
  let vatInPrices = false;
  /** Per line: invoiced before, VAT included. */
  let alreadyMinor: number[] = [];
  let vatInAmounts = false;
  /** What was invoiced before and comes off a line (line-part.ts), VAT included; with it the line comes to the agreed amount. */
  const alreadyInvoiced = (line: PricedLine, amountsIncludeTax: boolean) => {
    const minor = line.alreadyInvoicedMinor ?? 0;
    if (!minor || amountsIncludeTax || line.grossAmountMinor === line.netAmountMinor) return minor;
    return minor + calculateTax(minor, taxCodes.get(line.taxCodeId ?? "")?.rate_basis_points ?? 0);
  };
  /**
   * The lines of a trade document: the price as typed and the amount payable, VAT included, before the discount on the total.
   * What an earlier invoice asked for already is a line of its own at the end, so every price stays the agreed one.
   */
  const pricedRows = (lines: readonly PricedLine[], header: { amountsIncludeTax?: unknown }, fields: ReturnType<typeof getLineCustomFieldPairsByLineId>) => {
    const includesTax = Boolean(header.amountsIncludeTax);
    vatInAmounts = lines.some((line) => line.grossAmountMinor !== line.netAmountMinor);
    vatInPrices = vatInAmounts && includesTax;
    alreadyMinor = lines.map((line) => alreadyInvoiced(line, includesTax));
    const decimals = currencyDecimals();
    const ownDiscount = (line: PricedLine) => {
      if (line.discountType === "percentage") return `${line.discountValue}%`;
      if (line.discountType !== "fixed") return undefined;
      const minor = parseCurrencyAmountToMinor(line.discountValue ?? "0", decimals) - (line.alreadyInvoicedMinor ?? 0);
      return minor > 0 || !line.alreadyInvoicedMinor ? formatMoney(minor, currency) : undefined;
    };
    const off = addMinor(alreadyMinor);
    return [...lines.map((line, index) => ({
      description: line.description || "-",
      ...formattedDescription({ description: line.description ?? "", descriptionRich: line.descriptionRich }),
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      note: linePartText(line, (minor) => formatMoney(minor, currency)) || undefined,
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line) + alreadyMinor[index], currency),
      discount: ownDiscount(line),
      tax: taxOf(line),
      project: line.project?.name,
      customFields: fields.get(line.id),
    })), ...(off ? [{ description: DOCUMENT_WORDS.alreadyInvoiced, quantity: "", unitPrice: "", amount: formatMoney(-off, currency) }] : [])];
  };
  // The date of supply (sales; a tax invoice must show it when it is not the issue date, Art. 59(1)(f))
  // or the tax date (purchases), only when it differs from the date; its label says which.
  let supplyDate: string | undefined = undefined;
  let supplyDateLabel: string | undefined = undefined;
  // Sales invoices and credit notes: the emirate of supply (printedSupplyEmirate).
  let supplyEmirate: string | undefined = undefined;
  let deliveryNotes: string | undefined = undefined;
  // Sales credit notes: the values Art. 60(1)(e) asks for (worked out once the title is known).
  let creditNoteValues: DocumentTemplateData["creditNoteValues"];
  let creditBasis: { note: NonNullable<ReturnType<typeof getCreditNote>>["note"]; invoice: NonNullable<ReturnType<typeof getCreditNote>>["invoice"]; foreign: boolean } | null = null;
  const unitCodeOf = (line: unknown) => {
    const record = line as { unitId?: string | null; unit_id?: string | null };
    const unitId = record.unitId ?? record.unit_id;
    if (unitId && unitId !== defaultUnitId) unitChosen = true;
    return unitId ? unitCodes.get(unitId) : undefined;
  };
  let docSubject: string | undefined = undefined;
  let subjectLabel: string | undefined = undefined;
  let rows: Array<{
    description: string;
    descriptionRich?: RichDoc;
    note?: string;
    quantity: string;
    unit?: string;
    unitPrice: string;
    amount: string;
    discount?: string;
    /** The amount in AED, on a tax invoice or credit note in another currency. */
    baseAmount?: string;
    tax?: string;
    project?: string;
    customFields?: Array<{ name: string; value: string }>;
  }> = [];
  let customFields: { name: string; value: string }[] = [];
  // The customer's own numbers and our linked documents, printed under the dates.
  const references: NonNullable<DocumentTemplateData["references"]> = [];
  /** A paper the supplier numbered: his number stands on top, ours below. */
  const supplierPaper = (theirNumber: unknown) => {
    if (typeof theirNumber !== "string" || !theirNumber.trim()) return;
    printedNumber = theirNumber.trim();
    addReference("Our no.", number);
  };
  const addReference = (label: string, value: unknown, own = false) => {
    const text = typeof value === "string" ? value.trim() : "";
    if (text) references.push({ label, value: text, ...(own ? { own } : {}) });
  };
  /** The numbers of our own quote and order, on what the customer gets: printed when they are ticked. */
  const addOwnReferences = (quote: unknown, order: unknown) => {
    addReference("Our quote no.", quote, true);
    addReference("Our order no.", order, true);
  };
  let snapshotSellerName: string | undefined = undefined;
  let snapshotSellerAddress: string | undefined = undefined;
  let snapshotSellerTrn: string | undefined = undefined;
  // Posted (or voided) tax documents print the seller as issued, even when no
  // TRN was set then; drafts always print the current business details.
  let sellerFrozen = false;

  if (documentType === "sales-invoice") {
    const record = getInvoice(businessId, userId, documentId);
    if (!record) throw new Error("Invoice not found");
    snapshotSellerName = (record.invoice as any).sellerLegalName || undefined;
    snapshotSellerAddress = (record.invoice as any).sellerAddress || undefined;
    snapshotSellerTrn = (record.invoice as any).sellerTrn || undefined;
    sellerFrozen = record.invoice.documentStatus !== "draft" && record.invoice.documentStatus !== "pending_approval" && (record.invoice as any).sellerLegalName != null;
    currency = record.invoice.currencyCode;
    title = "INVOICE";
    number = record.invoice.invoiceNumber;
    status = record.invoice.documentStatus;
    ({ name: partyName, address: partyAddress, trn: partyTrn } = printedCustomer(record.invoice, record.customer));
    partyEmail = record.customer.email || undefined;
    partyPhone = record.customer.phone || undefined;
    docNotes = record.invoice.notes || undefined;
    docTerms = record.invoice.terms || undefined;
    docSubject = record.invoice.subject || undefined;
    dateLabel = formatDate(record.invoice.invoiceDate);
    if (record.invoice.taxDate && record.invoice.taxDate !== record.invoice.invoiceDate) supplyDate = formatDate(record.invoice.taxDate);
    supplyDateLabel = "Date of supply";
    dueLabel = "Due date";
    dueValue = formatDate(record.invoice.dueDate);
    addReference("PO no.", record.invoice.reference);
    addOwnReferences(record.linkedQuote?.quote_number, record.linkedOrder?.order_number);
    deliveryNotes = record.deliveryNotes.filter((note) => note.status === "posted").map((note) => note.number).reverse().join(", ") || undefined;
    foreignDetail = inBase({ rate: record.invoice.exchangeRateToBase, rateSource: { source: record.invoice.exchangeRateSource, date: formatDate(record.invoice.exchangeRateDate) }, baseTotalMinor: record.invoice.baseTotalMinor, baseTaxMinor: record.invoice.baseTaxMinor });
    subtotalMinor = record.invoice.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.invoice, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.invoice));
    taxMinor = record.invoice.taxMinor;
    totalMinor = record.invoice.totalMinor;
    salesTaxCodeIds = record.lines.map((line) => line.taxCodeId);
    supplyEmirate = printedSupplyEmirate(getBusinessDb(businessId, userId).sqlite, { sourceType: "sales_invoice", id: documentId, status: record.invoice.documentStatus, emirate: record.invoice.supplyEmirate, taxCodeIds: salesTaxCodeIds });
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "sales_invoice_line", record.lines.map((l) => l.id), { forPdf: true });
    salesLines = storedSalesLines(record.invoice, record.lines);
    rows = pricedRows(record.lines, record.invoice, lineCfMap);
  } else if (documentType === "purchase-invoice") {
    const record = getPurchaseInvoice(businessId, userId, documentId);
    if (!record) throw new Error("Purchase invoice not found");
    currency = record.invoice.currencyCode;
    title = "PURCHASE INVOICE";
    number = record.invoice.internalNumber;
    docSubject = record.invoice.subject || undefined;
    status = (record.invoice as any).documentStatus;
    partyLabel = "SUPPLIER";
    partyName = record.supplier.name;
    partyAddress = formatPartyAddress(record.supplier) || undefined;
    partyTrn = record.supplier.trn || undefined;
    partyEmail = record.supplier.email || undefined;
    partyPhone = record.supplier.phone || undefined;
    docNotes = (record.invoice as any).notes || undefined;
    docTerms = (record.invoice as any).terms || undefined;
    // The date on the paper, also when the books have it on a later day.
    const paperDate = (record.invoice as { supplierInvoiceDate?: string | null }).supplierInvoiceDate;
    dateLabel = formatDate(paperDate || record.invoice.invoiceDate);
    if (!paperDate && (record.invoice as any).taxDate && (record.invoice as any).taxDate !== record.invoice.invoiceDate) supplyDate = formatDate((record.invoice as any).taxDate);
    supplyDateLabel = "Tax date";
    dueLabel = "Due date";
    dueValue = formatDate(record.invoice.dueDate);
    // Our number and our order, under the dates.
    printedNumber = purchaseDocumentName(record.invoice);
    addReference("Our no.", ownPurchaseNumber(record.invoice));
    addReference("PO no.", record.order?.orderNumber);
    addReference("Reference", record.invoice.reference);
    foreignDetail = inBase({ rate: record.invoice.exchangeRateToBase, rateSource: { source: record.invoice.exchangeRateSource, date: formatDate(record.invoice.exchangeRateDate) }, baseTotalMinor: record.invoice.baseTotalMinor, baseTaxMinor: record.invoice.baseTotalMinor - record.invoice.baseSubtotalMinor });
    ownVatBaseMinor = record.invoice.baseTaxMinor - (record.invoice.baseTotalMinor - record.invoice.baseSubtotalMinor);
    subtotalMinor = record.invoice.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.invoice, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.invoice));
    taxMinor = record.invoice.taxMinor;
    totalMinor = record.invoice.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "purchase_invoice_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = pricedRows(record.lines, record.invoice, lineCfMap);
  } else if (documentType === "purchase-order") {
    const record = getPurchaseOrder(businessId, userId, documentId);
    if (!record) throw new Error("Purchase order not found");
    currency = record.order.currencyCode;
    title = "PURCHASE ORDER";
    number = record.order.orderNumber;
    // The supplier's own number (their quotation or sales order): printed for them as "Your ref.".
    addReference("Your ref.", record.order.reference);
    docSubject = record.order.subject || undefined;
    status = (record.order as any).status;
    partyLabel = "SUPPLIER";
    partyName = record.supplier.name;
    partyAddress = formatPartyAddress(record.supplier) || undefined;
    partyTrn = record.supplier.trn || undefined;
    partyEmail = record.supplier.email || undefined;
    partyPhone = record.supplier.phone || undefined;
    docNotes = (record.order as any).notes || undefined;
    docTerms = (record.order as any).terms || undefined;
    dateLabel = formatDate((record.order as any).date || (record.order as any).orderDate);
    if ((record.order as any).expectedDate) {
      dueLabel = "Expected date";
      dueValue = formatDate((record.order as any).expectedDate);
    } else if ((record.order as any).deliveryDate) {
      dueLabel = "Delivery date";
      dueValue = formatDate((record.order as any).deliveryDate);
    }
    foreignDetail = inBase({ rate: record.order.exchangeRateToBase, baseTotalMinor: record.order.baseTotalMinor });
    subtotalMinor = record.order.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.order, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.order));
    taxMinor = record.order.taxMinor;
    totalMinor = record.order.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "purchase_order_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = pricedRows(record.lines, record.order, lineCfMap);
  } else if (documentType === "sales-credit-note") {
    const record = getCreditNote(businessId, userId, documentId);
    if (!record) throw new Error("Credit note not found");
    snapshotSellerName = (record.note as any).sellerLegalName || undefined;
    snapshotSellerAddress = (record.note as any).sellerAddress || undefined;
    snapshotSellerTrn = (record.note as any).sellerTrn || undefined;
    sellerFrozen = (record.note as any).documentStatus !== "draft" && (record.note as any).documentStatus !== "pending_approval" && (record.note as any).sellerLegalName != null;
    currency = record.note.currencyCode;
    title = "CREDIT NOTE";
    number = record.note.creditNoteNumber;
    status = (record.note as any).documentStatus;
    partyLabel = "CREDIT TO";
    ({ name: partyName, address: partyAddress, trn: partyTrn } = printedCustomer(record.note, record.customer));
    partyEmail = record.customer.email || undefined;
    partyPhone = record.customer.phone || undefined;
    docNotes = (record.note as any).notes || undefined;
    docTerms = (record.note as any).terms || undefined;
    dateLabel = formatDate(record.note.date);
    if (record.note.taxDate && record.note.taxDate !== record.note.date) supplyDate = formatDate(record.note.taxDate);
    supplyDateLabel = "Date of supply";
    dueLabel = "Invoice";
    dueValue = `${record.invoice.invoiceNumber} (${formatDate(record.invoice.invoiceDate)})`;
    addReference("Reference", (record.note as any).reference);
    docSubject = creditReasonText({ reason: record.note.reason, code: record.note.eInvoiceReasonCode }) ?? docSubject;
    if (docSubject) subjectLabel = "Reason";
    foreignDetail = inBase({ rate: record.note.exchangeRateToBase, rateSource: { source: record.note.exchangeRateSource, date: formatDate(record.note.exchangeRateDate) }, baseTotalMinor: record.note.baseSubtotalMinor + record.note.baseTaxMinor, baseTaxMinor: record.note.baseTaxMinor, rateLabel: "Rate of the invoice" });
    subtotalMinor = record.note.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.note, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.note));
    taxMinor = record.note.taxMinor;
    totalMinor = record.note.totalMinor;
    salesTaxCodeIds = record.lines.map((line) => line.taxCodeId);
    supplyEmirate = printedSupplyEmirate(getBusinessDb(businessId, userId).sqlite, { sourceType: "sales_credit_note", id: documentId, status: (record.note as any).documentStatus, emirate: record.note.supplyEmirate, taxCodeIds: salesTaxCodeIds });
    // The values a tax credit note must show (Art. 60(1)(e)); printed below once the title is known.
    creditBasis = { note: record.note, invoice: record.invoice, foreign: currency !== baseCurrency };
    const creditLineFields = getLineCustomFieldPairsByLineId(businessId, userId, "sales_credit_note_line", record.lines.map((l) => l.id), { forPdf: true });
    salesLines = storedSalesLines(record.note, record.lines);
    rows = pricedRows(record.lines, record.note, creditLineFields);
  } else if (documentType === "debit-note") {
    const record = getDebitNote(businessId, userId, documentId);
    if (!record) throw new Error("Debit note not found");
    currency = record.note.currencyCode;
    title = "DEBIT NOTE";
    number = record.note.debitNoteNumber;
    status = (record.note as any).documentStatus;
    partyLabel = "SUPPLIER";
    partyName = record.note.supplierName;
    const supplier = getSupplier(businessId, userId, String(record.note.supplierId));
    partyAddress = (supplier && formatPartyAddress(supplier)) || undefined;
    partyTrn = supplier?.trn || undefined;
    partyEmail = supplier?.email || undefined;
    partyPhone = supplier?.phone || undefined;
    docNotes = (record.note as any).notes || undefined;
    docTerms = (record.note as any).terms || undefined;
    dateLabel = formatDate(record.note.debitNoteDate);
    if (record.note.taxDate && record.note.taxDate !== record.note.debitNoteDate) supplyDate = formatDate(record.note.taxDate);
    supplyDateLabel = "Tax date";
    const { purchaseInvoiceNumber: internalNumber, supplierInvoiceNumber, purchaseInvoiceDate } = record.note;
    // The number on the supplier's own paper: the note goes to him.
    const billName = internalNumber ? purchaseDocumentName({ supplierInvoiceNumber, internalNumber }) : null;
    if (record.note.reference?.trim() !== billName) addReference(SUPPLIER_NOTE_NUMBER, record.note.reference);
    if (billName) {
      dueLabel = "Invoice";
      dueValue = purchaseInvoiceDate ? `${billName} (${formatDate(purchaseInvoiceDate)})` : billName;
    }
    const base = convertDocumentLinesToBase(record.lines, rateSnapshot(record.note.exchangeRateToBase));
    foreignDetail = inBase({ rate: record.note.exchangeRateToBase, rateSource: { source: record.note.exchangeRateSource, date: formatDate(record.note.exchangeRateDate) }, baseTotalMinor: base.baseTotalMinor, baseTaxMinor: base.baseTotalMinor - base.baseSubtotalMinor });
    ownVatBaseMinor = base.baseTaxMinor - (base.baseTotalMinor - base.baseSubtotalMinor);
    if ((record.note as any).reason) { docSubject = String((record.note as any).reason); subjectLabel = "Reason"; }
    subtotalMinor = record.note.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.note, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.note));
    taxMinor = record.note.taxMinor;
    totalMinor = record.note.totalMinor;
    const debitLineFields = getLineCustomFieldPairsByLineId(businessId, userId, "debit_note_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = pricedRows(record.lines, record.note, debitLineFields);
  } else if (documentType === "sales-quote") {
    const record = getSalesQuote(businessId, userId, documentId);
    if (!record) throw new Error("Quote not found");
    currency = record.quote.currencyCode;
    title = DOCUMENT_WORDS.quotation;
    number = record.quote.quoteNumber;
    status = (record.quote as any).documentStatus;
    partyName = record.customer.name;
    partyAddress =
      formatPartyAddress(record.customer) ||
      undefined;
    partyTrn = record.customer.trn || undefined;
    partyEmail = record.customer.email || undefined;
    partyPhone = record.customer.phone || undefined;
    docNotes = record.quote.notes || undefined;
    docTerms = record.quote.terms || undefined;
    docSubject = record.quote.subject || undefined;
    dateLabel = formatDate(record.quote.quoteDate);
    if (record.quote.expiryDate) {
      dueLabel = "Valid until";
      dueValue = formatDate(record.quote.expiryDate);
    }
    addReference("Your ref.", record.quote.reference);
    foreignDetail = inBase({ rate: record.quote.exchangeRateToBase, baseTotalMinor: record.quote.baseTotalMinor });
    subtotalMinor = record.quote.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.quote, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.quote));
    taxMinor = record.quote.taxMinor;
    totalMinor = record.quote.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "sales_quote_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = pricedRows(record.lines, record.quote, lineCfMap);
  } else if (documentType === "sales-proforma" || documentType === "purchase-proforma") {
    const sales = documentType === "sales-proforma";
    const record = sales ? getSalesProforma(businessId, userId, documentId) : getPurchaseProforma(businessId, userId, documentId);
    if (!record) throw new Error("Pro forma invoice not found");
    const proforma = record.proforma;
    const party = "customer" in record ? record.customer : record.supplier;
    currency = proforma.currencyCode;
    title = "PRO FORMA INVOICE";
    titleNote = "Not a tax invoice";
    number = proforma.proformaNumber;
    status = proforma.documentStatus;
    partyLabel = sales ? "BILL TO" : "SUPPLIER";
    partyName = party.name;
    partyAddress = formatPartyAddress(party) || undefined;
    partyTrn = party.trn || undefined;
    partyEmail = party.email || undefined;
    partyPhone = party.phone || undefined;
    docNotes = proforma.notes || undefined;
    docTerms = proforma.terms || undefined;
    docSubject = proforma.subject || undefined;
    dateLabel = formatDate(proforma.proformaDate);
    if (proforma.expiryDate) {
      dueLabel = "Valid until";
      dueValue = formatDate(proforma.expiryDate);
    }
    if (sales) addReference("Your PO no.", proforma.reference);
    else supplierPaper(proforma.reference);
    if (sales) addOwnReferences(record.links.quote?.number, record.links.order?.number);
    else {
      addReference("Our PO no.", record.links.order?.number);
      addReference("Quote no.", record.links.quote?.number);
    }
    foreignDetail = inBase({ rate: proforma.exchangeRateToBase, baseTotalMinor: proforma.baseTotalMinor });
    subtotalMinor = proforma.subtotalMinor;
    documentDiscount = documentDiscountSummary(proforma, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(proforma));
    taxMinor = proforma.taxMinor;
    totalMinor = proforma.totalMinor;
    if (proforma.requestMode !== "full") {
      const label = proformaRequestLabel({ mode: proforma.requestMode, value: proforma.requestValue });
      extraTotals = [
        { label, value: formatMoney(proforma.requestSubtotalMinor, currency) },
        { label: DOCUMENT_WORDS.vat, value: formatMoney(proforma.requestTaxMinor, currency) },
        { label: DOCUMENT_WORDS.amountDue, value: formatMoney(proforma.requestTotalMinor, currency), strong: true },
      ];
      onlyExtraTotals = !proforma.showFullValue;
      wordsMinor = proforma.requestTotalMinor;
    }
    const lineFields = getLineCustomFieldPairsByLineId(businessId, userId, sales ? "sales_proforma_line" : "purchase_proforma_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = pricedRows(record.lines, proforma, lineFields);
  } else if (documentType === "sales-order") {
    const record = getSalesOrder(businessId, userId, documentId);
    if (!record) throw new Error("Sales order not found");
    currency = record.order.currencyCode;
    title = "SALES ORDER";
    number = record.order.orderNumber;
    status = (record.order as any).documentStatus;
    partyName = record.customer.name;
    partyAddress =
      formatPartyAddress(record.customer) ||
      undefined;
    partyTrn = record.customer.trn || undefined;
    partyEmail = record.customer.email || undefined;
    partyPhone = record.customer.phone || undefined;
    docNotes = (record.order as any).notes || undefined;
    docTerms = (record.order as any).terms || undefined;
    docSubject = record.order.subject || undefined;
    dateLabel = formatDate(record.order.orderDate);
    if (record.order.deliveryDate) {
      dueLabel = "Delivery date";
      dueValue = formatDate(record.order.deliveryDate);
    }
    addReference("PO no.", record.order.reference);
    foreignDetail = inBase({ rate: record.order.exchangeRateToBase, baseTotalMinor: record.order.baseTotalMinor });
    subtotalMinor = record.order.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.order, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.order));
    taxMinor = record.order.taxMinor;
    totalMinor = record.order.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "sales_order_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = pricedRows(record.lines, record.order, lineCfMap);
  } else if (documentType === "purchase-quote") {
    const record = getPurchaseQuote(businessId, userId, documentId);
    if (!record) throw new Error("Purchase quote not found");
    currency = record.quote.currencyCode;
    title = isPriceRequest(record.quote) ? "REQUEST FOR QUOTATION" : "PURCHASE QUOTE";
    number = record.quote.quoteNumber;
    supplierPaper(record.quote.reference);
    docSubject = record.quote.subject || undefined;
    status = (record.quote as any).documentStatus;
    partyLabel = "SUPPLIER";
    partyName = record.supplier.name;
    partyAddress = formatPartyAddress(record.supplier) || undefined;
    partyTrn = record.supplier.trn || undefined;
    partyEmail = record.supplier.email || undefined;
    partyPhone = record.supplier.phone || undefined;
    docNotes = (record.quote as any).notes || undefined;
    docTerms = (record.quote as any).terms || undefined;
    dateLabel = formatDate(record.quote.quoteDate);
    if (record.quote.expiryDate) {
      dueLabel = "Valid until";
      dueValue = formatDate(record.quote.expiryDate);
    }
    foreignDetail = inBase({ rate: record.quote.exchangeRateToBase, baseTotalMinor: record.quote.baseTotalMinor });
    subtotalMinor = record.quote.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.quote, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.quote));
    taxMinor = record.quote.taxMinor;
    totalMinor = record.quote.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "purchase_quote_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = pricedRows(record.lines, record.quote, lineCfMap);
  } else if (documentType === "delivery-note" || documentType === "goods-receipt") {
    const sales = documentType === "delivery-note";
    const delivery = sales ? getDeliveryNote(businessId, userId, documentId) : null;
    const receipt = sales ? null : getGoodsReceipt(businessId, userId, documentId);
    const header = delivery?.delivery ?? receipt?.receipt;
    const lines = delivery?.lines ?? receipt?.lines;
    if (!header || !lines) throw new Error(sales ? "Delivery note not found" : "Goods receipt not found");
    const party = sales ? getCustomer(businessId, userId, String(header.customer_id)) : getSupplier(businessId, userId, String(header.supplier_id));
    if (header.currency_code) currency = String(header.currency_code);
    title = sales ? "DELIVERY NOTE" : "GOODS RECEIPT";
    number = String(sales ? header.delivery_number : header.receipt_number);
    status = String(header.document_status);
    partyLabel = sales ? "DELIVER TO" : "SUPPLIER";
    partyName = String(sales ? header.customer_name : header.supplier_name);
    partyAddress = (party && formatPartyAddress(party)) || undefined;
    partyEmail = party?.email || undefined;
    partyPhone = party?.phone || undefined;
    dateLabel = formatDate(String(header.date));
    if (sales) addReference("PO no.", header.reference);
    else supplierPaper(header.reference);
    if (sales) addOwnReferences(header.quote_number, header.order_number);
    else {
      addReference("Quote no.", header.quote_name);
      addReference("PO no.", header.order_number);
    }
    // It can be on an invoice that is still a draft: a draft number is not printed.
    addReference("Invoice no.", header.invoice_status === "posted" ? (sales ? header.invoice_number : purchaseDocumentName({ supplierInvoiceNumber: header.supplier_invoice_number as string | null, internalNumber: String(header.internal_number) })) : null);
    if (header.updates_stock && header.location_name) addReference("Location", String(header.location_name));
    docSubject = (header.subject as string | null) || undefined;
    docNotes = header.notes || undefined;
    docTerms = (header.terms as string | null) || undefined;
    ({ contentSections, termsSections } = printableDocumentSections({ contentSections: header.content_sections, termsSections: header.terms_sections }));
    taxMinor = 0;
    const lineFields = getLineCustomFieldPairsByLineId(businessId, userId, sales ? "delivery_note_line" : "goods_receipt_line", lines.map((line) => String(line.id)), { forPdf: true });
    // Prices as typed on the lines (off on the PDF until ticked); never what the stock cost. Those of a goods receipt are purchase prices.
    costsHidden = !sales && !maySeeCosts(businessId, userId);
    rows = lines.map((line) => {
      const price = sales ? line.unit_price_minor : costsHidden ? null : line.unit_cost_minor;
      const priceMinor = price == null ? null : Number(price);
      const amountMinor = priceMinor == null ? 0 : multiplyMoneyByQuantity(priceMinor, Number(line.quantity_micros));
      totalMinor += amountMinor;
      return {
        description: String(line.description),
        ...formattedDescription({ description: String(line.description), descriptionRich: line.description_rich as string | null }),
        quantity: quantityMicrosToInput(Number(line.quantity_micros)),
        unit: unitCodeOf(line),
        unitPrice: priceMinor == null ? "" : formatMoney(priceMinor, currency),
        amount: priceMinor == null ? "" : formatMoney(amountMinor, currency),
        project: (line.project_name as string | null) || undefined,
        customFields: lineFields.get(String(line.id)),
      };
    });
    subtotalMinor = totalMinor;
  } else if (documentType === "sales-receipt") {
    const record = getReceipt(businessId, userId, documentId);
    if (!record) throw new Error("Receipt not found");
    currency = String(record.receipt.currency_code);
    title = "RECEIPT";
    number = String(record.receipt.receipt_number);
    status = String(record.receipt.document_status);
    partyLabel = "RECEIVED FROM";
    partyName = String(record.receipt.customer_name);
    const customer = getCustomer(businessId, userId, String(record.receipt.customer_id));
    partyAddress = (customer && formatPartyAddress(customer)) || undefined;
    partyEmail = customer?.email || undefined;
    partyPhone = customer?.phone || undefined;
    dateLabel = formatDate(String(record.receipt.date));
    addReference("Reference", record.receipt.reference);
    if (record.receipt.bank_account_name) {
      dueLabel = "Account";
      dueValue = String(record.receipt.bank_account_name);
    }
    foreignDetail = inBase({ rate: record.receipt.exchange_rate_to_base, rateSource: { source: record.receipt.exchange_rate_source, date: formatDate(record.receipt.exchange_rate_date) } });
    subtotalMinor = Number(record.receipt.amount_minor);
    taxMinor = 0;
    totalMinor = Number(record.receipt.amount_minor);

    const refunds = getBusinessDb(businessId, userId).sqlite.prepare(
      `SELECT refund_number, date, amount_minor FROM ${REFUND_LINES.customer} WHERE receipt_id = ? AND document_status = 'posted' ORDER BY date, refund_number`,
    ).all(documentId) as { refund_number: string; date: string; amount_minor: number }[];
    rows = settlementRows({
      formatDate,
      allocations: record.allocations.map((alloc) => ({
        description: `Invoice ${alloc.invoice_number}`,
        note: alloc.invoice_subject || undefined,
        amountMinor: paidPart(record.receipt, alloc),
      })),
      refunds,
      totalMinor,
      allocatedMinor: Number(record.receipt.total_allocated_minor) - Number(record.receipt.closed_minor),
      emptyLabel: record.receipt.description || "Payment received",
      currency,
    });
    // The description is the line itself when nothing is settled yet; else a note.
    if (record.receipt.description !== rows[0].description) docNotes = record.receipt.description || undefined;
  } else if (documentType === "supplier-payment") {
    const record = getSupplierPayment(businessId, userId, documentId);
    if (!record) throw new Error("Payment not found");
    currency = String(record.payment.currency_code);
    title = "PAYMENT";
    number = String(record.payment.payment_number);
    status = String(record.payment.document_status);
    partyLabel = "PAID TO";
    partyName = String(record.payment.supplier_name);
    const supplier = getSupplier(businessId, userId, String(record.payment.supplier_id));
    partyAddress = (supplier && formatPartyAddress(supplier)) || undefined;
    partyEmail = supplier?.email || undefined;
    partyPhone = supplier?.phone || undefined;
    dateLabel = formatDate(String(record.payment.date));
    addReference("Reference", record.payment.reference);
    if (record.payment.bank_account_name) {
      dueLabel = "Paid from";
      dueValue = String(record.payment.bank_account_name);
    }
    foreignDetail = inBase({ rate: record.payment.exchange_rate_to_base, rateSource: { source: record.payment.exchange_rate_source, date: formatDate(record.payment.exchange_rate_date) } });
    subtotalMinor = Number(record.payment.amount_minor);
    taxMinor = 0;
    totalMinor = Number(record.payment.amount_minor);

    const refunds = getBusinessDb(businessId, userId).sqlite.prepare(
      `SELECT refund_number, date, amount_minor FROM ${REFUND_LINES.supplier} WHERE supplier_payment_id = ? AND document_status = 'posted' ORDER BY date, refund_number`,
    ).all(documentId) as { refund_number: string; date: string; amount_minor: number }[];
    rows = settlementRows({
      formatDate,
      allocations: record.allocations.map((alloc) => {
        // The number on the supplier's own invoice, which they know it by; ours under it.
        const bill = { supplierInvoiceNumber: alloc.supplier_invoice_number as string | null, internalNumber: String(alloc.internal_number) };
        const own = ownPurchaseNumber(bill);
        return {
          description: `Invoice ${purchaseDocumentName(bill)}`,
          note: [own ? `Our no. ${own}` : "", alloc.invoice_subject].filter(Boolean).join("\n") || undefined,
          amountMinor: paidPart(record.payment, alloc),
        };
      }),
      refunds,
      totalMinor,
      allocatedMinor: Number(record.payment.total_allocated_minor) - Number(record.payment.closed_minor),
      emptyLabel: record.payment.description || "Payment made",
      currency,
    });
    if (record.payment.description !== rows[0].description) docNotes = record.payment.description || undefined;
  } else if (documentType === "customer-refund" || documentType === "supplier-refund") {
    // Money out to a customer prints as a payment, money back from a supplier as a receipt (document-capabilities.ts).
    const toCustomer = documentType === "customer-refund";
    const record = getRefund(businessId, userId, toCustomer ? "customer" : "supplier", documentId);
    if (!record) throw new Error("Refund not found");
    const { refund } = record;
    currency = refund.currency_code;
    title = toCustomer ? "PAYMENT" : "RECEIPT";
    number = refund.refund_number;
    status = refund.document_status;
    partyLabel = toCustomer ? "PAID TO" : "RECEIVED FROM";
    partyName = refund.party_name;
    const party = toCustomer ? getCustomer(businessId, userId, refund.party_id) : getSupplier(businessId, userId, refund.party_id);
    partyAddress = (party && formatPartyAddress(party)) || undefined;
    partyEmail = party?.email || undefined;
    partyPhone = party?.phone || undefined;
    dateLabel = formatDate(refund.date);
    addReference("Reference", refund.reference);
    dueLabel = toCustomer ? "Paid from" : "Account";
    dueValue = refund.bank_account_name;
    foreignDetail = inBase({ rate: refund.exchange_rate_to_base, rateSource: { source: refund.exchange_rate_source, date: formatDate(refund.exchange_rate_date) } });
    subtotalMinor = totalMinor = refund.amount_minor;
    const note = toCustomer ? "Credit note" : "Debit note";
    rows = record.lines.map((line) => amountLine(`${line.kind === "note" ? note : "Overpayment on"} ${line.number}`, line.amountMinor, currency));
    docNotes = refund.description || undefined;
  } else if (documentType === "money-in" || documentType === "money-out") {
    const moneyIn = documentType === "money-in";
    const record = getBankTransaction(businessId, userId, documentId);
    if (!record || record.transaction.type !== (moneyIn ? "money_in" : "money_out") || !hasActionPermission(businessId, userId, scopeOfOtherMoney(businessId, userId, documentId), "view")) throw new Error("Bank transaction not found");
    const { transaction } = record;
    currency = String(transaction.currency_code ?? baseCurrency);
    title = moneyIn ? "RECEIPT" : "PAYMENT";
    number = String(transaction.transaction_number);
    status = String(transaction.document_status);
    partyLabel = moneyIn ? "RECEIVED FROM" : "PAID TO";
    partyName = String(transaction.contact_name ?? "");
    dateLabel = formatDate(String(transaction.date));
    addReference("Reference", transaction.reference);
    dueLabel = moneyIn ? "Account" : "Paid from";
    dueValue = String(transaction.bank_account_name);
    foreignDetail = inBase({ rate: transaction.exchange_rate_to_base, rateSource: { source: transaction.exchange_rate_source, date: formatDate(String(transaction.exchange_rate_date ?? transaction.date)) } });
    subtotalMinor = totalMinor = Number(transaction.total_minor);
    // What was paid, VAT included; the accounts behind the lines are ours to know.
    rows = record.lines.map((line) => amountLine(String(line.description), Number(line.gross_amount_minor), currency));
    if (transaction.description !== rows[0]?.description) docNotes = String(transaction.description);
  } else if (documentType === "payslip") {
    const record = getPayslipWithLines(businessId, userId, documentId);
    if (!record) throw new Error("Payslip not found");
    currency = baseCurrency;
    title = record.payslip.lastDay ? "FINAL PAYSLIP" : "PAYSLIP";
    number = record.payslip.payslipNumber;
    status = record.payslip.documentStatus;
    partyLabel = "EMPLOYEE";
    partyName = record.employee.name;
    partyDetails = employeeDetails(record.payslip.documentStatus === "draft" ? record.employee : { ...record.employee, joiningDate: record.payslip.joiningDate }, formatDate, record.payslip.lastDay);
    docNotes = record.payslip.notes || undefined;
    dateLabel = formatDate(record.payslip.date);
    dueLabel = "Pay period";
    dueValue = periodLabel(record.payslip.period);
    // Gross earnings, less the deductions, is the net pay.
    subtotalMinor = record.payslip.grossAmountMinor;
    subtotalLabel = "Gross earnings";
    if (record.payslip.deductionsMinor > 0) deductionsMinor = record.payslip.deductionsMinor;
    taxMinor = 0;
    totalMinor = record.payslip.netAmountMinor;
    const payLine = (description: string, amountMinor: number, sign = "") => ({ ...amountLine(description, amountMinor, currency), amount: `${sign}${formatMoney(amountMinor, currency)}` });
    const of = (type: string, sign?: string) => record.lines.filter((line) => line.type === type).map((line) => payLine(line.description, line.amountMinor, sign));
    const earnings = of("earnings");
    rows = [...(earnings.length || !record.payslip.grossAmountMinor ? earnings : [payLine("Salary", record.payslip.grossAmountMinor)]), ...of("deduction", "-")];
    // The lines and totals above serve custom HTML templates; the page prints this table.
    const plain = (amountMinor: number) => formatAmount(amountMinor, currency);
    const side = (type: string) => record.lines.filter((line) => line.type === type).map((line) => ({ label: line.description, amount: plain(line.amountMinor) }));
    payslip = {
      currencyCode: currency,
      earnings: side("earnings").length ? side("earnings") : [{ label: "Salary", amount: plain(record.payslip.grossAmountMinor) }],
      deductions: side("deduction"),
      gross: plain(record.payslip.grossAmountMinor), totalDeductions: plain(record.payslip.deductionsMinor), net: plain(record.payslip.netAmountMinor),
      advances: record.advances.map((row) => ({ number: row.advanceNumber, date: formatDate(row.date), amount: plain(row.amountMinor), deducted: plain(row.deductedMinor), balance: plain(row.balanceAfterMinor) })),
      payments: [...(record.payslip.settledMinor ? [{ date: "", from: "Paid earlier", amount: plain(record.payslip.settledMinor) }] : []), ...record.payments.filter((row) => !row.isDraft).map((row) => ({ date: formatDate(row.date), from: row.isCash ? "Cash" : row.accountName, amount: plain(row.amountMinor) }))],
      toPay: record.payslip.balanceMinor > 0 ? plain(record.payslip.balanceMinor) : "",
      yearToDate: { gross: plain(record.yearToDate.grossMinor), deductions: plain(record.yearToDate.deductionsMinor), net: plain(record.yearToDate.netMinor) },
    };
  } else if (documentType === "employee-advance") {
    const record = getAdvance(businessId, userId, documentId);
    const employee = record && getEmployee(businessId, userId, record.advance.employeeId);
    if (!record || !employee) throw new Error("Advance not found");
    const { advance } = record;
    currency = baseCurrency;
    title = "SALARY ADVANCE";
    number = advance.advanceNumber;
    status = advance.status;
    partyLabel = "EMPLOYEE";
    partyName = employee.name;
    partyDetails = employeeDetails(employee, formatDate);
    dateLabel = formatDate(advance.date);
    if (advance.bankAccountName) {
      dueLabel = "Paid from";
      dueValue = advance.bankAccountName;
    }
    addReference("Reference", advance.reference);
    docNotes = advance.notes || undefined;
    subtotalMinor = totalMinor = advance.amountMinor;
    rows = [{ description: "Salary advance", quantity: "1", unitPrice: formatMoney(advance.amountMinor, currency), amount: formatMoney(advance.amountMinor, currency) }];
    const each = advance.monthlyDeductionMinor;
    consent = {
      text: each && each < advance.amountMinor
        ? `I received this advance and agree that ${formatMoney(each, currency)} is deducted from my salary every month, starting with ${periodLabel(advance.deductFrom)}, until it is paid back in full. No interest is charged.`
        : `I received this advance and agree that it is deducted from my salary, starting with ${periodLabel(advance.deductFrom)}. No interest is charged.`,
      signer: `${employee.name}, signature`,
    };
  } else {
    throw new Error(`Unsupported document type: ${documentType}`);
  }

  // Header custom fields flagged "show on PDF", for every document type that has them.
  const headerFieldEntity = HEADER_CUSTOM_FIELD_ENTITY[documentType as keyof typeof HEADER_CUSTOM_FIELD_ENTITY];
  if (headerFieldEntity) {
    customFields = getCustomFieldPairsForEntity(businessId, userId, headerFieldEntity, documentId, { forPdf: true });
  }

  let company = companyDetails(null, businessName);
  let accountHolder = businessName;
  try {
    const profile = getBusinessProfile(businessId, userId);
    company = companyDetails(profile, businessName, documentType === "sales-invoice" || documentType === "sales-credit-note");
    accountHolder = profile.legalName || profile.tradingName || businessName;
  } catch {
    /* fallback to businessName */
  }

  if (sellerFrozen) {
    company = { ...company, companyName: snapshotSellerName || company.companyName, companyAddress: snapshotSellerAddress, sellerTrn: snapshotSellerTrn };
  } else if (company.sellerTrn && !sellerTrnOn(getBusinessDb(businessId, userId).sqlite, getBusinessTodayIso())) {
    company = { ...company, sellerTrn: undefined };
  }
  // Whenever something was paid, before or after the invoice, the paper says what came in and what is
  // left to pay, as the invoice's page does: one sent again must not ask for the whole amount. Credit
  // used on it, of its own credit notes too, stands apart from money.
  if (documentType === "sales-invoice") {
    const { receivedMinor, creditedMinor } = settledForInvoice(getBusinessDb(businessId, userId).sqlite, documentId);
    if (status === "posted" && (receivedMinor || creditedMinor)) {
      extraTotals = [
        ...(receivedMinor ? [{ label: DOCUMENT_WORDS.received, value: formatMoney(receivedMinor, currency), paid: true }] : []),
        ...(creditedMinor ? [{ label: DOCUMENT_WORDS.credited, value: formatMoney(creditedMinor, currency), paid: true }] : []),
        { label: DOCUMENT_WORDS.balanceDue, value: formatMoney(Math.max(0, totalMinor - receivedMinor - creditedMinor), currency), strong: true, paid: true },
      ];
    }
  }

  // UAE VAT: where the customer accounts for the VAT (reverse charge), the tax invoice must say so
  // and name the provision. Executive Regulation (Cabinet Decision 52 of 2017, as amended up to
  // Cabinet Decision 149 of 2026) Art. 59(1)(l); the reverse charge is Art. 48 of Federal
  // Decree-Law No. 8 of 2017 (Clause 3: domestic supplies of designated goods), as the Regulation
  // itself cites it (Arts. 27(4), 59(5)). Source: MoF consolidated text,
  // https://tax.gov.ae/datafolder/Files/Legislation/2026/Law-No-8-of-2017-and-its-amendments--09-2026.pdf
  // (checked 2026-12-15). Printed on credit notes too, so a note correcting such an invoice says the same.
  const reverseChargeIds = [...new Set(salesTaxCodeIds.filter((id): id is string => Boolean(id)))];
  const reverseCharge = canPrint(documentType, "reverseCharge") && reverseChargeIds.length > 0 && Boolean(
    getBusinessDb(businessId, userId).sqlite
      .prepare(`SELECT 1 FROM tax_codes WHERE vat_category = 'reverse_charge' AND id IN (${reverseChargeIds.map(() => "?").join(",")}) LIMIT 1`)
      .get(...reverseChargeIds),
  );

  // UAE VAT: a supplier with a TRN issues "Tax Invoice" / "Tax Credit Note".
  // Not where every line is exempt or outside VAT (VAT law Art. 65(1): a tax invoice is for taxable supplies): the e-invoice's own rule.
  const taxPaper = Boolean(company.sellerTrn) && (documentType === "sales-invoice" || documentType === "sales-credit-note")
    && !isOutOfScopeType(documentTypeCode(documentType === "sales-invoice" ? "invoice" : "credit_note", salesTaxCodeIds.map((id) => pintVatCategory(taxCodes.get(id ?? "")?.vat_category as VatCategory | null | undefined) ?? "O")));
  if (taxPaper) title = documentType === "sales-invoice" ? "TAX INVOICE" : "TAX CREDIT NOTE";
  // A tax invoice in another currency shows the amount payable of each line in AED too (Executive
  // Regulation Art. 59(1)(h)): the figures of its e-invoice.
  if (taxPaper && salesLines && currency !== baseCurrency && baseCurrency === "AED" && hasRate(salesLines.header.exchange_rate_to_base)) {
    const inAed = aedLineAmounts(salesLines.header, salesLines.rows, currencyDecimals());
    const alreadyInAed = alreadyMinor.map((minor) => convertToBase(minor, currencyDecimals(), getCurrencyMinorUnit(baseCurrency), salesLines!.header.exchange_rate_to_base));
    rows = rows.map((row, index) => ({ ...row, baseAmount: formatMoney(index < inAed.length ? inAed[index].net + inAed[index].tax + alreadyInAed[index] : -addMinor(alreadyInAed), baseCurrency) }));
  }

  // UAE VAT, Executive Regulation Art. 60(1)(e) (as amended to Cabinet Decision 149 of 2026; MoF consolidated text
  // checked 2026-12-15): a tax credit note shows the value of the supply on the tax invoice, the correct value, the
  // difference and the VAT on it in AED. After an earlier credit note on the same invoice, "the value on the tax
  // invoice" is the value it left: earlier means posted (void ones never count) before this note was posted (its
  // posted_at; rows from before posted_at existed fall back to created_at); a draft counts every posted note.
  // A foreign-currency note shows all four in AED: the base amounts stored when each document was posted (each line
  // converted at the invoice's stored rate and rounded to the fils, ROUND_HALF_UP, convertDocumentLinesToBase), so
  // the rows add up to the amounts in the ledger and the VAT return.
  if (creditBasis && title === "TAX CREDIT NOTE") {
    const { note, invoice, foreign } = creditBasis;
    const postedAt = note.documentStatus === "draft" ? null : (note.postedAt ?? note.createdAt);
    const earlier = getBusinessDb(businessId, userId).sqlite.prepare(
      `SELECT COALESCE(SUM(subtotal_minor), 0) AS net, COALESCE(SUM(base_subtotal_minor), 0) AS baseNet, COUNT(*) AS n FROM sales_credit_notes
       WHERE source_invoice_id = ? AND id <> ? AND document_status = 'posted'
         AND (? IS NULL OR COALESCE(posted_at, created_at) < ? OR (COALESCE(posted_at, created_at) = ? AND (created_at, rowid) < (SELECT own.created_at, own.rowid FROM sales_credit_notes own WHERE own.id = ?)))`,
    ).get(invoice.id, documentId, postedAt, postedAt, postedAt, documentId) as { net: number; baseNet: number; n: number };
    const money = foreign ? (minor: number) => formatMoney(minor, baseCurrency) : (minor: number) => formatMoney(minor, currency);
    const shown = foreign ? invoice.baseSubtotalMinor - Number(earlier.baseNet) : invoice.subtotalMinor - Number(earlier.net);
    const difference = foreign ? note.baseSubtotalMinor : note.subtotalMinor;
    const suffix = foreign ? ` (${baseCurrency})` : "";
    creditNoteValues = [
      { label: `${earlier.n > 0 ? "Value on the tax invoice after earlier credit notes" : "Value on the tax invoice"}${suffix}`, value: money(shown) },
      { label: `Correct value${suffix}`, value: money(shown - difference) },
      { label: `Difference${suffix}`, value: money(difference) },
      { label: `VAT on the difference (${baseCurrency})`, value: formatMoney(note.baseTaxMinor, baseCurrency) },
    ];
  }

  // Purchases with reverse charge or import VAT: the supplier charges none of it, so it is no part of the
  // total. The VAT row holds what he charges; a line under the totals says what the rest is.
  let reverseChargeNote = reverseCharge ? REVERSE_CHARGE_NOTE : undefined;
  const ownVatMinor = isPurchase(documentType) && canPrint(documentType, "tax") ? taxMinor - (totalMinor - subtotalMinor) : 0;
  if (ownVatMinor > 0) {
    taxMinor -= ownVatMinor;
    const inBooks = currency !== baseCurrency && ownVatBaseMinor > 0 ? ` (${formatMoney(ownVatBaseMinor, baseCurrency)})` : "";
    reverseChargeNote = `Reverse charge: VAT of ${formatMoney(ownVatMinor, currency)}${inBooks} is not in the total. The buyer reports it and does not pay it to the supplier.`;
  }

  // A revision prints the original date as its date and its own date as "Revised".
  const revisable = ({ "sales-quote": salesQuoteDocument, "purchase-quote": purchaseQuoteDocument, "sales-order": salesOrderDocument, "purchase-order": purchaseOrderDocument } as Record<string, TradeDocumentConfig | undefined>)[documentType];
  const revisionDates = revisable ? tradeDocumentRevisionDates(revisable, businessId, userId, documentId) : null;
  if (revisionDates) dateLabel = formatDate(revisionDates.originalDate);

  // Plain-text terms for custom HTML designs ({{terms}}); the built-in designs print the sections.
  if (!docTerms && termsSections.length) docTerms = termsSectionsToPlainText(termsSections);

  // A value only some types print (document-capabilities.ts), so every printed value has a field to
  // switch it off.
  const printable = <T,>(capability: DocumentCapability, value: T): T | undefined => (canPrint(documentType, capability) ? value : undefined);
  const printedSupplyDate = printable("supplyDate", supplyDate);

  if (!unitChosen) rows = rows.map((row) => ({ ...row, unit: undefined }));

  const data: DocumentTemplateData = {
    ...company,
    invoiceTitle: title,
    invoiceNumber: printedNumber ?? shownNumber(number),
    customerLabel: partyLabel,
    customerName: partyName,
    customerAddress: partyAddress,
    partyDetails,
    customerTrn: partyTrn,
    customerEmail: partyEmail,
    customerPhone: partyPhone,
    subject: docSubject,
    // Never empty when there is a subject ({{subjectLabel}} in custom HTML).
    subjectLabel: docSubject ? (subjectLabel ?? "Subject") : undefined,
    invoiceDate: dateLabel,
    supplyDate: printedSupplyDate,
    supplyDateLabel: printedSupplyDate ? supplyDateLabel : undefined,
    supplyEmirate: printable("supplyEmirate", supplyEmirate),
    dueDate: dueValue,
    dueLabel: dueValue ? dueLabel : undefined,
    revisedDate: revisionDates ? formatDate(revisionDates.revisedDate) : undefined,
    references: references.length ? references : undefined,
    deliveryNotes: printable("deliveryNotes", deliveryNotes),
    lines: rows,
    unitPriceLabel: vatInPrices ? DOCUMENT_WORDS.unitPriceInclVat : DOCUMENT_WORDS.unitPrice,
    amountLabel: vatInAmounts ? DOCUMENT_WORDS.amountInclVat : DOCUMENT_WORDS.amount,
    subtotalLabel,
    subtotal: formatMoney(subtotalMinor + (documentDiscount?.netMinor ?? 0), currency),
    ...(documentDiscount
      ? { discountLabel: documentDiscount.label, discount: formatMoney(documentDiscount.netMinor, currency), taxableAmount: formatMoney(subtotalMinor, currency) }
      : deductionsMinor
        ? { discountLabel: "Deductions", discount: formatMoney(deductionsMinor, currency) }
        : {}),
    tax: formatMoney(taxMinor, currency),
    total: formatMoney(totalMinor, currency),
    ...(costsHidden ? { subtotal: "", tax: "", total: "" } : {}),
    // Stock documents carry no amount to spell out.
    totalInWords: printable("amountInWords", true) ? amountInWords(wordsMinor ?? totalMinor, currency, getCurrencyMinorUnit(currency)) : undefined,
    extraTotals,
    onlyExtraTotals: onlyExtraTotals || undefined,
    creditNoteValues,
    titleNote,
    notes: docNotes,
    terms: docTerms,
    contentSections: contentSections.length ? contentSections : undefined,
    ...(contentSections.some((section) => section.kind === "text" && section.images?.length) ? { imagesPath: documentImagesPath(businessId) } : {}),
    termsSections: termsSections.length ? termsSections : undefined,
    foreignDetail: printable("foreign", foreignDetail),
    reverseChargeNote: printable("reverseCharge", reverseChargeNote),
    customFields: customFields.length ? customFields : undefined,
    payslip,
    consent,
    status,
    noThanks: !thanksOn(documentType, status) || undefined,
    trial: isTrialBusiness(businessId) || undefined,
    bank: printedBankDetails(getBusinessDb(businessId, userId).sqlite, documentType, documentId, (sellerFrozen && snapshotSellerName) || accountHolder),
  };

  return {
    data,
    filename: `${isDraftNumber(number) ? documentTitle(number, title.toLowerCase()) : number}.pdf`,
    number,
    currency,
    title,
    status,
    totalMinor,
  };
}

export function getDocumentViewData(
  businessId: string,
  userId: string,
  businessName: string,
  baseCurrency: string,
  requestedType: string,
  documentId: string,
  /** Statements only: the period and currency. */
  options?: StatementOptions,
): DocumentViewBundle {
  const documentType = canonicalDocumentType(requestedType);
  const extracted = buildDocumentTemplateData(
    businessId,
    userId,
    businessName,
    baseCurrency,
    documentType,
    documentId,
    options,
  );

  const settings = getDocumentTemplateSettings(businessId, userId, documentType, documentId);
  const variant = resolveDocumentVariant(documentType, settings, extracted.data);
  const pdfUrl = `/api/businesses/${businessId}/documents/${documentType}/${documentId}/pdf${options ? statementQuery(options) : ""}`;
  const fieldState = getDocumentFieldOverrides(businessId, userId, documentType, documentId);

  return {
    ...extracted,
    settings,
    variant,
    documentType,
    documentId,
    pdfUrl,
    templatePicker: {
      businessId,
      documentType,
      documentId,
      module: getDocumentPdfModule(documentType),
      ...(canPrint(documentType, "bankAccount") && !extracted.data.bank ? { missingBank: missingBankDetails(getBusinessDb(businessId, userId).sqlite, documentType, documentId) } : {}),
      ...getDocumentTemplateOptions(businessId, userId, documentType, documentId),
      fieldOverrides: fieldState.overrides,
      templateStamp: fieldState.templateStamp,
      templateFields: fieldState.templateFields,
      templateOptions: fieldState.templateOptions,
      templateGaps: fieldState.templateGaps,
    },
  };
}
