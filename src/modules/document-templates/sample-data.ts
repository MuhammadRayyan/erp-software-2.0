import { formatAmount, formatMajorMoney, getCurrencyMinorUnit } from "@/core/format";
import type { getBusinessProfile } from "@/modules/business-profile/business-profile-service";
import type { RichDoc, RichInline, RichParagraph } from "@/modules/document-sections/rich-text";
import type { TextSection } from "@/modules/document-sections/sections";
import type { DocumentTemplateData, PrintedBankDetails } from "./types";
import { canPrint } from "./document-capabilities";
import { companyDetails } from "./company-details";
import { thanksOn } from "./closing-line";
import { DOCUMENT_WORDS } from "@/modules/documents/document-words";

/** Example document data for template previews (the business's own name, address and logo). */
export function getSampleData(
  documentType: string,
  businessName: string,
  profile: ReturnType<typeof getBusinessProfile>,
  currency = "AED",
  /** The business's real bank account (bank-details.ts), so previews show what documents print. */
  bank?: PrintedBankDetails,
  /** Off while the business has only one location: its stock documents print none. */
  usesLocations = true,
): DocumentTemplateData & { invoiceTitle: string; customerLabel: string } {
  const titleMap: Record<string, string> = {
    "sales-invoice": "INVOICE",
    "sales-quote": DOCUMENT_WORDS.quotation,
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
    "sales-receipt": "RECEIPT",
    "supplier-payment": "PAYMENT",
    payslip: "PAYSLIP",
    "employee-advance": "SALARY ADVANCE",
    "customer-statement": "STATEMENT OF ACCOUNT",
    "supplier-statement": "SUPPLIER STATEMENT",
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
    "sales-receipt": "RECEIVED FROM",
    "supplier-payment": "PAID TO",
    payslip: "EMPLOYEE",
    "employee-advance": "EMPLOYEE",
    "customer-statement": "CUSTOMER",
    "supplier-statement": "SUPPLIER",
  };

  const partyLabel = partyLabelMap[documentType] || "BILL TO";
  const taxDocument = documentType === "sales-invoice" || documentType === "sales-credit-note";
  // What the type prints (document-capabilities.ts): stock documents carry no tax, discounts or amount in words.
  const taxed = canPrint(documentType, "tax");
  const discounted = canPrint(documentType, "discount");
  const untaxed = !taxed;
  // The amount payable of a line, its discount and VAT included, as documents print it.
  const payable = (plain: string, withVat: string) => formatMajorMoney(taxed ? withVat : plain, currency);

  const company = companyDetails(profile, businessName, taxDocument);

  // UAE VAT: a supplier with a TRN issues "Tax Invoice" / "Tax Credit Note".
  let title = titleMap[documentType] || "DOCUMENT";
  if (company.sellerTrn && documentType === "sales-invoice") title = "TAX INVOICE";
  if (company.sellerTrn && documentType === "sales-credit-note") title = "TAX CREDIT NOTE";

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
    "debit-note": ["Invoice", "SI-5521 (24 Aug 2026)"],
    "sales-receipt": ["Account", "Main bank account"],
    "supplier-payment": ["Paid from", "Main bank account"],
    payslip: ["Pay period", "August 2026"],
    "employee-advance": ["Paid from", "Main bank account"],
  };
  const location = usesLocations ? [{ label: "Location", value: "Main warehouse" }] : [];
  const own = [{ label: "Our quote no.", value: "SQ-2026-0009", own: true }, { label: "Our order no.", value: "SO-2026-0012", own: true }];
  const referenceMap: Record<string, NonNullable<DocumentTemplateData["references"]>> = {
    "sales-invoice": [{ label: "PO no.", value: "PO-88213" }, ...own],
    "sales-proforma": [{ label: "Your PO no.", value: "PO-88213" }, ...own],
    "sales-quote": [{ label: "Your ref.", value: "RFQ-2231" }],
    "sales-order": [{ label: "PO no.", value: "PO-88213" }],
    "purchase-invoice": [{ label: "Supplier invoice no.", value: "SI-5521" }],
    "purchase-order": [{ label: "Your ref.", value: "QT-7710" }],
    "delivery-note": [{ label: "PO no.", value: "PO-88213" }, ...own, ...location],
    "goods-receipt": [{ label: "PO no.", value: "PO-2026-0031" }, ...location],
    "sales-receipt": [{ label: "Reference", value: "TT-88213" }],
    "supplier-payment": [{ label: "Reference", value: "TT-88213" }],
  };
  const [dueLabel, dueDate] = second[documentType] ?? [undefined, undefined];
  // The date of supply / tax date (shown when it differs from the date) and the emirate of supply, where the type prints them.
  const supplyDate = canPrint(documentType, "supplyDate") ? "20 Aug 2026" : undefined;
  const reason = documentType === "sales-credit-note" || documentType === "debit-note";

  // Settlements and payslips: amounts only, adding up to the same total as an untaxed document's lines.
  const amountLine = (description: string, major: string, sign = "", note?: string) => ({ description, note, quantity: "1", unitPrice: formatMajorMoney(major, currency), amount: `${sign}${formatMajorMoney(major, currency)}` });
  const amountLines: Record<string, DocumentTemplateData["lines"]> = {
    "sales-receipt": [amountLine("Invoice INV-2026-0040", "17500", "", "Cloud ERP implementation"), amountLine("Unused", "4450")],
    "supplier-payment": [amountLine("Invoice SI-5521", "17500", "", "Our no. BILL-2026-0031"), amountLine("Unused", "4450")],
    payslip: [amountLine("Basic salary", "17500"), amountLine("Housing allowance", "4950"), amountLine("Salary advance", "500", "-")],
    "employee-advance": [amountLine("Salary advance", "21950")],
  };
  if (canPrint(documentType, "statement")) return sampleStatement(documentType, { ...company, bank, invoiceTitle: title, customerLabel: partyLabel }, currency);

  const payslip = documentType === "payslip";
  const employee = canPrint(documentType, "employee");
  const content = canPrint(documentType, "content");

  return {
    ...company,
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
    deliveryNotes: canPrint(documentType, "deliveryNotes") ? "DEL-0012, DEL-0015" : undefined,
    titleNote: documentType.endsWith("-proforma") ? "Not a tax invoice" : undefined,
    customerName: employee ? "Sara Ahmed" : "Apex Global Technologies LLC",
    customerAddress: employee ? undefined : "Office 12, Tech Park, Media City, Dubai",
    partyDetails: employee
      ? [{ label: "Employee ID", value: "EMP-0014" }, { label: "Designation", value: "Site engineer" }, { label: "Department", value: "Projects" }, { label: "Joining date", value: "01 Mar 2024" }]
      : undefined,
    consent: documentType === "employee-advance" ? { text: `I received this advance and agree that ${formatMajorMoney("500", currency)} is deducted from my salary every month, starting with September 2026, until it is paid back in full. No interest is charged.`, signer: "Sara Ahmed, signature" } : undefined,
    payslip: payslip ? {
      currencyCode: currency,
      earnings: [{ label: "Basic salary", amount: "17,500.00" }, { label: "Housing allowance", amount: "4,950.00" }],
      deductions: [{ label: "Advance ADV-0003", amount: "500.00" }],
      gross: "22,450.00", totalDeductions: "500.00", net: "21,950.00",
      advances: [{ number: "ADV-0003", date: "05 Jul 2026", amount: "2,000.00", deducted: "500.00", balance: "1,000.00" }],
      payments: [{ date: "31 Aug 2026", from: "Main bank account", amount: "21,950.00" }],
      toPay: "",
      yearToDate: { gross: "179,600.00", deductions: "1,000.00", net: "178,600.00" },
    } : undefined,
    customerTrn: employee ? undefined : "100987654300003",
    customerEmail: employee ? undefined : "accounts@apexglobal.example",
    // Lines print the tax code's name and the line's project, as real documents do; stock documents carry no tax.
    lines: amountLines[documentType] ?? [
      { description: "Cloud ERP Implementation & Architecture Setup\n• Requirements workshop\n• Go-live support", descriptionRich: content ? SAMPLE_LINE : undefined, quantity: "1", unit: "Lot", unitPrice: formatMajorMoney("12500", currency), amount: payable("12500", "12468.75"), discount: discounted ? "5%" : undefined, tax: taxed ? "VAT 5%" : undefined, project: "Downtown fit-out" },
      { description: "Financial Chart of Accounts & UAE VAT Configuration", quantity: "1", unitPrice: formatMajorMoney("4200", currency), amount: payable("4200", "4410"), tax: taxed ? "VAT 5%" : undefined },
      { description: "Dedicated Systems Engineering & Workflow Training", quantity: "15", unit: "hrs", unitPrice: formatMajorMoney("350", currency), amount: payable("5250", "5512.5"), tax: taxed ? "VAT 5%" : undefined },
    ],
    amountLabel: taxed ? DOCUMENT_WORDS.amountInclVat : undefined,
    noThanks: !thanksOn(documentType) || undefined,
    subtotalLabel: payslip ? "Gross earnings" : undefined,
    subtotal: formatMajorMoney(payslip ? "22450" : untaxed ? "21950" : "21325", currency),
    ...(payslip ? { discountLabel: "Deductions", discount: formatMajorMoney("500", currency) } : {}),
    tax: formatMajorMoney(untaxed ? "0" : "1066.25", currency),
    total: formatMajorMoney(untaxed ? "21950" : "22391.25", currency),
    ...(documentType === "sales-invoice" ? { extraTotals: [
      { label: DOCUMENT_WORDS.received, value: formatMajorMoney("10000", currency), paid: true },
      { label: DOCUMENT_WORDS.balanceDue, value: formatMajorMoney("12391.25", currency), strong: true, paid: true },
    ] } : {}),
    // A tax credit note shows the values it corrects (Art. 60(1)(e)), as real ones do (a business with a TRN).
    creditNoteValues: documentType === "sales-credit-note" && company.sellerTrn
      ? [
          { label: "Value on the tax invoice", value: formatMajorMoney("42650", currency) },
          { label: "Correct value", value: formatMajorMoney("21325", currency) },
          { label: "Difference", value: formatMajorMoney("21325", currency) },
          { label: "VAT on the difference (AED)", value: formatMajorMoney("1066.25", "AED") },
        ]
      : undefined,
    subject: !content ? undefined : reason ? "Two units returned damaged" : "Supply and installation of water leak detection system",
    subjectLabel: reason ? "Reason" : "Subject",
    totalInWords: !canPrint(documentType, "amountInWords") ? undefined : untaxed ? "AED Twenty-One Thousand Nine Hundred Fifty Only" : "AED Twenty-Two Thousand Three Hundred Ninety-One and Twenty-Five Fils Only",
    customFields: content ? [{ name: "Project ref", value: "PRJ-0076" }] : undefined,
    contentSections: content ? SAMPLE_SECTIONS : undefined,
    termsSections: !content ? undefined : [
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
    notes: employee ? undefined : "Thank you for your business. Prompt settlement is highly valued.",
    terms: !content ? undefined : "Payment is due within 30 days. Wire transfers should quote DOC-2026-0042 as reference.",
  };
}

const text = (value: string, ...marks: "bold"[]): RichInline => ({ type: "text", text: value, ...(marks.length ? { marks: marks.map((type) => ({ type })) } : {}) });
const paragraph = (...content: RichInline[]): RichParagraph => ({ type: "paragraph", content });

/** The first line as formatted text: a bold name and bullets. */
const SAMPLE_LINE: RichDoc = {
  type: "doc",
  content: [
    paragraph(text("Cloud ERP Implementation & Architecture Setup", "bold")),
    { type: "bulletList", content: ["Requirements workshop", "Go-live support"].map((item) => ({ type: "listItem", content: [paragraph(text(item))] })) },
  ],
};

/** A section above the lines and one below, so that their place, headings and borders can be judged. */
const SAMPLE_SECTIONS: TextSection[] = [
  {
    id: "sample-scope", kind: "text", placement: "above", title: "Scope of work", showAsTable: false, numberRows: false, showOnPdf: true,
    body: { type: "doc", content: [paragraph(text("Design, supply and installation, with "), text("two site visits", "bold"), text(" a month."))] },
  },
  {
    id: "sample-schedule", kind: "text", placement: "below", title: "Schedule", showAsTable: false, numberRows: false, showOnPdf: true,
    body: {
      type: "doc",
      content: [{
        type: "table",
        content: [["Stage", "Weeks"], ["Design", "2"], ["Installation", "4"]].map((cells, row) => ({
          type: "tableRow",
          content: cells.map((cell) => ({ type: row ? "tableCell" : "tableHeader", content: [paragraph(text(cell))] })),
        })),
      }],
    },
  },
];

/** A month's statement of account, for template previews. */
function sampleStatement(documentType: string, base: Pick<DocumentTemplateData, "companyName" | "bank" | "invoiceTitle"> & { customerLabel: string }, currency: string) {
  const supplier = documentType === "supplier-statement";
  const amount = (major: number) => (major ? formatAmount(major * 10 ** getCurrencyMinorUnit(currency), currency) : "");
  let balance = 0;
  const row = (date: string, transaction: string, reference: string | undefined, raises: number, lowers = 0) => {
    balance += raises - lowers;
    return { date, transaction, reference, debit: amount(supplier ? lowers : raises), credit: amount(supplier ? raises : lowers), balance: formatAmount(balance * 10 ** getCurrencyMinorUnit(currency), currency) };
  };
  const opening = { ...row("01 Aug 2026", "Balance brought forward", undefined, 4200), debit: "", credit: "" };
  const rows = [
    opening,
    row("05 Aug 2026", supplier ? "Invoice PI-0040" : "Invoice INV-2026-0040", supplier ? "SI-5521" : "PO-88213", 17500),
    row("12 Aug 2026", supplier ? "Payment PAY-0018" : "Receipt REC-0018", "TT-88213", 0, 4200),
    row("20 Aug 2026", supplier ? "Invoice PI-0042" : "Invoice INV-2026-0042", supplier ? "SI-5560" : "PO-88240", 4450),
  ];
  const total = formatMajorMoney("21950", currency);
  return {
    ...base,
    invoiceNumber: "",
    invoiceDate: "31 Aug 2026",
    references: [{ label: "Period", value: "01 Aug 2026 – 31 Aug 2026" }, { label: supplier ? "Total payable" : "Total due", value: total }],
    customerName: "Apex Global Technologies LLC",
    customerAddress: "Office 12, Tech Park, Media City, Dubai",
    customerTrn: "100987654300003",
    customerEmail: "accounts@apexglobal.example",
    lines: [],
    subtotal: "",
    tax: "",
    total,
    statement: {
      currencies: [{
        currencyCode: currency,
        rows,
        debit: amount(supplier ? 4200 : 21950),
        credit: amount(supplier ? 21950 : 4200),
        balance: rows[rows.length - 1].balance,
        aging: [21950, 0, 0, 0, 0, 21950].map((major) => formatAmount(major * 10 ** getCurrencyMinorUnit(currency), currency)),
      }],
    },
  };
}
