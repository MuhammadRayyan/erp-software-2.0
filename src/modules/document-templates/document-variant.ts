import type { TemplateSettings } from "./template-settings";
import type { DocumentTemplateVariant } from "./types";
import { canPrint } from "./document-capabilities";

/** Title, party label and which dates, TRN and tax a document type prints (browser-safe). */
export function resolveDocumentVariant(
  documentType: string,
  settings: TemplateSettings,
  data: { invoiceTitle?: string; customerLabel?: string }
): DocumentTemplateVariant {
  // What each type prints comes from one table (document-capabilities.ts).
  const showDueDate = canPrint(documentType, "secondDate");
  const showTax = canPrint(documentType, "tax");
  const showBuyerTrn = canPrint(documentType, "buyerTrn");

  return {
    title: settings.customDocumentTitle || data.invoiceTitle || "DOCUMENT",
    partyLabel: settings.customPartyLabel || data.customerLabel || "PARTY",
    showDueDate,
    showBuyerTrn,
    totalLabel: settings.customTotalLabel || (documentType === "payslip" ? "Net Pay" : "Total"),
    showTax,
    showBank: canPrint(documentType, "bankAccount"),
  };
}
