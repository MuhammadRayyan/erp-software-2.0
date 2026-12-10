import { z } from "zod";

/**
 * What the AI reader returns for one supplier document (client safe).
 * Every value is as printed on the document; nothing is computed.
 */
const nullableNumber = z.number().finite().nullable().optional().transform((value) => value ?? null);
const nullableText = z.string().nullable().optional().transform((value) => (value ?? "").trim() || null);

export const billExtractionSchema = z.object({
  documentKind: z.enum(["invoice", "credit_note", "purchase_order", "quote", "receipt", "other"]).catch("other"),
  supplier: z.object({
    name: nullableText,
    trn: nullableText,
    address: nullableText,
    email: nullableText,
    phone: nullableText,
  }).catch({ name: null, trn: null, address: null, email: null, phone: null }),
  invoiceNumber: nullableText,
  invoiceDate: nullableText,
  dueDate: nullableText,
  purchaseOrderNumber: nullableText,
  currency: nullableText,
  amountsIncludeTax: z.boolean().nullable().optional().transform((value) => value ?? false),
  lines: z.array(z.object({
    description: z.string().catch(""),
    itemCode: nullableText,
    quantity: nullableNumber,
    unit: nullableText,
    unitPrice: nullableNumber,
    discountPercent: nullableNumber,
    discountAmount: nullableNumber,
    vatRatePercent: nullableNumber,
    lineTotal: nullableNumber,
  })).max(500).catch([]),
  documentDiscountPercent: nullableNumber,
  documentDiscountAmount: nullableNumber,
  subtotal: nullableNumber,
  vatTotal: nullableNumber,
  total: nullableNumber,
  otherFields: z.array(z.object({ label: z.string().catch(""), value: z.string().catch("") })).max(100).catch([]),
  terms: z.array(z.object({ heading: z.string().catch(""), text: z.string().catch("") })).max(30).optional().catch([]).transform((value) => value ?? []),
});

export type BillExtraction = z.infer<typeof billExtractionSchema>;

/** The same shape for the reader's structured output (Gemini's OpenAPI subset). */
const text = { type: "STRING", nullable: true };
const number = { type: "NUMBER", nullable: true };
export const billExtractionResponseSchema = {
  type: "OBJECT",
  properties: {
    documentKind: { type: "STRING", enum: ["invoice", "credit_note", "purchase_order", "quote", "receipt", "other"] },
    supplier: {
      type: "OBJECT",
      properties: { name: text, trn: text, address: text, email: text, phone: text },
    },
    invoiceNumber: text,
    invoiceDate: { ...text, description: "YYYY-MM-DD" },
    dueDate: { ...text, description: "YYYY-MM-DD" },
    purchaseOrderNumber: text,
    currency: { ...text, description: "ISO 4217 code, e.g. AED" },
    amountsIncludeTax: { type: "BOOLEAN", nullable: true },
    lines: {
      type: "ARRAY",
      items: {
        type: "OBJECT",
        properties: {
          description: { type: "STRING" },
          itemCode: text,
          quantity: number,
          unit: text,
          unitPrice: number,
          discountPercent: number,
          discountAmount: number,
          vatRatePercent: number,
          lineTotal: number,
        },
        required: ["description"],
      },
    },
    documentDiscountPercent: number,
    documentDiscountAmount: number,
    subtotal: number,
    vatTotal: number,
    total: number,
    otherFields: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { label: { type: "STRING" }, value: { type: "STRING" } }, required: ["label", "value"] },
    },
    terms: {
      type: "ARRAY",
      items: { type: "OBJECT", properties: { heading: { type: "STRING" }, text: { type: "STRING" } }, required: ["heading", "text"] },
    },
  },
  required: ["documentKind", "supplier", "lines", "otherFields"],
} as const;

export const BILL_READING_PROMPT = `You read one supplier document (usually a UAE tax invoice) for an accounting system and return its data as JSON.

Rules:
- Copy values exactly as printed. Never compute, guess or round a number. Leave a field null when it is not on the document.
- supplier is the party that ISSUED the document (the seller), not the buyer it is addressed to. trn is the seller's tax registration number (UAE TRN: 15 digits).
- Dates as YYYY-MM-DD. Read day/month order from the document's country (UAE documents use day/month/year).
- currency as an ISO code (AED, USD, EUR...). "Dhs", "AED" and "د.إ" are AED.
- amountsIncludeTax is true only when the unit prices already include VAT.
- One entry in lines per printed line item, in order, across all pages. Do not add lines for subtotals, VAT, shipping summaries or totals; a printed charge line (e.g. delivery fee) is a line.
- itemCode is the supplier's product or item code (SKU, part number). A line's serial number ("1", "2.", "3)") is not an item code: leave itemCode null then.
- description is the line's full text, keeping its own line breaks as spaces.
- unit is the unit printed for the line (pcs, nos, kg, m, set, hrs...), or null when none is printed.
- quantity, unitPrice, lineTotal as plain numbers without currency or thousands separators.
- discountPercent or discountAmount only when the line shows a discount. vatRatePercent is the line's VAT rate (5, 0...), or the document's single rate when lines do not show one.
- documentDiscountPercent / documentDiscountAmount: a discount on the whole document, not on a line.
- subtotal, vatTotal, total as printed in the totals block.
- otherFields: every other labelled value on the document that does not fit above (e.g. delivery note number, quote reference, payment terms, bank details, project, salesperson), as label and value. Do not include the buyer's own details (the name, address, TRN, phone, email or contact person the document is addressed to), and nothing that is part of the terms.
- terms: the document's terms and conditions, notes to the buyer and other printed conditions, word for word. One entry per heading (e.g. "Payment", "Delivery", "Warranty"); when the terms have no headings, one entry with heading "Terms and conditions". Keep bullet points as lines starting with "- ".
- documentKind: what the document is (a tax invoice is "invoice").`;
