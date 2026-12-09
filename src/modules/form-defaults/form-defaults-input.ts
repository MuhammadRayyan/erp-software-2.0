import { z } from "zod";
import { FORM_TYPES } from "./form-defaults-service";

export const formTypeSchema = z.enum(FORM_TYPES, "Unsupported form type.");

/** Mirrors FormDefaultValues; unknown keys are dropped. */
export const formDefaultValuesSchema = z.object({
  amountsIncludeTax: z.boolean().optional(),
  showDiscounts: z.boolean().optional(),
  showLineNumber: z.boolean().optional(),
  showDescription: z.boolean().optional(),
  showTaxCode: z.boolean().optional(),
  defaultPaymentTermsDays: z.number().int("Payment terms must be a whole number of days.").min(0).max(365).optional(),
  defaultTaxCodeId: z.string().max(100).optional(),
  defaultSalesAccountId: z.string().max(100).optional(),
  defaultExpenseAccountId: z.string().max(100).optional(),
  defaultNotes: z.string().max(16000, "Default notes are too long.").optional(),
  defaultTerms: z.string().max(16000, "Default terms are too long.").optional(),
});
