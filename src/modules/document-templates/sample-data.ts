import { formatMajorMoney } from "@/core/format";
import type { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import type { DocumentTemplateData, PrintedBankDetails } from "./types";
import { canPrint } from "./document-capabilities";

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

  // Party labels as the documents print them (document-data-extractor.ts).
  const partyLabelMap: Record<string, string> = {
    "sales-invoice": "BILL TO",
    "sales-quote": "BILL TO",
    "sales-order": "BILL TO",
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

  const partyLabel = partyLabelMap[documentType] || "BILL TO";
  const taxDocument = documentType === "sales-invoice" || documentType === "sales-credit-note";
  // What the type prints (document-capabilities.ts): stock documents carry no tax, discounts or amount in words.
  const taxed = canPrint(documentType, "tax");
  const discounted = canPrint(documentType, "discount");
  const stockDocument = !taxed;

  // The business's own details exactly as a real document prints them: nothing made up when the profile lacks it.
  let companyName = businessName;
  let companyAddress: string | undefined = undefined;
  let sellerTrn: string | undefined = undefined;
  let logoUrl: string | undefined = undefined;
  let companyEmail: string | undefined = undefined;
  let companyPhone: string | undefined = undefined;
  let companyWebsite: string | undefined = undefined;

  if (profile) {
    if (profile.tradingName || profile.legalName) {
      companyName = taxDocument ? profile.legalName || profile.tradingName : profile.tradingName || profile.legalName;
    }
    const addr = [profile.addressLine1, profile.addressLine2, profile.city, profile.stateOrEmirate, profile.country]
      .filter(Boolean)
      .join(", ");
    if (addr) companyAddress = addr;
    if (profile.taxId) sellerTrn = profile.taxId;
    if (profile.logoUrl) logoUrl = profile.logoUrl;
    if (profile.email) companyEmail = profile.email;
    if (profile.phone) companyPhone = profile.phone;
    if (profile.website) companyWebsite = profile.website;
  }

  // UAE VAT: a supplier with a TRN issues "Tax Invoice" / "Tax Credit Note".
  let title = titleMap[documentType] || "DOCUMENT";
  if (sellerTrn && documentType === "sales-invoice") title = "TAX INVOICE";
  if (sellerTrn && documentType === "sales-credit-note") title = "TAX CREDIT NOTE";

  // The second date line and the references each document type prints.
  const second: Record<string, [string, string]> = {
    "sales-invoice": ["Due date", "23 Sep 2026"],
    "purchase-invoice": ["Due date", "23 Sep 2026"],
    "sales-quote": ["Valid until", "23 Sep 2026"],
    "purchase-quote": ["Valid until", "23 Sep 2026"],
    "sales-proforma": ["Valid until", "23 Sep 2026"],
    "purchase-proforma": ["Valid until", "23 Sep 2026"],
    "sales-order": ["Delivery date", "07 Sep 2026"],
    "purchase-order": ["Expected date", "07 Sep 2026"],
    "sales-credit-note": ["Invoice", "INV-2026-0040 (24 Aug 2026)"],
    "debit-note": ["Bill", "BILL-2026-0031"],
    "goods-receipt": ["Location", "WH-01 - Main warehouse"],
    "delivery-note": ["Location", "WH-01 - Main warehouse"],
  };
  const referenceMap: Record<string, { label: string; value: string }[]> = {
    "sales-invoice": [{ label: "PO no.", value: "PO-88213" }],
    "sales-quote": [{ label: "Your ref.", value: "RFQ-2231" }],
    "sales-order": [{ label: "PO no.", value: "PO-88213" }],
    "purchase-invoice": [{ label: "Supplier invoice no.", value: "SI-5521" }],
    "purchase-order": [{ label: "Your ref.", value: "QT-7710" }],
    "delivery-note": [{ label: "Order no.", value: "SO-2026-0012" }],
  };
  const [dueLabel, dueDate] = second[documentType] ?? [undefined, undefined];
  // The date of supply / tax date (shown when it differs from the date) and the emirate of supply, where the type prints them.
  const supplyDate = canPrint(documentType, "supplyDate") ? "20 Aug 2026" : undefined;
  const reason = documentType === "sales-credit-note" || documentType === "debit-note";

  return {
    companyName,
    companyAddress,
    companyEmail,
    companyPhone,
    companyWebsite,
    sellerTrn,
    logoUrl,
    bank,
    invoiceTitle: title,
    customerLabel: partyLabel,
    invoiceNumber: "DOC-2026-0042",
    invoiceDate: "24 Aug 2026",
    supplyDate,
    supplyDateLabel: supplyDate ? (taxDocument ? "Date of supply" : "Tax date") : undefined,
    supplyEmirate: canPrint(documentType, "supplyEmirate") ? "Dubai" : undefined,
    dueDate,
    dueLabel,
    references: referenceMap[documentType],
    titleNote: documentType.endsWith("-proforma") ? "Not a tax invoice" : undefined,
    customerName: "Apex Global Technologies LLC",
    customerAddress: "Office 12, Tech Park, Media City, Dubai",
    customerTrn: "100987654300003",
    customerEmail: "accounts@apexglobal.example",
    // Lines print the tax code's name and the line's project, as real documents do; stock documents carry no tax.
    lines: [
      { description: "Cloud ERP Implementation & Architecture Setup", quantity: "1", unit: "Lot", unitPrice: formatMajorMoney("12500", currency), amount: formatMajorMoney("12500", currency), discount: discounted ? "5%" : undefined, tax: taxed ? "VAT 5%" : undefined, project: "Downtown fit-out" },
      { description: "Financial Chart of Accounts & UAE VAT Configuration", quantity: "1", unitPrice: formatMajorMoney("4200", currency), amount: formatMajorMoney("4200", currency), tax: taxed ? "VAT 5%" : undefined },
      { description: "Dedicated Systems Engineering & Workflow Training", quantity: "15", unit: "hrs", unitPrice: formatMajorMoney("350", currency), amount: formatMajorMoney("5250", currency), tax: taxed ? "VAT 5%" : undefined },
    ],
    subtotal: formatMajorMoney(stockDocument ? "21950" : "21325", currency),
    tax: formatMajorMoney(stockDocument ? "0" : "1066.25", currency),
    total: formatMajorMoney(stockDocument ? "21950" : "22391.25", currency),
    // A tax credit note shows the values it corrects (Art. 60(1)(e)), as real ones do (a business with a TRN).
    creditNoteValues: documentType === "sales-credit-note" && sellerTrn
      ? [
          { label: "Value on the tax invoice", value: formatMajorMoney("42650", currency) },
          { label: "Correct value", value: formatMajorMoney("21325", currency) },
          { label: "Difference", value: formatMajorMoney("21325", currency) },
          { label: "VAT on the difference (AED)", value: formatMajorMoney("1066.25", "AED") },
        ]
      : undefined,
    subject: reason ? "Two units returned damaged" : "Supply and installation of water leak detection system",
    subjectLabel: reason ? "Reason" : "Subject",
    totalInWords: !canPrint(documentType, "amountInWords") ? undefined : "AED Twenty-Two Thousand Three Hundred Ninety-One and Twenty-Five Fils Only",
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
