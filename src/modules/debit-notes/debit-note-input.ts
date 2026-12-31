import { versionInput } from "@/modules/shared/record-version-input";
import { documentSectionsShape } from "@/modules/document-sections/sections";
import { z } from "zod";
import { documentLines } from "@/modules/documents/document-lines";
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
import { lineDescriptionShape } from "@/modules/documents/line-description";

/** What `reference` is on a debit note: the number of the paper the supplier sent. */
export const SUPPLIER_NOTE_NUMBER = "Supplier's credit note no.";

const debitNoteLineSchema = z.object({
  ...lineDescriptionShape,
  /** The purchase invoice's item the line debits; kept to say what is still in stock. */
  itemId: z.string().optional().default(""),
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: moneySchema,
  expenseAccountId: z.string().min(1, "Choose an account"),
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
});

export const debitNoteInputSchema = z.object({
  version: versionInput,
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
  lines: documentLines(debitNoteLineSchema),
});

export type DebitNoteInput = z.input<typeof debitNoteInputSchema>;
