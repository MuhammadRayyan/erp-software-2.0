import { z } from "zod";
import { businessInputSchema } from "@/core/businesses/business-input";
import { emirates } from "@/modules/tax/uae-vat-config";
import { normalizeTrnInput, validateUaeTrn } from "@/modules/tax/trn-validation";

/**
 * New business: the required basics plus optional address and VAT details,
 * so the setup checklist starts partly done. Everything optional can be
 * filled in later from Settings.
 */
export const newBusinessInputSchema = businessInputSchema
  .extend({
    addressLine1: z.string().trim().max(255).optional().default(""),
    city: z.string().trim().max(100).optional().default(""),
    emirate: z.union([z.literal(""), z.enum(emirates)]).optional().default(""),
    /** "later" = not answered yet. */
    vatStatus: z.enum(["later", "no", "yes"]).optional().default("later"),
    trn: z.string().trim().max(30).optional().default("").transform((value) => normalizeTrnInput(value)),
    vatEffectiveDate: z.union([z.literal(""), z.iso.date()]).optional().default(""),
  })
  .superRefine((data, context) => {
    if (data.vatStatus !== "yes") return;
    const check = validateUaeTrn(data.trn);
    if (!data.trn) context.addIssue({ code: "custom", path: ["trn"], message: "Enter the 15-digit TRN." });
    else if (!check.validFormat) context.addIssue({ code: "custom", path: ["trn"], message: check.message });
    if (!data.vatEffectiveDate) {
      context.addIssue({ code: "custom", path: ["vatEffectiveDate"], message: "Enter the date VAT registration started." });
    }
    if (!data.emirate) context.addIssue({ code: "custom", path: ["emirate"], message: "Choose the emirate." });
  });

export type NewBusinessInput = z.input<typeof newBusinessInputSchema>;
