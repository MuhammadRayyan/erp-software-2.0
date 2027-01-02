/**
 * Fixed documents for the zone-model golden test (pdf-zone-parts.test.ts):
 * the same data every run, so the HTML a page prints can be compared with the
 * HTML captured from the option-style parts before the zone model (2026-12-15).
 */
import { getSampleData } from "../../../src/modules/document-templates/sample-data";
import { resolveDocumentVariant } from "../../../src/modules/document-templates/document-variant";
import { defaultSettings, type TemplateSettings } from "../../../src/modules/document-templates/template-settings";
import type { DocumentTemplateData } from "../../../src/modules/document-templates/types";

const profile = {
  tradingName: "Golden Trading",
  legalName: "Golden Trading LLC",
  taxId: "100123456700003",
  addressLine1: "Office 4, Bay Square",
  city: "Dubai",
  country: "United Arab Emirates",
  email: "hello@golden.example",
  phone: "+971 4 000 0000",
  website: "golden.example",
} as never;

const bank = { bankName: "Emirates NBD", accountName: "Golden Trading LLC", accountNumber: "1012345678901", iban: "AE070331234567890123456", swiftBic: "EBILAEAD" };

/** Sample data as captured: without the values samples gained later (the place of supply, the date of supply on every type that prints it, sections, a formatted line, what was received). */
const sample = (...args: Parameters<typeof getSampleData>): DocumentTemplateData => {
  const data = getSampleData(...args);
  return {
    ...data,
    supplyDate: undefined, supplyDateLabel: undefined, supplyEmirate: undefined, contentSections: undefined, extraTotals: undefined,
    lines: data.lines.map((line) => ({ ...line, description: line.description.split("\n")[0], descriptionRich: undefined })),
  };
};

/** The four documents the golden test prints: name → document type and data. */
export function goldenDocuments(): { name: string; type: string; data: DocumentTemplateData }[] {
  const invoice = {
    ...sample("sales-invoice", "Golden", profile, "USD", bank),
    supplyDate: "20 Aug 2026",
    foreignDetail: "Rate: 1 USD = 3.6725 AED · Base subtotal AED 78,316.06 · Base VAT AED 3,915.80",
    reverseChargeNote: "Reverse charge: the recipient accounts for the VAT",
  };
  const credit = sample("sales-credit-note", "Golden", profile, "AED", bank);
  const quote = {
    ...sample("sales-quote", "Golden", profile, "AED", bank),
    contentSections: [
      { id: "s1", kind: "table", placement: "above", title: "Scope", columns: [{ id: "c1", label: "Item", width: null, align: "left" }, { id: "c2", label: "Qty", width: null, align: "right" }], rows: [{ id: "r1", cells: ["Survey", "1"] }], numberRows: true, totalRow: false, showOnPdf: true },
      { id: "s2", kind: "text", placement: "below", title: "Exclusions", body: { type: "doc", content: [{ type: "paragraph", content: [{ type: "text", text: "Civil works by others" }] }] }, showAsTable: false, numberRows: false, showOnPdf: true },
    ],
  } as unknown as DocumentTemplateData;
  // As captured (samples since list the location with the references).
  const delivery = { ...sample("delivery-note", "Golden", profile, "AED"), dueLabel: "Location", dueDate: "WH-01 - Main warehouse", references: [{ label: "Order no.", value: "SO-2026-0012" }] };
  return [
    { name: "invoice-trn-usd", type: "sales-invoice", data: invoice },
    { name: "credit-note", type: "sales-credit-note", data: credit },
    { name: "quote-sections", type: "sales-quote", data: quote },
    { name: "delivery-note", type: "delivery-note", data: delivery },
  ];
}

/** The drawing context of one document on a page-model template with the given look. */
export function goldenContext(type: string, data: DocumentTemplateData, look: Partial<TemplateSettings> = {}) {
  const settings: TemplateSettings = { ...defaultSettings, templateType: "layout", ...look };
  return { data, variant: resolveDocumentVariant(type, settings, data as never), settings };
}
