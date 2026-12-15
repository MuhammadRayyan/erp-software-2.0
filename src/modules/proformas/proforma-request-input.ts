import { z } from "zod";
import {
  discountTypeSchema,
  discountValueSchema,
  itemIdField,
  lineCustomFieldsSchema,
  moneySchema,
  projectIdField,
  quantitySchema,
} from "@/core/validation/document-schemas";
import { LINE_DESCRIPTION_MAX } from "@/modules/documents/line-limits";
import { parsePositiveNumber } from "@/modules/documents/engine/order-invoicing-math";

/** A pro forma line (both sides), as on quotes. */
export const proformaLineSchema = z.object({
  itemId: itemIdField,
  description: z.string().trim().min(1, "Enter a description").max(LINE_DESCRIPTION_MAX, `Keep the description under ${LINE_DESCRIPTION_MAX.toLocaleString("en")} characters`),
  quantity: quantitySchema,
  discountType: discountTypeSchema,
  discountValue: discountValueSchema,
  unitPrice: moneySchema,
  taxCodeId: z.string().min(1, "Choose a tax code"),
  projectId: projectIdField,
  customFields: lineCustomFieldsSchema,
});

/** What a pro forma asks for (form fields shared by both sides). */
export const proformaRequestShape = {
  requestMode: z.enum(["full", "percentage", "amount"]).optional().default("full"),
  requestValue: z.string().trim().max(40).optional().default(""),
  requestIncludesVat: z.boolean().optional().default(false),
  showFullValue: z.boolean().optional().default(true),
};

/** A percentage or an amount needs a number (the server checks it against the total). */
export function refineProformaRequest(data: { requestMode: string; requestValue: string }, ctx: z.RefinementCtx) {
  if (data.requestMode === "full") return;
  const number = parsePositiveNumber(data.requestValue);
  if (number === null) {
    ctx.addIssue({ code: "custom", path: ["requestValue"], message: data.requestMode === "percentage" ? "Enter a percentage" : "Enter an amount" });
  } else if (data.requestMode === "percentage" && number > 100) {
    ctx.addIssue({ code: "custom", path: ["requestValue"], message: "Enter a percentage up to 100" });
  }
}
