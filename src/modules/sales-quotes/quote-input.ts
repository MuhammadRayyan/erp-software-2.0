import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { documentLines } from "@/modules/documents/document-lines";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { documentSectionsShape } from "@/modules/document-sections/sections";
import {
  itemIdField,
  unitPriceSchema,
  projectIdField,
  quantitySchema,
amountsIncludeTaxSchema, documentDiscountShape, discountTypeSchema, discountValueSchema, lineCustomFieldsSchema } from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { lineDescriptionShape } from "@/modules/documents/line-description";

const salesQuoteLineSchema = z.object({
  itemId: itemIdField,
  ...lineDescriptionShape,
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: unitPriceSchema,
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
});

export const salesQuoteInputSchema = z.object({
  version: versionInput,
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
  lines: documentLines(salesQuoteLineSchema),
});

export type SalesQuoteInput = z.input<typeof salesQuoteInputSchema>;
