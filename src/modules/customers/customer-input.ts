import { z } from "zod";
import {
  defaultCurrencyCodeSchema,
  normalisePartyIdentity,
  partyIdentityShape,
  phoneSchema,
  refinePartyIdentity,
} from "@/core/validation/party-schemas";

export const einvoicePartyKinds = ["business", "government", "consumer"] as const;

export const customerInputSchema = z.object({
  defaultCurrencyCode: defaultCurrencyCodeSchema,
  name: z.string().trim().min(2, "Enter a customer name").max(100),
  email: z.union([z.email("Enter a valid email"), z.literal("")]).optional().default(""),
  phone: phoneSchema,
  ...partyIdentityShape,
  buyerReference: z.string().trim().max(80).optional().default(""),
  einvoicePartyKind: z.enum(einvoicePartyKinds).optional().default("business"),
  deliveryAddress: z.string().trim().max(1000).optional().default(""),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional().default(0),
  creditLimitMinor: z.union([z.coerce.number().int().min(0), z.literal("")]).optional().transform(v => v === "" ? null : v),
  isActive: z.boolean().default(true),
}).superRefine(refinePartyIdentity).transform(normalisePartyIdentity);

export type CustomerInput = z.input<typeof customerInputSchema>;
