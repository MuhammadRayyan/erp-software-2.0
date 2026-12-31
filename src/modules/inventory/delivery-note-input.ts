import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { knownDocumentsShape } from "@/modules/documents/made-meanwhile";
import { moneySchema } from "@/core/validation/document-schemas";
import { LINE_NEEDS_TEXT, lineNeedsText, optionalUuid, stockDocumentHeaderShape, stockDocumentLineShape } from "./stock-document-input";

export const deliveryNoteInputSchema = z.object({
  version: versionInput,
  ...knownDocumentsShape,
  customerId: z.string().uuid("Choose a customer"),
  salesQuoteId: optionalUuid,
  salesOrderId: optionalUuid,
  salesInvoiceId: optionalUuid,
  date: z.iso.date("Enter a valid delivery date"),
  /** Currency of the line prices (the business's own when left out). */
  currencyCode: z.union([z.literal(""), z.string().length(3)]).optional().default(""),
  ...stockDocumentHeaderShape,
  lines: z.array(z.object({
    ...stockDocumentLineShape,
    /** Per unit, before VAT; empty when the note carries no prices. */
    unitPrice: z.union([z.literal(""), moneySchema]).optional().default(""),
    salesInvoiceLineId: optionalUuid,
  }).refine(lineNeedsText, LINE_NEEDS_TEXT)).min(1, "Add at least one line").max(100),
});
export type DeliveryNoteInput = z.input<typeof deliveryNoteInputSchema>;
