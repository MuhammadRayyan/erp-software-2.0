import { versionInput } from "@/modules/shared/record-version-input";
import { z } from "zod";
import {
  normalisePartyIdentity,
  partyIdentityShape,
  phoneSchema,
  refinePartyIdentity,
} from "@/core/validation/party-schemas";

const optionalEmail = z.union([z.literal(""), z.email("Enter a valid email address")]);

export const supplierInputSchema = z.object({
  version: versionInput,
  name: z.string().trim().min(2, "Enter a supplier name").max(160),
  email: optionalEmail.optional().default(""),
  phone: phoneSchema,
  ...partyIdentityShape,
  notes: z.string().trim().max(1_000).optional().default(""),
  /** A term of Settings; empty with 0 days: nothing agreed, the default applies. */
  paymentTermsId: z.string().trim().max(100).optional().default(""),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional().default(0),
  /** For a new one: the currency its first document starts in; empty: the business's own. After that it follows the documents. */
  defaultCurrencyCode: z.union([z.literal(""), z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Choose a currency")]).optional().default(""),
  isActive: z.boolean().default(true),
}).superRefine(refinePartyIdentity).transform(normalisePartyIdentity);

export type SupplierInput = z.input<typeof supplierInputSchema>;
