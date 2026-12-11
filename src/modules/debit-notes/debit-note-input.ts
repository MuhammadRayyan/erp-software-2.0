import { documentSectionsShape } from "@/modules/document-sections/sections";
import { z } from "zod";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import {
  moneySchema,
  projectIdField,
  quantitySchema,
  amountsIncludeTaxSchema, documentDiscountShape, 
  discountTypeSchema, 
  discountValueSchema,
  lineCustomFieldsSchema,
} from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { LINE_DESCRIPTION_MAX } from "@/modules/documents/line-limits";

const debitNoteLineSchema = z.object({
  description: z.string().trim().min(1, "Enter a description").max(LINE_DESCRIPTION_MAX, `Keep the description under ${LINE_DESCRIPTION_MAX.toLocaleString("en")} characters`),
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: moneySchema,
  expenseAccountId: z.string().min(1, "Choose an expense account"),
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
});

export const debitNoteInputSchema = z.object({
  ...documentHeaderCustomFieldsShape,
  ...exchangeRateInputShape,
  supplierId: z.string().uuid("Choose a supplier"),
  projectId: projectIdField,
  purchaseInvoiceId: z.union([z.literal(""), z.string().uuid("Choose a posted invoice")]).optional().nullable(),
  amountsIncludeTax: amountsIncludeTaxSchema,
  ...documentDiscountShape,
  ...documentSectionsShape,
  date: z.iso.date("Enter a valid debit note date"),
  taxDate: z.union([z.literal(""), z.iso.date("Enter a valid tax date")]).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  lines: z.array(debitNoteLineSchema).min(1, "Add at least one line").max(100),
});

export type DebitNoteInput = z.input<typeof debitNoteInputSchema>;
