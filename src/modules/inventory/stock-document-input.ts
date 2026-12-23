import { z } from "zod";
import { itemIdField, lineCustomFieldsSchema, projectIdField, quantitySchema } from "@/core/validation/document-schemas";
import { DOCUMENT_TERMS_MAX, documentSectionsShape } from "@/modules/document-sections/sections";
import { documentHeaderCustomFieldsShape } from "@/modules/documents/document-extras-input";
import { LINE_DESCRIPTION_MAX } from "@/modules/documents/line-limits";

/** What delivery notes and goods receipts share: any line a quote or invoice can have, an item only where stock is tracked. */
export const optionalUuid = z.union([z.literal(""), z.string().uuid()]).optional().default("");

export const stockDocumentHeaderShape = {
  /** Blank: the default location, when the document moves stock. */
  locationId: z.string().optional().default(""),
  /** Off: recorded without moving stock. */
  updatesStock: z.boolean().optional().default(true),
  reference: z.string().trim().max(100).optional().default(""),
  subject: z.string().trim().max(200, "Keep the subject under 200 characters").optional().default(""),
  projectId: optionalUuid,
  notes: z.string().trim().max(1_000).optional().default(""),
  terms: z.string().trim().max(DOCUMENT_TERMS_MAX).optional().default(""),
  ...documentSectionsShape,
  ...documentHeaderCustomFieldsShape,
};

export const stockDocumentLineShape = {
  itemId: itemIdField,
  description: z.string().trim().max(LINE_DESCRIPTION_MAX, `Keep the description under ${LINE_DESCRIPTION_MAX.toLocaleString("en")} characters`),
  quantity: quantitySchema,
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
};

/** A line says what it is: an item, or a description. */
export const lineNeedsText = (line: { itemId: string; description: string }) => Boolean(line.itemId || line.description);
export const LINE_NEEDS_TEXT = { path: ["description"], message: "Enter a description" };
