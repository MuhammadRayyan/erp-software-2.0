import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { knownDocumentsShape } from "@/modules/documents/made-meanwhile";
import { LINE_NEEDS_TEXT, lineNeedsText, optionalUuid, stockDocumentHeaderShape, stockDocumentLineShape } from "./stock-document-input";

const unitCost = z.string().trim().regex(/^\d{1,10}(?:\.\d{1,2})?$/, "Enter a unit cost with up to 2 decimals");

export const goodsReceiptInputSchema = z.object({
  version: versionInput,
  ...knownDocumentsShape,
  supplierId: z.string().uuid("Choose a supplier"),
  purchaseQuoteId: optionalUuid,
  purchaseOrderId: optionalUuid,
  purchaseInvoiceId: optionalUuid,
  date: z.iso.date("Enter a valid receipt date"),
  ...stockDocumentHeaderShape,
  lines: z.array(z.object({
    ...stockDocumentLineShape,
    unitCost,
    purchaseOrderLineId: optionalUuid,
    purchaseInvoiceLineId: optionalUuid,
  }).refine(lineNeedsText, LINE_NEEDS_TEXT)).min(1, "Add at least one line").max(100),
});
export type GoodsReceiptInput = z.input<typeof goodsReceiptInputSchema>;
