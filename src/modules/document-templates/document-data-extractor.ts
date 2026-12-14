import { isTrialBusiness } from "@/core/permissions/account-state";
import { printedBankDetails } from "./bank-details";
import { parseContentSections, parseDocumentTermsSections, printableContentSections, printableTermsSections, termsSectionsToPlainText, type ContentSection, type DocumentTermsSection } from "@/modules/document-sections/sections";
import { documentDiscountSummary, lineDocumentDiscountGross } from "@/modules/accounting/calculations/document-pricing";
import { getBusinessDb } from "@/core/db/business";
import { formatDate, formatMajorMoney, formatMoney, getCurrencyMinorUnit } from "@/core/format";
import { amountInWords } from "@/lib/amount-in-words";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { formatPartyAddress } from "@/modules/shared/party-identity";
import { getPurchaseInvoice } from "@/modules/purchase-invoices/purchase-invoice-service";
import { getPurchaseOrder } from "@/modules/purchase-orders/purchase-order-service";
import { getCreditNote } from "@/modules/sales-credit-notes/credit-note-service";
import { getInvoice } from "@/modules/sales-invoices/invoice-service";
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
import { getDebitNote } from "@/modules/debit-notes/debit-note-service";
import { getReceipt } from "@/modules/receipts/receipt-service";
import { getSupplierPayment } from "@/modules/supplier-payments/supplier-payment-service";
import { getPayslipWithLines } from "@/modules/payroll/services/payroll-service";
import { averageUnitCostMicros, formatUnitCostMicros } from "@/modules/inventory/inventory-valuation";
import { getCustomFieldPairsForEntity, getLineCustomFieldPairsByLineId } from "@/modules/custom-fields/custom-field-service";
import { HEADER_CUSTOM_FIELD_ENTITY } from "@/modules/documents/document-extras-input";
import { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { getDocumentTemplateOptions, getDocumentTemplateSettings } from "./template-service";
import type { DocumentTemplatePickerData } from "./components/document-template-picker";
import { getDocumentPdfModule } from "@/core/permissions/document-pdf-access";
import { type TemplateSettings } from "./template-settings";
import type { DocumentTemplateData, DocumentTemplateVariant } from "./types";
import { resolveDocumentVariant } from "./document-variant";
export { resolveDocumentVariant };

export interface ExtractedDocumentData {
  data: DocumentTemplateData;
  filename: string;
  number: string;
  currency: string;
  title: string;
  status?: string;
  totalMinor: number;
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

/**
 * Lines of a receipt / supplier payment: what it settled, what was refunded
 * from it, and the credit still left (amount − allocated − refunded).
 */
function settlementRows(input: {
  allocations: { description: string; note?: string; amountMinor: number }[];
  refunds: { refund_number: string; date: string; amount_minor: number }[];
  totalMinor: number;
  allocatedMinor: number;
  creditLabel: string;
  emptyLabel: string;
  currency: string;
}) {
  const line = (description: string, amountMinor: number, note?: string) => ({
    description, note, quantity: "1", unitPrice: formatMoney(amountMinor, input.currency), amount: formatMoney(amountMinor, input.currency),
  });
  if (!input.allocations.length && !input.refunds.length) return [line(input.emptyLabel, input.totalMinor)];
  const refundedMinor = input.refunds.reduce((sum, r) => sum + Number(r.amount_minor), 0);
  const creditMinor = input.totalMinor - input.allocatedMinor - refundedMinor;
  return [
    ...input.allocations.map((a) => line(a.description, a.amountMinor, a.note)),
    ...input.refunds.map((r) => line(`Refunded ${r.refund_number} (${formatDate(r.date)})`, Number(r.amount_minor))),
    ...(creditMinor > 0 ? [line(input.creditLabel, creditMinor)] : []),
  ];
}

export function buildDocumentTemplateData(
  businessId: string,
  userId: string,
  businessName: string,
  baseCurrency: string,
  documentType: string,
  documentId: string
): ExtractedDocumentData {
  let currency = baseCurrency;
  let title = "";
  let number = "";
  let partyLabel = "BILL TO";
  let partyName = "";
  let partyAddress: string | undefined = undefined;
  let partyTrn: string | undefined = undefined;
  let partyEmail: string | undefined = undefined;
  let partyPhone: string | undefined = undefined;
  let partyHref: string | undefined = undefined;
  let docNotes: string | undefined = undefined;
  let docTerms: string | undefined = undefined;
  let contentSections: ContentSection[] = [];
  let termsSections: DocumentTermsSection[] = [];
  let dateLabel = "";
  let dueLabel: string | undefined = undefined;
  let foreignDetail: string | undefined = undefined;
  let status: string | undefined = undefined;
  let subtotalMinor = 0;
  let documentDiscount: { netMinor: number; label: string } | null = null;
  let taxMinor = 0;
  let totalMinor = 0;
  // A pro forma: the advance asked for, under the totals (or in their place), and the amount spelt out.
  let extraTotals: DocumentTemplateData["extraTotals"];
  let onlyExtraTotals = false;
  let titleNote: string | undefined = undefined;
  let wordsMinor: number | null = null;
  // Unit codes for line units (unit_id on every document line table).
  const unitCodes = new Map((getBusinessDb(businessId, userId).sqlite.prepare("SELECT id, code FROM units_of_measure").all() as { id: string; code: string }[]).map((unit) => [unit.id, unit.code]));
  const unitCodeOf = (line: unknown) => {
    const record = line as { unitId?: string | null; unit_id?: string | null };
    const unitId = record.unitId ?? record.unit_id;
    return unitId ? unitCodes.get(unitId) : undefined;
  };
  let docSubject: string | undefined = undefined;
  let subjectLabel: string | undefined = undefined;
  let rows: Array<{
    description: string;
    note?: string;
    quantity: string;
    unit?: string;
    unitPrice: string;
    amount: string;
    discount?: string;
    tax?: string;
    project?: string;
    customFields?: Array<{ name: string; value: string }>;
  }> = [];
  let customFields: { name: string; value: string }[] = [];
  // The customer's own numbers and our linked documents, printed under the dates.
  const references: { label: string; value: string }[] = [];
  const addReference = (label: string, value: unknown) => {
    const text = typeof value === "string" ? value.trim() : "";
    if (text) references.push({ label, value: text });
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
    partyName = (record.invoice as any).customerLegalName || record.customer.name;
    partyHref = `/b/${businessId}/customers/${record.customer.id}`;
    partyAddress =
      (record.invoice as any).customerAddress ||
      formatPartyAddress(record.customer) ||
      undefined;
    partyTrn = (record.invoice as any).customerTrn || record.customer.trn || undefined;
    partyEmail = record.customer.email || undefined;
    partyPhone = record.customer.phone || undefined;
    docNotes = record.invoice.notes || undefined;
    docTerms = record.invoice.terms || undefined;
    docSubject = record.invoice.subject || undefined;
    dateLabel = formatDate(record.invoice.invoiceDate);
    dueLabel = `Due: ${formatDate(record.invoice.dueDate)}`;
    addReference("PO no.", record.invoice.reference);
    addReference("Order no.", record.linkedOrder?.order_number);
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.invoice.exchangeRateToBase} ${baseCurrency} (${record.invoice.exchangeRateSource}, ${record.invoice.exchangeRateDate}) • Base Total: ${formatMoney(record.invoice.baseTotalMinor, baseCurrency)} • Base VAT: ${formatMoney(record.invoice.baseTaxMinor, baseCurrency)}`;
    }
    subtotalMinor = record.invoice.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.invoice, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.invoice));
    taxMinor = record.invoice.taxMinor;
    totalMinor = record.invoice.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "sales_invoice_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: line.taxCode ? `${line.taxCode.name}` : undefined,
      project: line.project?.name,
      customFields: lineCfMap.get(line.id),
    }));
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
    partyHref = `/b/${businessId}/suppliers/${record.supplier.id}`;
    partyAddress = formatPartyAddress(record.supplier) || undefined;
    partyTrn = record.supplier.trn || undefined;
    partyEmail = record.supplier.email || undefined;
    partyPhone = record.supplier.phone || undefined;
    docNotes = (record.invoice as any).notes || undefined;
    docTerms = (record.invoice as any).terms || undefined;
    dateLabel = formatDate(record.invoice.invoiceDate);
    dueLabel = `Due: ${formatDate(record.invoice.dueDate)}`;
    // The supplier's numbers and our order, under the dates.
    addReference("Supplier invoice no.", record.invoice.supplierInvoiceNumber);
    addReference("PO no.", record.order?.orderNumber);
    addReference("Reference", record.invoice.reference);
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.invoice.exchangeRateToBase} ${baseCurrency} (${record.invoice.exchangeRateSource}, ${record.invoice.exchangeRateDate}) • Base Total: ${formatMoney(record.invoice.baseTotalMinor, baseCurrency)} • Base VAT: ${formatMoney(record.invoice.baseTaxMinor, baseCurrency)}`;
    }
    subtotalMinor = record.invoice.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.invoice, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.invoice));
    taxMinor = record.invoice.taxMinor;
    totalMinor = record.invoice.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "purchase_invoice_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: (line as any).taxCode ? `${(line as any).taxCode.name}` : undefined,
      project: (line as any).project?.name,
      customFields: lineCfMap.get(line.id),
    }));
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
    partyHref = `/b/${businessId}/suppliers/${record.supplier.id}`;
    partyAddress = formatPartyAddress(record.supplier) || undefined;
    partyTrn = record.supplier.trn || undefined;
    partyEmail = record.supplier.email || undefined;
    partyPhone = record.supplier.phone || undefined;
    docNotes = (record.order as any).notes || undefined;
    docTerms = (record.order as any).terms || undefined;
    dateLabel = formatDate((record.order as any).date || (record.order as any).orderDate);
    dueLabel = (record.order as any).expectedDate
      ? `Expected Date: ${formatDate((record.order as any).expectedDate)}`
      : (record.order as any).deliveryDate
      ? `Delivery Date: ${formatDate((record.order as any).deliveryDate)}`
      : undefined;
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.order.exchangeRateToBase} ${baseCurrency} • Base Total: ${formatMoney(record.order.baseTotalMinor, baseCurrency)}`;
    }
    subtotalMinor = record.order.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.order, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.order));
    taxMinor = record.order.taxMinor;
    totalMinor = record.order.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "purchase_order_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: line.taxCode ? `${line.taxCode.name}` : undefined,
      customFields: lineCfMap.get(line.id),
    }));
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
    partyName = (record.note as any).customerLegalName || record.customer.name;
    partyHref = `/b/${businessId}/customers/${record.customer.id}`;
    partyAddress =
      (record.note as any).customerAddress ||
      formatPartyAddress(record.customer) ||
      undefined;
    partyTrn = (record.note as any).customerTrn || record.customer.trn || undefined;
    partyEmail = record.customer.email || undefined;
    partyPhone = record.customer.phone || undefined;
    docNotes = (record.note as any).notes || undefined;
    docTerms = (record.note as any).terms || undefined;
    dateLabel = formatDate(record.note.date);
    dueLabel = `Invoice: ${record.invoice.invoiceNumber} (${formatDate(record.invoice.invoiceDate)})`;
    if ((record.note as any).reason) { docSubject = String((record.note as any).reason); subjectLabel = "Reason"; }
    if (currency !== baseCurrency) {
      foreignDetail = `Original Rate: 1 ${currency} = ${record.note.exchangeRateToBase} ${baseCurrency} (${record.note.exchangeRateSource}, ${record.note.exchangeRateDate}) • Base Carrying Reduction: ${formatMoney(record.note.baseTotalMinor, baseCurrency)} • Base VAT: ${formatMoney(record.note.baseTaxMinor, baseCurrency)}`;
    }
    subtotalMinor = record.note.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.note, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.note));
    taxMinor = record.note.taxMinor;
    totalMinor = record.note.totalMinor;
    const creditLineFields = getLineCustomFieldPairsByLineId(businessId, userId, "sales_credit_note_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: line.taxCode ? `${line.taxCode.name}` : undefined,
      project: line.project?.name,
      customFields: creditLineFields.get(line.id),
    }));
  } else if (documentType === "debit-note") {
    const record = getDebitNote(businessId, userId, documentId);
    if (!record) throw new Error("Debit note not found");
    currency = record.note.currencyCode;
    title = "DEBIT NOTE";
    number = record.note.debitNoteNumber;
    status = (record.note as any).documentStatus;
    partyLabel = "SUPPLIER";
    partyName = record.note.supplierName;
    partyHref = (record.note as any).supplier_id ? `/b/${businessId}/suppliers/${(record.note as any).supplier_id}` : undefined;
    partyAddress = (record.note as any).supplierAddress || undefined;
    partyTrn = (record.note as any).supplierTrn || undefined;
    partyEmail = (record.note as any).supplierEmail || undefined;
    partyPhone = (record.note as any).supplierPhone || undefined;
    docNotes = (record.note as any).notes || undefined;
    docTerms = (record.note as any).terms || undefined;
    dateLabel = formatDate(record.note.debitNoteDate);
    dueLabel = (record.note as any).purchaseInvoiceNumber ? `Bill: ${(record.note as any).purchaseInvoiceNumber}` : undefined;
    if ((record.note as any).reason) { docSubject = String((record.note as any).reason); subjectLabel = "Reason"; }
    subtotalMinor = record.note.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.note, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.note));
    taxMinor = record.note.taxMinor;
    totalMinor = record.note.totalMinor;
    const debitLineFields = getLineCustomFieldPairsByLineId(businessId, userId, "debit_note_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description || "-",
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: (line as any).taxCode ? `${(line as any).taxCode.name}` : undefined,
      customFields: debitLineFields.get(line.id),
    }));
  } else if (documentType === "sales-quote") {
    const record = getSalesQuote(businessId, userId, documentId);
    if (!record) throw new Error("Quote not found");
    currency = record.quote.currencyCode;
    title = "SALES QUOTE";
    number = record.quote.quoteNumber;
    status = (record.quote as any).documentStatus;
    partyName = record.customer.name;
    partyHref = `/b/${businessId}/customers/${record.customer.id}`;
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
    dueLabel = record.quote.expiryDate ? `Valid Until: ${formatDate(record.quote.expiryDate)}` : undefined;
    addReference("Your ref.", record.quote.reference);
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.quote.exchangeRateToBase} ${baseCurrency} • Base Total: ${formatMoney(record.quote.baseTotalMinor, baseCurrency)}`;
    }
    subtotalMinor = record.quote.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.quote, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.quote));
    taxMinor = record.quote.taxMinor;
    totalMinor = record.quote.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "sales_quote_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: line.taxCode ? `${line.taxCode.name}` : undefined,
      project: line.project?.name,
      customFields: lineCfMap.get(line.id),
    }));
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
    partyHref = `/b/${businessId}/${sales ? "customers" : "suppliers"}/${party.id}`;
    partyAddress = formatPartyAddress(party) || undefined;
    partyTrn = party.trn || undefined;
    partyEmail = party.email || undefined;
    partyPhone = party.phone || undefined;
    docNotes = proforma.notes || undefined;
    docTerms = proforma.terms || undefined;
    docSubject = proforma.subject || undefined;
    dateLabel = formatDate(proforma.proformaDate);
    dueLabel = proforma.expiryDate ? `Valid Until: ${formatDate(proforma.expiryDate)}` : undefined;
    addReference(sales ? "Your PO no." : "Supplier pro forma no.", proforma.reference);
    addReference(sales ? "Order no." : "Our PO no.", record.links.order?.number);
    addReference("Quote no.", record.links.quote?.number);
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${proforma.exchangeRateToBase} ${baseCurrency} • Base Total: ${formatMoney(proforma.baseTotalMinor, baseCurrency)}`;
    }
    subtotalMinor = proforma.subtotalMinor;
    documentDiscount = documentDiscountSummary(proforma, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(proforma));
    taxMinor = proforma.taxMinor;
    totalMinor = proforma.totalMinor;
    if (proforma.requestMode !== "full") {
      const label = proformaRequestLabel({ mode: proforma.requestMode, value: proforma.requestValue });
      extraTotals = [
        { label, value: formatMoney(proforma.requestSubtotalMinor, currency) },
        { label: "VAT", value: formatMoney(proforma.requestTaxMinor, currency) },
        { label: "Amount due", value: formatMoney(proforma.requestTotalMinor, currency), strong: true },
      ];
      onlyExtraTotals = !proforma.showFullValue;
      wordsMinor = proforma.requestTotalMinor;
    }
    const lineFields = getLineCustomFieldPairsByLineId(businessId, userId, sales ? "sales_proforma_line" : "purchase_proforma_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount: line.discountType === "percentage" ? `${line.discountValue}%` : line.discountType === "fixed" ? formatMajorMoney(line.discountValue, currency) : undefined,
      tax: line.taxCode ? `${line.taxCode.name}` : undefined,
      project: line.project?.name,
      customFields: lineFields.get(line.id),
    }));
  } else if (documentType === "sales-order") {
    const record = getSalesOrder(businessId, userId, documentId);
    if (!record) throw new Error("Sales order not found");
    currency = record.order.currencyCode;
    title = "SALES ORDER";
    number = record.order.orderNumber;
    status = (record.order as any).documentStatus;
    partyName = record.customer.name;
    partyHref = `/b/${businessId}/customers/${record.customer.id}`;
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
    dueLabel = record.order.deliveryDate ? `Delivery Date: ${formatDate(record.order.deliveryDate)}` : undefined;
    addReference("PO no.", record.order.reference);
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.order.exchangeRateToBase} ${baseCurrency} • Base Total: ${formatMoney(record.order.baseTotalMinor, baseCurrency)}`;
    }
    subtotalMinor = record.order.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.order, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.order));
    taxMinor = record.order.taxMinor;
    totalMinor = record.order.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "sales_order_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: line.taxCode ? `${line.taxCode.name}` : undefined,
      project: line.project?.name,
      customFields: lineCfMap.get(line.id),
    }));
  } else if (documentType === "purchase-quote") {
    const record = getPurchaseQuote(businessId, userId, documentId);
    if (!record) throw new Error("Purchase quote not found");
    currency = record.quote.currencyCode;
    title = "PURCHASE QUOTE";
    number = record.quote.quoteNumber;
    addReference("Supplier quote no.", record.quote.reference);
    docSubject = record.quote.subject || undefined;
    status = (record.quote as any).documentStatus;
    partyLabel = "SUPPLIER";
    partyName = record.supplier.name;
    partyHref = `/b/${businessId}/suppliers/${record.supplier.id}`;
    partyAddress = formatPartyAddress(record.supplier) || undefined;
    partyTrn = record.supplier.trn || undefined;
    partyEmail = record.supplier.email || undefined;
    partyPhone = record.supplier.phone || undefined;
    docNotes = (record.quote as any).notes || undefined;
    docTerms = (record.quote as any).terms || undefined;
    dateLabel = formatDate(record.quote.quoteDate);
    dueLabel = record.quote.expiryDate ? `Valid Until: ${formatDate(record.quote.expiryDate)}` : undefined;
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.quote.exchangeRateToBase} ${baseCurrency} • Base Total: ${formatMoney(record.quote.baseTotalMinor, baseCurrency)}`;
    }
    subtotalMinor = record.quote.subtotalMinor;
    documentDiscount = documentDiscountSummary(record.quote, record.lines);
    ({ contentSections, termsSections } = printableDocumentSections(record.quote));
    taxMinor = record.quote.taxMinor;
    totalMinor = record.quote.totalMinor;
    const lineCfMap = getLineCustomFieldPairsByLineId(businessId, userId, "purchase_quote_line", record.lines.map((l) => l.id), { forPdf: true });
    rows = record.lines.map((line) => ({
      description: line.description,
      quantity: quantityMicrosToInput(line.quantityMicros),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(line.unitPriceMinor, currency),
      amount: formatMoney(line.grossAmountMinor + lineDocumentDiscountGross(line), currency),
      discount:
        (line as any).discountType === "percentage"
          ? `${(line as any).discountValue}%`
          : (line as any).discountType === "fixed"
          ? formatMajorMoney((line as any).discountValue, currency)
          : undefined,
      tax: line.taxCode ? `${line.taxCode.name}` : undefined,
      customFields: lineCfMap.get(line.id),
    }));
  } else if (documentType === "goods-receipt") {
    const record = getGoodsReceipt(businessId, userId, documentId);
    if (!record) throw new Error("Goods Receipt not found");
    title = "GOODS RECEIPT";
    number = String(record.receipt.receipt_number);
    addReference("Delivery note no.", (record.receipt as any).reference);
    addReference("PO no.", (record.receipt as any).order_number);
    addReference("Invoice no.", (record.receipt as any).internal_number);
    partyLabel = "SUPPLIER";
    partyName = String(record.receipt.supplier_name);
    partyHref = (record.receipt as any).supplier_id ? `/b/${businessId}/suppliers/${(record.receipt as any).supplier_id}` : undefined;
    dateLabel = formatDate(String(record.receipt.date));
    dueLabel = `Location: ${String(record.receipt.location_code)} - ${String(record.receipt.location_name)}`;
    docNotes = (record.receipt as any).notes || undefined;
    taxMinor = 0;
    totalMinor = record.lines.reduce((sum, line) => sum + Number(line.value_minor), 0);
    subtotalMinor = totalMinor;
    rows = record.lines.map((line) => ({
      description: `${String(line.sku ?? "")} ${String(line.item_name)}`.trim(),
      quantity: quantityMicrosToInput(Number(line.quantity_micros)),
      unit: unitCodeOf(line),
      unitPrice: formatMoney(Number(line.unit_cost_minor), currency),
      amount: formatMoney(Number(line.value_minor), currency),
    }));
  } else if (documentType === "delivery-note") {
    const record = getDeliveryNote(businessId, userId, documentId);
    if (!record) throw new Error("Delivery Note not found");
    title = "DELIVERY NOTE";
    number = String(record.delivery.delivery_number);
    partyLabel = "DELIVER TO";
    partyName = String(record.delivery.customer_name);
    partyHref = (record.delivery as any).customer_id ? `/b/${businessId}/customers/${(record.delivery as any).customer_id}` : undefined;
    dateLabel = formatDate(String(record.delivery.date));
    dueLabel = `Location: ${String(record.delivery.location_code)} - ${String(record.delivery.location_name)}`;
    addReference("PO no.", record.delivery.reference);
    addReference("Order no.", record.delivery.order_number);
    addReference("Invoice no.", record.delivery.invoice_number);
    docNotes = (record.delivery as any).notes || undefined;
    taxMinor = 0;
    totalMinor = record.lines.reduce((sum, line) => sum + Number(line.value_minor), 0);
    subtotalMinor = totalMinor;
    rows = record.lines.map((line) => ({
      description: `${String(line.sku ?? "")} ${String(line.item_name)}`.trim(),
      quantity: quantityMicrosToInput(Number(line.quantity_micros)),
      unit: unitCodeOf(line),
      unitPrice: formatUnitCostMicros(
        averageUnitCostMicros(Number(line.value_minor), Number(line.quantity_micros)),
        currency
      ),
      amount: formatMoney(Number(line.value_minor), currency),
    }));
  } else if (documentType === "sales-receipt" || documentType === "receipt") {
    const record = getReceipt(businessId, userId, documentId);
    if (!record) throw new Error("Receipt not found");
    currency = String(record.receipt.currency_code);
    title = "RECEIPT";
    number = String(record.receipt.receipt_number);
    status = String(record.receipt.document_status);
    partyLabel = "RECEIVED FROM";
    partyName = String(record.receipt.customer_name);
    partyHref = (record.receipt as any).customer_id ? `/b/${businessId}/customers/${(record.receipt as any).customer_id}` : undefined;
    dateLabel = formatDate(String(record.receipt.date));
    dueLabel = record.receipt.bank_account_name ? `Account: ${String(record.receipt.bank_account_name)}` : undefined;
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.receipt.exchange_rate_to_base} ${baseCurrency} (${record.receipt.exchange_rate_source}, ${record.receipt.exchange_rate_date}) • Base Total: ${formatMoney(record.receipt.base_amount_minor, baseCurrency)}`;
      if (Number(record.receipt.realized_fx_amount_minor) !== 0) {
        foreignDetail += ` • Realized FX: ${formatMoney(record.receipt.realized_fx_amount_minor, baseCurrency)}`;
      }
    }
    docNotes = record.receipt.description ? String(record.receipt.description) : undefined;
    subtotalMinor = Number(record.receipt.amount_minor);
    taxMinor = 0;
    totalMinor = Number(record.receipt.amount_minor);

    const refunds = getBusinessDb(businessId, userId).sqlite.prepare(
      "SELECT refund_number, date, amount_minor FROM customer_refunds WHERE receipt_id = ? AND document_status = 'posted' ORDER BY date, refund_number",
    ).all(documentId) as { refund_number: string; date: string; amount_minor: number }[];
    rows = settlementRows({
      allocations: record.allocations.map((alloc) => ({
        description: `Settlement toward Invoice ${alloc.invoice_number}`,
        note: alloc.invoice_subject || undefined,
        amountMinor: Number(alloc.amount_minor),
      })),
      refunds,
      totalMinor,
      allocatedMinor: Number(record.receipt.total_allocated_minor),
      creditLabel: "Customer credit",
      emptyLabel: record.receipt.description ? String(record.receipt.description) : "Customer Payment Received",
      currency,
    });
  } else if (
    documentType === "purchase-payment" ||
    documentType === "supplier-payment" ||
    documentType === "payment"
  ) {
    const record = getSupplierPayment(businessId, userId, documentId);
    if (!record) throw new Error("Supplier payment not found");
    currency = String(record.payment.currency_code);
    title = "PAYMENT";
    number = String(record.payment.payment_number);
    status = String(record.payment.document_status);
    partyLabel = "PAID TO";
    partyName = String(record.payment.supplier_name);
    partyHref = (record.payment as any).supplier_id ? `/b/${businessId}/suppliers/${(record.payment as any).supplier_id}` : undefined;
    dateLabel = formatDate(String(record.payment.date));
    dueLabel = record.payment.bank_account_name ? `Paid From: ${String(record.payment.bank_account_name)}` : undefined;
    if (currency !== baseCurrency) {
      foreignDetail = `Rate: 1 ${currency} = ${record.payment.exchange_rate_to_base} ${baseCurrency} (${record.payment.exchange_rate_source}, ${record.payment.exchange_rate_date}) • Base Total: ${formatMoney(record.payment.base_amount_minor, baseCurrency)}`;
      if (Number(record.payment.realized_fx_amount_minor) !== 0) {
        foreignDetail += ` • Realized FX: ${formatMoney(record.payment.realized_fx_amount_minor, baseCurrency)}`;
      }
    }
    docNotes = record.payment.description ? String(record.payment.description) : undefined;
    subtotalMinor = Number(record.payment.amount_minor);
    taxMinor = 0;
    totalMinor = Number(record.payment.amount_minor);

    const refunds = getBusinessDb(businessId, userId).sqlite.prepare(
      "SELECT refund_number, date, amount_minor FROM supplier_refunds WHERE supplier_payment_id = ? AND document_status = 'posted' ORDER BY date, refund_number",
    ).all(documentId) as { refund_number: string; date: string; amount_minor: number }[];
    rows = settlementRows({
      allocations: record.allocations.map((alloc) => ({
        description: `Settlement for Supplier Invoice ${alloc.internal_number}`,
        note: alloc.invoice_subject || undefined,
        amountMinor: Number(alloc.amount_minor),
      })),
      refunds,
      totalMinor,
      allocatedMinor: Number(record.payment.total_allocated_minor),
      creditLabel: "Supplier credit",
      emptyLabel: record.payment.description ? String(record.payment.description) : "Supplier Payment Remitted",
      currency,
    });
  } else if (documentType === "payslip") {
    const record = getPayslipWithLines(businessId, userId, documentId);
    if (!record) throw new Error("Payslip not found");
    currency = baseCurrency;
    title = "PAYSLIP";
    number = record.payslip.payslipNumber;
    status = record.payslip.documentStatus;
    partyLabel = "EMPLOYEE";
    partyName = record.employee.name;
    partyHref = `/b/${businessId}/payroll/employees`;
    partyAddress = [record.employee.designation, record.employee.department, record.employee.address].filter(Boolean).join(" • ") || undefined;
    partyEmail = record.employee.email || undefined;
    partyPhone = record.employee.phone || undefined;
    docNotes = record.payslip.notes || undefined;
    dateLabel = formatDate(record.payslip.date);
    dueLabel = record.payslip.periodDescription ? `Period: ${record.payslip.periodDescription}` : undefined;
    subtotalMinor = record.payslip.grossAmountMinor;
    taxMinor = 0;
    totalMinor = record.payslip.netAmountMinor;
    rows = record.lines.map((l) => ({
      description: `[${l.type === "earnings" ? "EARNINGS" : "DEDUCTION"}] ${l.description}`,
      quantity: "1",
      unitPrice: formatMoney(l.amountMinor, currency),
      amount: l.type === "deduction" ? `-${formatMoney(l.amountMinor, currency)}` : formatMoney(l.amountMinor, currency),
    }));
    if (rows.length === 0 && record.payslip.grossAmountMinor > 0) {
      rows.push({
        description: `[EARNINGS] Wages / Salary`,
        quantity: "1",
        unitPrice: formatMoney(record.payslip.grossAmountMinor, currency),
        amount: formatMoney(record.payslip.grossAmountMinor, currency),
      });
    }
  } else {
    throw new Error(`Unsupported document type: ${documentType}`);
  }

  // Header custom fields flagged "show on PDF", for every document type that has them.
  const headerFieldEntity = HEADER_CUSTOM_FIELD_ENTITY[documentType as keyof typeof HEADER_CUSTOM_FIELD_ENTITY];
  if (headerFieldEntity) {
    customFields = getCustomFieldPairsForEntity(businessId, userId, headerFieldEntity, documentId, { forPdf: true });
  }

  let resolvedCompanyName = businessName;
  let resolvedCompanyAddress: string | undefined = undefined;
  let resolvedSellerTrn: string | undefined = undefined;
  let resolvedLogoUrl: string | undefined = undefined;
  let resolvedCompanyEmail: string | undefined = undefined;
  let resolvedCompanyPhone: string | undefined = undefined;
  let resolvedCompanyWebsite: string | undefined = undefined;
  let accountHolder = businessName;

  try {
    const profile = getBusinessProfile(businessId, userId);
    if (profile) {
      if (profile.tradingName || profile.legalName) {
        // Tax documents name the supplier by its legal name (what posting freezes
        // on them, so a draft prints as its posted version will); every other
        // document uses the business's trading name.
        const taxDocument = documentType === "sales-invoice" || documentType === "sales-credit-note";
        resolvedCompanyName = taxDocument ? profile.legalName || profile.tradingName : profile.tradingName || profile.legalName;
        accountHolder = profile.legalName || profile.tradingName;
      }
      const addr = [
        profile.addressLine1,
        profile.addressLine2,
        profile.city,
        profile.stateOrEmirate,
        profile.country,
      ]
        .filter(Boolean)
        .join(", ");
      if (addr) resolvedCompanyAddress = addr;
      if (profile.taxId) resolvedSellerTrn = profile.taxId;
      if (profile.logoUrl) resolvedLogoUrl = profile.logoUrl;
      if (profile.email) resolvedCompanyEmail = profile.email;
      if (profile.phone) resolvedCompanyPhone = profile.phone;
      if (profile.website) resolvedCompanyWebsite = profile.website;
    }
  } catch {
    /* fallback to businessName */
  }

  if (sellerFrozen) {
    resolvedCompanyName = snapshotSellerName || resolvedCompanyName;
    resolvedCompanyAddress = snapshotSellerAddress;
    resolvedSellerTrn = snapshotSellerTrn;
  }
  // A tax invoice that advances were applied to (money received on or before its date, or
  // against a pro forma): they are deducted under the total and the balance is shown.
  if (documentType === "sales-invoice") {
    const advance = getBusinessDb(businessId, userId).sqlite.prepare(`SELECT COALESCE(SUM(ra.amount_minor), 0) AS amount
      FROM receipt_allocations ra
      INNER JOIN receipts r ON r.id = ra.receipt_id AND r.document_status = 'posted'
      INNER JOIN sales_invoices si ON si.id = ra.sales_invoice_id
      WHERE ra.sales_invoice_id = ? AND (r.date <= si.invoice_date OR r.sales_proforma_id IS NOT NULL)`).get(documentId) as { amount: number };
    if (advance.amount > 0) {
      extraTotals = [
        { label: "Less: advance received", value: `-${formatMoney(advance.amount, currency)}` },
        { label: "Balance due", value: formatMoney(Math.max(0, totalMinor - advance.amount), currency), strong: true },
      ];
    }
  }

  // UAE VAT: a supplier with a TRN issues "Tax Invoice" / "Tax Credit Note".
  if (resolvedSellerTrn && documentType === "sales-invoice") title = "TAX INVOICE";
  if (resolvedSellerTrn && documentType === "sales-credit-note") title = "TAX CREDIT NOTE";

  // A revision prints the original date as its date and its own date as "Revised".
  const revisable = ({ "sales-quote": salesQuoteDocument, "purchase-quote": purchaseQuoteDocument, "sales-order": salesOrderDocument, "purchase-order": purchaseOrderDocument } as Record<string, TradeDocumentConfig | undefined>)[documentType];
  const revisionDates = revisable ? tradeDocumentRevisionDates(revisable, businessId, userId, documentId) : null;
  if (revisionDates) dateLabel = formatDate(revisionDates.originalDate);

  // Plain-text terms for custom HTML designs ({{terms}}); the built-in designs print the sections.
  if (!docTerms && termsSections.length) docTerms = termsSectionsToPlainText(termsSections);

  const data: DocumentTemplateData = {
    companyName: resolvedCompanyName,
    companyAddress: resolvedCompanyAddress,
    companyEmail: resolvedCompanyEmail,
    companyPhone: resolvedCompanyPhone,
    companyWebsite: resolvedCompanyWebsite,
    sellerTrn: resolvedSellerTrn,
    logoUrl: resolvedLogoUrl,
    invoiceTitle: title,
    invoiceNumber: number,
    customerLabel: partyLabel,
    customerName: partyName,
    partyHref,
    customerAddress: partyAddress,
    customerTrn: partyTrn,
    customerEmail: partyEmail,
    customerPhone: partyPhone,
    subject: docSubject,
    subjectLabel,
    invoiceDate: dateLabel,
    dueDate: dueLabel,
    revisedDate: revisionDates ? formatDate(revisionDates.revisedDate) : undefined,
    references: references.length ? references : undefined,
    lines: rows,
    subtotal: formatMoney(subtotalMinor + (documentDiscount?.netMinor ?? 0), currency),
    ...(documentDiscount
      ? { discountLabel: documentDiscount.label, discount: formatMoney(documentDiscount.netMinor, currency), taxableAmount: formatMoney(subtotalMinor, currency) }
      : {}),
    tax: formatMoney(taxMinor, currency),
    total: formatMoney(totalMinor, currency),
    // Stock documents carry no amount to spell out.
    totalInWords: documentType === "goods-receipt" || documentType === "delivery-note" ? undefined : amountInWords(wordsMinor ?? totalMinor, currency, getCurrencyMinorUnit(currency)),
    extraTotals,
    onlyExtraTotals: onlyExtraTotals || undefined,
    titleNote,
    notes: docNotes,
    terms: docTerms,
    contentSections: contentSections.length ? contentSections : undefined,
    termsSections: termsSections.length ? termsSections : undefined,
    foreignDetail,
    customFields: customFields.length ? customFields : undefined,
    status,
    trial: isTrialBusiness(businessId) || undefined,
    bank: printedBankDetails(getBusinessDb(businessId, userId).sqlite, documentType, documentId, (sellerFrozen && snapshotSellerName) || accountHolder),
  };

  return {
    data,
    filename: `${number}.pdf`,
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
  documentType: string,
  documentId: string
): DocumentViewBundle {
  const extracted = buildDocumentTemplateData(
    businessId,
    userId,
    businessName,
    baseCurrency,
    documentType,
    documentId
  );

  const settings = getDocumentTemplateSettings(businessId, userId, documentType, documentId);
  const variant = resolveDocumentVariant(documentType, settings, extracted.data);
  const pdfUrl = `/api/businesses/${businessId}/documents/${documentType}/${documentId}/pdf`;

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
      ...getDocumentTemplateOptions(businessId, userId, documentType, documentId),
    },
  };
}
