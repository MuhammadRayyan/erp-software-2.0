import { z } from "zod";
import { emirates } from "@/modules/tax/uae-vat-config";
import { normalizeTrnInput, validateUaeTrn } from "@/modules/tax/trn-validation";

/** The first step of "Get started": what stands on every invoice, and the two questions about VAT. */
export const businessBasicsSchema = z.object({
  legalName: z.string().trim().min(1, "Enter the name").max(255),
  addressLine1: z.string().trim().min(1, "Enter the address").max(255),
  city: z.string().trim().max(100),
  emirate: z.union([z.literal(""), z.enum(emirates)]),
  vatRegistered: z.enum(["", "yes", "no"]),
  trn: z.string().trim().max(30).transform((value) => normalizeTrnInput(value)),
  /** "When you type a price, is VAT already in it?" */
  pricesIncludeVat: z.enum(["", "yes", "no"]),
}).superRefine((data, context) => {
  const ask = (path: string, message: string) => context.addIssue({ code: "custom", path: [path], message });
  if (!data.vatRegistered) return ask("vatRegistered", "Choose Yes or No");
  if (data.vatRegistered === "no") return;
  const check = validateUaeTrn(data.trn);
  if (!data.trn) ask("trn", "Enter the TRN");
  else if (!check.validFormat) ask("trn", "A UAE TRN is 15 digits starting with 1.");
  if (!data.emirate) ask("emirate", "Choose the emirate");
  if (!data.pricesIncludeVat) ask("pricesIncludeVat", "Choose one");
});

export type BusinessBasicsInput = z.input<typeof businessBasicsSchema>;
