import { z } from "zod";
import { emirates } from "./uae-vat-config";
import { normalizeTrnInput, validateUaeTrn } from "./trn-validation";

const optionalDate = z.union([z.literal(""), z.iso.date("Enter a valid date")]).optional().default("");
const optionalEmirate = z.union([z.literal(""), z.enum(emirates)]).optional().default("");

export const taxSettingsInputSchema = z.object({
  vatRegistered: z.boolean().default(false),
  trn: z.string().trim().max(30).optional().default("").transform((v) => normalizeTrnInput(v)),
  enforceTrnChecksum: z.boolean().optional().default(false),
  vatRegistrationEffectiveDate: optionalDate,
  vatDeregistrationDate: optionalDate,
  defaultSupplyEmirate: optionalEmirate,
}).superRefine((data, context) => {
  if (data.vatRegistered && !data.trn) {
    context.addIssue({ code: "custom", path: ["trn"], message: "Enter the business TRN." });
  }
  if (data.trn) {
    const check = validateUaeTrn(data.trn);
    if (!check.validFormat) {
      context.addIssue({ code: "custom", path: ["trn"], message: "A UAE TRN is 15 digits starting with 1." });
    } else if (data.enforceTrnChecksum && !check.validChecksum) {
      context.addIssue({
        code: "custom",
        path: ["trn"],
        message: "TRN fails the 15-digit Luhn mod-10 checksum verification.",
      });
    }
  }
  if (data.vatRegistered && !data.defaultSupplyEmirate) {
    context.addIssue({ code: "custom", path: ["defaultSupplyEmirate"], message: "Choose the emirate." });
  }
  if (data.vatDeregistrationDate && data.vatRegistrationEffectiveDate &&
      data.vatDeregistrationDate < data.vatRegistrationEffectiveDate) {
    context.addIssue({ code: "custom", path: ["vatDeregistrationDate"], message: "This is before the registration date." });
  }
});

export type TaxSettingsInput = z.input<typeof taxSettingsInputSchema>;

