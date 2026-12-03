import { z } from "zod";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { contentSectionsSchema, documentTermsSectionsSchema } from "@/modules/document-sections/sections";
import {
  itemIdField,
  moneySchema,
  projectIdField,
  quantitySchema,
amountsIncludeTaxSchema, discountTypeSchema, discountValueSchema, lineCustomFieldsSchema } from "@/core/validation/document-schemas";

export const salesQuoteLineSchema = z.object({
  itemId: itemIdField,
  description: z.string().trim().min(1, "Enter a description").max(300),
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: moneySchema,
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
});

export const salesQuoteInputSchema = z.object({
  ...exchangeRateInputShape,
  customerId: z.string().uuid("Choose a customer"),
  projectId: projectIdField,
  amountsIncludeTax: amountsIncludeTaxSchema,
  date: z.iso.date("Enter a valid quote date"),
  expectedDate: z.union([z.literal(""), z.iso.date("Enter a valid date")]).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  notes: z.string().trim().max(1_000).optional().default(""),
  terms: z.string().trim().max(10_000).optional().default(""),
  /** Custom tables and text blocks printed above or below the line items. */
  contentSections: contentSectionsSchema,
  /** Terms & conditions sections (replace the notes and terms boxes on quotes). */
  termsSections: documentTermsSectionsSchema,
  lines: z.array(salesQuoteLineSchema).min(1, "Add at least one line").max(100),
});

export type SalesQuoteInput = z.input<typeof salesQuoteInputSchema>;
