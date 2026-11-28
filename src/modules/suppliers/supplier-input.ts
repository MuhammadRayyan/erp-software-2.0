import { z } from "zod";
import {
  defaultCurrencyCodeSchema,
  normalisePartyIdentity,
  partyIdentityShape,
  phoneSchema,
  refinePartyIdentity,
} from "@/core/validation/party-schemas";

const optionalEmail = z.union([z.literal(""), z.email("Enter a valid email address")]);

export const supplierInputSchema = z.object({
  defaultCurrencyCode: defaultCurrencyCodeSchema,
  name: z.string().trim().min(2, "Enter a supplier name").max(160),
  email: optionalEmail.optional().default(""),
  phone: phoneSchema,
  ...partyIdentityShape,
  notes: z.string().trim().max(1_000).optional().default(""),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional().default(0),
  isActive: z.boolean().default(true),
}).superRefine(refinePartyIdentity).transform(normalisePartyIdentity);

export type SupplierInput = z.input<typeof supplierInputSchema>;
