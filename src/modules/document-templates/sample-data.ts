import { formatMajorMoney } from "@/core/format";
import type { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import type { DocumentTemplateData, PrintedBankDetails } from "./types";

/** Example document data for template previews (the business's own name, address and logo). */
export function getSampleData(
  documentType: string,
  businessName: string,
  profile: ReturnType<typeof getBusinessProfile>,
  currency = "AED",
  /** The business's real bank account (bank-details.ts), so previews show what documents print. */
  bank?: PrintedBankDetails,
): DocumentTemplateData & { invoiceTitle: string; customerLabel: string } {
  const titleMap: Record<string, string> = {
    "sales-invoice": "INVOICE",
    "sales-quote": "SALES QUOTE",
    "sales-order": "SALES ORDER",
    "sales-proforma": "PRO FORMA INVOICE",
    "purchase-proforma": "PRO FORMA INVOICE",
    "sales-credit-note": "CREDIT NOTE",
    "purchase-quote": "PURCHASE QUOTE",
    "purchase-order": "PURCHASE ORDER",
    "purchase-invoice": "PURCHASE INVOICE",
    "debit-note": "DEBIT NOTE",
    "goods-receipt": "GOODS RECEIPT",
    "delivery-note": "DELIVERY NOTE",
  };

  const partyLabelMap: Record<string, string> = {
    "sales-invoice": "BILL TO",
    "sales-quote": "QUOTE FOR",
    "sales-order": "ORDER FOR",
    "sales-proforma": "BILL TO",
    "purchase-proforma": "SUPPLIER",
    "sales-credit-note": "CREDIT TO",
    "purchase-quote": "SUPPLIER",
    "purchase-order": "SUPPLIER",
    "purchase-invoice": "SUPPLIER",
    "debit-note": "SUPPLIER",
    "goods-receipt": "SUPPLIER",
    "delivery-note": "DELIVER TO",
  };

  const title = titleMap[documentType] || "DOCUMENT";
  const partyLabel = partyLabelMap[documentType] || "BILL TO";

  let companyName = businessName;
  let companyAddress: string | undefined = undefined;
  let sellerTrn: string | undefined = undefined;
  let logoUrl: string | undefined = undefined;
  let companyEmail: string | undefined = undefined;
  let companyPhone: string | undefined = undefined;

  if (profile) {
    if (profile.tradingName || profile.legalName) {
      companyName = profile.tradingName || profile.legalName;
    }
    const addr = [profile.addressLine1, profile.addressLine2, profile.city, profile.stateOrEmirate, profile.country]
      .filter(Boolean)
      .join(", ");
    if (addr) companyAddress = addr;
    if (profile.taxId) sellerTrn = profile.taxId;
    if (profile.logoUrl) logoUrl = profile.logoUrl;
    if (profile.email) companyEmail = profile.email;
    if (profile.phone) companyPhone = profile.phone;
  }

  return {
    companyName,
    companyAddress: companyAddress || "Suite 401, Business Tower, Downtown, Dubai, UAE",
    companyEmail: companyEmail || "billing@example.com",
    companyPhone: companyPhone || "+971 4 123 4567",
    sellerTrn: sellerTrn || "100234567800003",
    logoUrl,
    bank,
    invoiceTitle: title,
    customerLabel: partyLabel,
    invoiceNumber: "DOC-2026-0042",
    invoiceDate: "24 Aug 2026",
    dueDate: "Due: 23 Sep 2026",
    customerName: "Apex Global Technologies LLC",
    customerAddress: "Office 12, Tech Park, Media City, Dubai",
    customerTrn: "100987654300003",
    customerEmail: "accounts@apexglobal.example",
    lines: [
      { description: "Cloud ERP Implementation & Architecture Setup", quantity: "1", unit: "Lot", unitPrice: formatMajorMoney("12500", currency), amount: formatMajorMoney("12500", currency), discount: "5%", tax: formatMajorMoney("593.75", currency) },
      { description: "Financial Chart of Accounts & UAE VAT Configuration", quantity: "1", unitPrice: formatMajorMoney("4200", currency), amount: formatMajorMoney("4200", currency), tax: formatMajorMoney("210", currency) },
      { description: "Dedicated Systems Engineering & Workflow Training", quantity: "15 hrs", unitPrice: formatMajorMoney("350", currency), amount: formatMajorMoney("5250", currency), tax: formatMajorMoney("262.5", currency) },
    ],
    subtotal: formatMajorMoney("21325", currency),
    tax: formatMajorMoney("1066.25", currency),
    total: formatMajorMoney("22391.25", currency),
    subject: "Supply and installation of water leak detection system",
    totalInWords: "AED Twenty-Two Thousand Three Hundred Ninety-One and Twenty-Five Fils Only",
    customFields: [{ name: "Project ref", value: "PRJ-0076" }],
    termsSections: [
      {
        id: "sample-payment",
        sourceId: null,
        title: "Payment terms",
        body: { type: "doc", content: [{ type: "bulletList", attrs: { bulletStyle: "arrow" }, content: [
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "50% advance with PO" }] }] },
          { type: "listItem", content: [{ type: "paragraph", content: [{ type: "text", text: "Balance within 30 days of invoice" }] }] },
        ] }] },
      },
      {
        id: "sample-validity",
        sourceId: null,
        title: "Proposal validity",
        body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "30 days from the date of this offer" }] }] },
      },
    ],
    notes: "Thank you for your business. Prompt settlement is highly valued.",
    terms: "Payment is due within 30 days. Wire transfers should quote DOC-2026-0042 as reference.",
  };
}
