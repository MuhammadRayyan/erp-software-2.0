import { versionInput } from "@/modules/shared/record-version-input";
import { documentSectionsShape } from "@/modules/document-sections/sections";
import { z } from "zod";
import { documentLines } from "@/modules/documents/document-lines";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import {
  itemIdField,
  unitPriceSchema,
  projectIdField,
  quantitySchema,
amountsIncludeTaxSchema, documentDiscountShape, discountTypeSchema, discountValueSchema, lineCustomFieldsSchema } from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { lineDescriptionShape } from "@/modules/documents/line-description";
import { knownDocumentsShape } from "@/modules/documents/made-meanwhile";
import { linePartShape } from "@/modules/documents/line-part";

const purchaseInvoiceLineSchema = z.object({
  itemId: itemIdField,
  ...lineDescriptionShape,
  quantity: quantitySchema,
  ...linePartShape,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: unitPriceSchema,
  expenseAccountId: z.string().min(1, "Choose an account"),
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
  /** Unit of a line without an item (e.g. read from an uploaded bill); empty uses the default unit. */
  unitId: z.string().max(64).optional().default(""),
});

export const purchaseInvoiceInputSchema = z.object({
  version: versionInput,
  ...knownDocumentsShape,
  ...documentHeaderCustomFieldsShape,
  ...exchangeRateInputShape,
  supplierId: z.string().uuid("Choose a supplier"),
  projectId: projectIdField,
  /** Empty for a till receipt, which has none. */
  supplierInvoiceNumber: z.string().trim().max(100).optional().default(""),
  invoiceDate: z.iso.date("Enter a valid invoice date"),
  taxDate: z.union([z.literal(""), z.iso.date("Enter a valid tax date")]).optional().default(""),
  amountsIncludeTax: amountsIncludeTaxSchema,
  ...documentDiscountShape,
  ...documentSectionsShape,
  dueDate: z.iso.date("Enter a valid due date"),
  /** Only bills from before have one; the form no longer asks. */
  reference: z.string().trim().max(100).optional().default(""),
  subject: z.string().trim().max(200, "Keep the subject under 200 characters").optional().default(""),
  notes: z.string().trim().max(1_000).optional().default(""),
  terms: z.string().trim().max(10_000).optional().default(""),
  purchaseOrderId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  /** The supplier pro forma this bill was copied from (it shows the bill as "copied to"; nothing else changes). */
  purchaseProformaId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  /** The goods receipt this bill was made from: saving the new bill links the two, line by line. */
  goodsReceiptId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  /** The uploaded bill this invoice was read from (Upload bill); its file becomes the invoice's source document. */
  billScanId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  applyAvailablePrepayment: z.boolean().optional().default(false),
  applyPrepaymentPaymentId: z.string().optional().default(""),
  applyPrepaymentAmount: z.string().optional().default(""),
  lines: documentLines(purchaseInvoiceLineSchema),
});

export type PurchaseInvoiceInput = z.input<typeof purchaseInvoiceInputSchema>;
export type SavedPurchaseInvoiceInput = z.output<typeof purchaseInvoiceInputSchema>;


