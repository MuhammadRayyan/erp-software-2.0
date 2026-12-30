import { versionInput } from "@/modules/shared/record-version-input";
import { documentSectionsShape } from "@/modules/document-sections/sections";
import { z } from "zod";
import { DOCUMENT_TERMS_MAX } from "@/modules/document-sections/sections";
import { PAYMENT_MEANS_CODE_VALUES } from "@/modules/einvoicing/domain/codelists";
import { emirates } from "@/modules/tax/uae-vat-config";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { lineDescriptionShape } from "@/modules/documents/line-description";
import { knownDocumentsShape } from "@/modules/documents/made-meanwhile";
import { linePartShape } from "@/modules/documents/line-part";
import {
  itemIdField,
  unitPriceSchema,
  projectIdField,
  quantitySchema,
amountsIncludeTaxSchema, documentDiscountShape, discountTypeSchema, discountValueSchema, lineCustomFieldsSchema } from "@/core/validation/document-schemas";

const invoiceLineSchema = z.object({
  itemId: itemIdField,
  ...lineDescriptionShape,
  description: lineDescriptionShape.description.min(1, "Enter a description"),
  quantity: quantitySchema,
  ...linePartShape,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: unitPriceSchema,
  salesAccountId: z.string().min(1, "Choose a sales account"),
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
});

export const invoiceInputSchema = z.object({
  version: versionInput,
  ...knownDocumentsShape,
  ...exchangeRateInputShape,
  customerId: z.string().uuid("Choose a customer"),
  projectId: projectIdField,
  invoiceDate: z.iso.date("Enter a valid invoice date"),
  taxDate: z.union([z.literal(""), z.iso.date("Enter a valid tax date")]).optional().default(""),
  supplyEmirate: z.union([z.literal(""), z.enum(emirates)]).optional().default(""),
  /** Payment means (IBT-081): UNCL4461 code such as 30 credit transfer. */
  paymentMeansCode: z.union([z.literal(""), z.enum(PAYMENT_MEANS_CODE_VALUES)]).optional().default(""),
  /** Bank account the customer pays into; its IBAN is the payment account. */
  paymentBankAccountId: z.string().trim().max(80).optional().default(""),
  amountsIncludeTax: amountsIncludeTaxSchema,
  ...documentDiscountShape,
  ...documentSectionsShape,
  dueDate: z.iso.date("Enter a valid due date"),
  reference: z.string().trim().max(100).optional().default(""),
  subject: z.string().trim().max(200, "Keep the subject under 200 characters").optional().default(""),
  notes: z.string().trim().max(1_000).optional().default(""),
  terms: z.string().trim().max(DOCUMENT_TERMS_MAX).optional().default(""),
  salesOrderId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  quoteId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  /** The pro forma this invoice was made from (it shows the invoice as "copied to"; nothing else changes). */
  salesProformaId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  /** The delivery note this invoice was made from: saving the new invoice links the two, line by line. */
  deliveryNoteId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  applyAvailableCredit: z.boolean().optional().default(false),
  applyCreditReceiptId: z.string().optional().default(""),
  applyCreditAmount: z.string().optional().default(""),
  lines: z.array(invoiceLineSchema).min(1, "Add at least one line").max(100),
});

export type InvoiceInput = z.input<typeof invoiceInputSchema>;
export type SavedInvoiceInput = z.output<typeof invoiceInputSchema>;


