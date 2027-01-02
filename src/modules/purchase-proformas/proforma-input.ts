import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { documentLines } from "@/modules/documents/document-lines";
import { exchangeRateInputShape } from "@/modules/currency/currency-input";
import { documentSectionsShape } from "@/modules/document-sections/sections";
import {
  projectIdField,
  amountsIncludeTaxSchema,
  documentDiscountShape,
} from "@/core/validation/document-schemas";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { proformaLineSchema, proformaRequestShape, refineProformaRequest } from "@/modules/proformas/proforma-request-input";

export const purchaseProformaInputSchema = z.object({
  version: versionInput,
  ...documentHeaderCustomFieldsShape,
  ...exchangeRateInputShape,
  supplierId: z.string().uuid("Choose a supplier"),
  projectId: projectIdField,
  purchaseOrderId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  purchaseQuoteId: z.union([z.literal(""), z.string().uuid()]).optional().default(""),
  amountsIncludeTax: amountsIncludeTaxSchema,
  ...documentDiscountShape,
  ...documentSectionsShape,
  ...proformaRequestShape,
  date: z.iso.date("Enter a valid date"),
  expectedDate: z.union([z.literal(""), z.iso.date("Enter a valid date")]).optional().default(""),
  reference: z.string().trim().max(100).optional().default(""),
  subject: z.string().trim().max(200, "Keep the subject under 200 characters").optional().default(""),
  notes: z.string().trim().max(1_000).optional().default(""),
  terms: z.string().trim().max(10_000).optional().default(""),
  lines: documentLines(proformaLineSchema),
}).superRefine(refineProformaRequest);

export type PurchaseProformaInput = z.input<typeof purchaseProformaInputSchema>;
