import { z } from "zod";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { documentSectionsShape } from "@/modules/document-sections/sections";
import {
  itemIdField,
  moneySchema,
  projectIdField,
  quantitySchema,
amountsIncludeTaxSchema, documentDiscountShape, discountTypeSchema, discountValueSchema, lineCustomFieldsSchema } from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { LINE_DESCRIPTION_MAX } from "@/modules/documents/line-limits";

const salesQuoteLineSchema = z.object({
  itemId: itemIdField,
  description: z.string().trim().min(1, "Enter a description").max(LINE_DESCRIPTION_MAX, `Keep the description under ${LINE_DESCRIPTION_MAX.toLocaleString("en")} characters`),
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: moneySchema,
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
});

export const salesQuoteInputSchema = z.object({
  ...documentHeaderCustomFieldsShape,
  ...exchangeRateInputShape,
  customerId: z.string().uuid("Choose a customer"),
  projectId: projectIdField,
  amountsIncludeTax: amountsIncludeTaxSchema,
  ...documentDiscountShape,
  ...documentSectionsShape,
  date: z.iso.date("Enter a valid quote date"),
  expectedDate: z.union([z.literal(""), z.iso.date("Enter a valid date")]).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  subject: z.string().trim().max(200, "Keep the subject under 200 characters").optional().default(""),
  notes: z.string().trim().max(1_000).optional().default(""),
  terms: z.string().trim().max(10_000).optional().default(""),
  lines: z.array(salesQuoteLineSchema).min(1, "Add at least one line").max(100),
});

export type SalesQuoteInput = z.input<typeof salesQuoteInputSchema>;
