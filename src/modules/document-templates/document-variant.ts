import type { TemplateSettings } from "./template-settings";
import type { DocumentTemplateVariant } from "./types";
import { canPrint, templateTypeOf } from "./document-capabilities";

/** What the grand total is, where "Total" would not say it. */
const TOTAL_LABELS: Record<string, string> = { "sales-receipt": "Total received", "supplier-payment": "Total paid", payslip: "Net pay", "employee-advance": "Amount" };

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
    totalLabel: settings.customTotalLabel || TOTAL_LABELS[templateTypeOf(documentType)] || "Total",
    showTax,
    showBank: canPrint(documentType, "bankAccount"),
    showLineDetails: canPrint(documentType, "lineDetails"),
  };
}
