import { z } from "zod";
import {
  normalisePartyIdentity,
  partyIdentityShape,
  phoneSchema,
  refinePartyIdentity,
} from "@/core/validation/party-schemas";

export const einvoicePartyKinds = ["business", "government", "consumer"] as const;

export const customerInputSchema = z.object({
  name: z.string().trim().min(2, "Enter a customer name").max(100),
  email: z.union([z.email("Enter a valid email"), z.literal("")]).optional().default(""),
  phone: phoneSchema,
  ...partyIdentityShape,
  buyerReference: z.string().trim().max(80).optional().default(""),
  einvoicePartyKind: z.enum(einvoicePartyKinds).optional().default("business"),
  deliveryAddress: z.string().trim().max(1000).optional().default(""),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional().default(0),
  /** Amount in the base currency as typed (e.g. "50000" or "50000.50"); stored in minor units. */
  creditLimit: z.union([z.literal(""), z.string().trim().regex(/^\d{1,13}(\.\d{1,3})?$/, "Enter an amount, e.g. 50000")]).optional().default(""),
  isActive: z.boolean().default(true),
}).superRefine(refinePartyIdentity).transform(normalisePartyIdentity);

export type CustomerInput = z.input<typeof customerInputSchema>;
