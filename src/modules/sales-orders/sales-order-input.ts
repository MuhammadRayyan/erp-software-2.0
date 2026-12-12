import { documentSectionsShape } from "@/modules/document-sections/sections";
import { z } from "zod";
import { DOCUMENT_TERMS_MAX } from "@/modules/document-sections/sections";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import {
  itemIdField,
  moneySchema,
  projectIdField,
  quantitySchema,
amountsIncludeTaxSchema, documentDiscountShape, discountTypeSchema, discountValueSchema, lineCustomFieldsSchema } from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { LINE_DESCRIPTION_MAX } from "@/modules/documents/line-limits";

const salesOrderLineSchema = z.object({
  itemId: itemIdField,
  description: z.string().trim().min(1, "Enter a description").max(LINE_DESCRIPTION_MAX, `Keep the description under ${LINE_DESCRIPTION_MAX.toLocaleString("en")} characters`),
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: moneySchema,
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
  /** Id of the stored line being edited: kept so invoice lines made from it stay linked. */
  lineId: z.string().max(80).optional().default(""),
});

export const salesOrderInputSchema = z.object({
  ...documentHeaderCustomFieldsShape,
  ...exchangeRateInputShape,
  customerId: z.string().uuid("Choose a customer"),
  projectId: projectIdField,
  amountsIncludeTax: amountsIncludeTaxSchema,
  ...documentDiscountShape,
  ...documentSectionsShape,
  date: z.iso.date("Enter a valid order date"),
  expectedDate: z.union([z.literal(""), z.iso.date("Enter a valid expected date")]).optional().default(""),
  /** The customer's PO (LPO) number. */
  reference: z.string().trim().max(100).optional().default(""),
  subject: z.string().trim().max(200, "Keep the subject under 200 characters").optional().default(""),
  salesQuoteId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  notes: z.string().trim().max(1_000).optional().default(""),
  terms: z.string().trim().max(DOCUMENT_TERMS_MAX).optional().default(""),
  lines: z.array(salesOrderLineSchema).min(1, "Add at least one line").max(100),
});

export type SalesOrderInput = z.input<typeof salesOrderInputSchema>;

