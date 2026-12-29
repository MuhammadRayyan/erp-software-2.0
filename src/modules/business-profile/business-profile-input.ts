import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import { phoneSchema } from "@/core/validation/party-schemas";

export const businessProfileInputSchema = z.object({
  version: versionInput,
  legalName: z.string().trim().max(150).optional().default(""),
  tradingName: z.string().trim().max(150).optional().default(""),
  companyRegistrationNumber: z.string().trim().max(100).optional().default(""),
  taxId: z.string().trim().max(50).optional().default(""),
  email: z.string().trim().max(150).optional().default(""),
  phone: phoneSchema,
  website: z.string().trim().max(200).optional().default(""),
  addressLine1: z.string().trim().max(255).optional().default(""),
  addressLine2: z.string().trim().max(255).optional().default(""),
  city: z.string().trim().max(100).optional().default(""),
  stateOrEmirate: z.string().trim().max(100).optional().default(""),
  postalCode: z.string().trim().max(50).optional().default(""),
  country: z.string().trim().max(100).optional().default("United Arab Emirates"),
  countryCode: z.string().trim().max(10).optional().default("AE"),
  // A web address, or an uploaded image stored as a data URL (shrunk in the browser to ≤ 200 KB).
  logoUrl: z
    .string()
    .trim()
    .max(300_000, "The logo image is too large. Use one under 200 KB.")
    .refine(
      (value) => !value || /^https?:\/\//i.test(value) || /^data:image\/(png|jpeg|gif|webp);base64,[A-Za-z0-9+/]+=*$/.test(value),
      "Use a web address starting with https:// or upload a PNG, JPG, GIF or WebP image.",
    )
    .optional()
    .default(""),
  molEstablishmentId: z.string().trim().max(30).optional().default(""),
  wpsBankRoutingCode: z.string().trim().max(20).optional().default(""),
});

export type BusinessProfileInput = z.input<typeof businessProfileInputSchema>;

export const MONTH_NAMES = [
  "January", "February", "March", "April", "May", "June",
  "July", "August", "September", "October", "November", "December",
];

/** The last day of 2026 the way each choice prints it. */
export const DATE_FORMAT_LABELS = {
  "DD MMM YYYY": "31 Dec 2026",
  "DD/MM/YYYY": "31/12/2026",
  "YYYY-MM-DD": "2026-12-31",
  "MM/DD/YYYY": "12/31/2026",
} as const;

export const localizationInputSchema = z.object({
  dateFormat: z.enum(["DD/MM/YYYY", "YYYY-MM-DD", "MM/DD/YYYY", "DD MMM YYYY"]).default("DD MMM YYYY"),
  financialYearStartMonth: z.coerce.number().int().min(1).max(12).default(1),
});

export type LocalizationInput = z.infer<typeof localizationInputSchema>;
