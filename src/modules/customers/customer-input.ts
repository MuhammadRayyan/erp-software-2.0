import { z } from "zod";
import {
  normalisePartyIdentity,
  partyIdentityShape,
  phoneSchema,
  refineElectronicAddressScheme,
  refinePartyIdentity,
} from "@/core/validation/party-schemas";
import {
  BUYER_DELIVERY_VALUES,
  deliveryForPredefinedEndpoint,
  normalizeTinInput,
  tinFromTrn,
  type BuyerDelivery,
} from "@/modules/einvoicing/domain/codelists/buyer-delivery";

const einvoicePartyKinds = ["business", "government", "consumer"] as const;
const UAE_ENDPOINT_SCHEME = "0235";

const isUae = (countryCode: string | undefined) => !countryCode || countryCode === "AE";

/**
 * E-invoicing identity of a customer (business schema v79), applied after the
 * shared party rules:
 * - the TIN is UAE only (cleared for a customer abroad);
 * - a TIN equal to the TRN's first 10 digits is not stored (it is derived,
 *   so it follows a corrected TRN);
 * - on the network, a predefined endpoint typed as the electronic address
 *   becomes the delivery choice, and a 10-digit UAE TIN typed there becomes
 *   the TIN (or is dropped when it is the TRN's): the electronic address only
 *   holds another Peppol ID;
 * - off the network the chosen delivery wins and the electronic address is
 *   not used, so it is cleared.
 */
function normaliseCustomerEInvoicing<T extends { trn?: string; countryCode?: string; tin?: string; einvoiceDelivery?: BuyerDelivery; electronicAddress?: string; electronicAddressScheme?: string }>(data: T): T {
  let tin = isUae(data.countryCode) ? normalizeTinInput(data.tin) : "";
  let delivery: BuyerDelivery = data.einvoiceDelivery ?? "network";
  let electronicAddress = data.electronicAddress?.trim() ?? "";
  let electronicAddressScheme = data.electronicAddressScheme?.trim() ?? "";
  const uaeScheme = !electronicAddressScheme || electronicAddressScheme === UAE_ENDPOINT_SCHEME;
  const predefined = uaeScheme && delivery === "network" ? deliveryForPredefinedEndpoint(electronicAddress) : null;
  if (predefined) {
    delivery = predefined;
    electronicAddress = "";
  } else if (uaeScheme && isUae(data.countryCode) && /^1\d{9}$/.test(electronicAddress)) {
    // Moved or dropped only when the address the e-invoice carries stays the same.
    if (!tin && electronicAddress !== tinFromTrn(data.trn)) tin = electronicAddress;
    if (electronicAddress === (tin || tinFromTrn(data.trn))) electronicAddress = "";
  }
  if (tin && tin === tinFromTrn(data.trn)) tin = "";
  if (delivery !== "network") electronicAddress = "";
  if (!electronicAddress) electronicAddressScheme = "";
  return { ...data, tin, einvoiceDelivery: delivery, electronicAddress, electronicAddressScheme };
}

export const customerInputSchema = z.object({
  name: z.string().trim().min(2, "Enter a customer name").max(100),
  email: z.union([z.email("Enter a valid email"), z.literal("")]).optional().default(""),
  phone: phoneSchema,
  ...partyIdentityShape,
  /** The buyer's 10-digit UAE TIN; empty means the first 10 digits of the TRN. */
  tin: z.string().trim().max(20).optional().default(""),
  einvoiceDelivery: z.enum(BUYER_DELIVERY_VALUES).optional().default("network"),
  buyerReference: z.string().trim().max(80).optional().default(""),
  einvoicePartyKind: z.enum(einvoicePartyKinds).optional().default("business"),
  deliveryAddress: z.string().trim().max(1000).optional().default(""),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional().default(0),
  /** Amount in the base currency as typed (e.g. "50000" or "50000.50"); stored in minor units. */
  creditLimit: z.union([z.literal(""), z.string().trim().regex(/^\d{1,13}(\.\d{1,3})?$/, "Enter an amount, e.g. 50000")]).optional().default(""),
  isActive: z.boolean().default(true),
}).superRefine((data, ctx) => {
  refinePartyIdentity(data, ctx);
  refineElectronicAddressScheme(data, ctx);
  if (data.tin && isUae(data.countryCode) && !/^1\d{9}$/.test(normalizeTinInput(data.tin))) {
    ctx.addIssue({ code: "custom", path: ["tin"], message: "TIN must be 10 digits starting with 1" });
  }
}).transform((data) => normaliseCustomerEInvoicing(normalisePartyIdentity(data)));

export type CustomerInput = z.input<typeof customerInputSchema>;
