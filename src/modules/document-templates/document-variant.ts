import type { TemplateSettings } from "./template-settings";
import type { DocumentTemplateVariant } from "./types";

/** Title, party label and which dates, TRN and tax a document type prints (browser-safe). */
export function resolveDocumentVariant(
  documentType: string,
  settings: TemplateSettings,
  data: { invoiceTitle?: string; customerLabel?: string }
): DocumentTemplateVariant {
  const showDueDate = [
    "sales-proforma",
    "purchase-proforma",
    "sales-invoice",
    "purchase-invoice",
    "sales-quote",
    "purchase-quote",
    "sales-order",
    "purchase-order",
    // Notes print the invoice they correct in the second date line.
    "sales-credit-note",
    "debit-note",
  ].includes(documentType);

  const showTax = [
    "sales-proforma",
    "purchase-proforma",
    "sales-invoice",
    "purchase-invoice",
    "sales-quote",
    "purchase-quote",
    "sales-order",
    "purchase-order",
    "sales-credit-note",
    "debit-note",
  ].includes(documentType);

  const showBuyerTrn = [
    "sales-proforma",
    "sales-invoice",
    "sales-quote",
    "sales-order",
    "sales-credit-note",
  ].includes(documentType);

  return {
    title: settings.customDocumentTitle || data.invoiceTitle || "DOCUMENT",
    partyLabel: settings.customPartyLabel || data.customerLabel || "PARTY",
    showDueDate,
    showBuyerTrn,
    totalLabel: settings.customTotalLabel || (documentType === "payslip" ? "Net Pay" : "Total"),
    showTax,
  };
}
