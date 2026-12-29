import { versionInput } from "@/modules/shared/record-version-input";
import { documentSectionsShape } from "@/modules/document-sections/sections";
import { z } from "zod";
import { CREDIT_NOTE_REASON_CODE_VALUES } from "@/modules/einvoicing/domain/codelists";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { emirates } from "@/modules/tax/uae-vat-config";
import {
  itemIdField,
  moneySchema,
  projectIdField,
  quantitySchema,
amountsIncludeTaxSchema, documentDiscountShape, discountTypeSchema, discountValueSchema, lineCustomFieldsSchema } from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { lineDescriptionShape } from "@/modules/documents/line-description";

const creditNoteLineSchema = z.object({
  ...lineDescriptionShape,
  description: lineDescriptionShape.description.min(1, "Enter a description"),
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: moneySchema,
  salesAccountId: z.string().min(1, "Choose a sales account"),
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  /** The credited invoice line's item, kept for the e-invoice line (no stock effect). */
  itemId: itemIdField,
  customFields: lineCustomFieldsSchema,
});

export const creditNoteInputSchema = z.object({
  version: versionInput,
  ...documentHeaderCustomFieldsShape,
  ...exchangeRateInputShape,
  customerId: z.string().uuid("Choose a customer"),
  projectId: projectIdField,
  sourceInvoiceId: z.string().uuid("Choose a posted invoice"),
  amountsIncludeTax: amountsIncludeTaxSchema,
  ...documentDiscountShape,
  ...documentSectionsShape,
  date: z.iso.date("Enter a valid credit note date"),
  taxDate: z.union([z.literal(""), z.iso.date("Enter a valid tax date")]).optional().default(""),
  supplyEmirate: z.union([z.literal(""), z.enum(emirates)]).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  reason: z.string().trim().max(500).optional().default(""),
  /** Credit note reason code (BTAE-03): DL8.61.1.A–E or VD (volume discount). */
  einvoiceReasonCode: z.union([z.literal(""), z.enum(CREDIT_NOTE_REASON_CODE_VALUES)]).optional().default(""),
  notes: z.string().trim().max(2000).optional().default(""),
  terms: z.string().trim().max(10_000).optional().default(""),
  lines: z.array(creditNoteLineSchema).min(1, "Add at least one line").max(100),
});

export type CreditNoteInput = z.input<typeof creditNoteInputSchema>;
