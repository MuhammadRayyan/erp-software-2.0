import { versionInput } from "@/modules/shared/record-version-input";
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
  isPredefinedEndpoint,
  normalizeTinInput,
  tinFromTrn,
  type BuyerDelivery,
} from "@/modules/einvoicing/domain/codelists/buyer-delivery";

const einvoicePartyKinds = ["business", "government", "consumer"] as const;
const UAE_ENDPOINT_SCHEME = "0235";

const isUae = (countryCode: string | undefined) => !countryCode || countryCode === "AE";

/** Until someone chooses: a customer abroad is off the UAE network, unless it has a UAE TRN or a Peppol ID. */
export const defaultDelivery = (data: { countryCode?: string; trn?: string; electronicAddress?: string }): BuyerDelivery =>
  isUae(data.countryCode) || tinFromTrn(data.trn) || data.electronicAddress?.trim() ? "network" : "not_on_einvoicing";

/**
 * E-invoicing identity of a customer (business schema v79, v88), applied after
 * the shared party rules:
 * - a UAE customer's TIN equal to the TRN's first 10 digits is not stored (it
 *   is derived, so it follows a corrected TRN); a customer abroad keeps its
 *   own tax number as typed;
 * - on the network, a predefined address (99000000xx) typed as the Peppol ID
 *   means "not on the network", and a 10-digit UAE TIN typed there becomes the
 *   TIN (or is dropped when it is the TRN's): the Peppol ID only holds another
 *   Peppol ID;
 * - off the network the Peppol ID is not used, so it is cleared.
 */
function normaliseCustomerEInvoicing<T extends { trn?: string; countryCode?: string; tin?: string; einvoiceDelivery?: BuyerDelivery; electronicAddress?: string; electronicAddressScheme?: string }>(data: T): T {
  let tin = isUae(data.countryCode) ? normalizeTinInput(data.tin) : (data.tin ?? "").trim();
  let delivery: BuyerDelivery = data.einvoiceDelivery ?? defaultDelivery(data);
  let electronicAddress = data.electronicAddress?.trim() ?? "";
  let electronicAddressScheme = data.electronicAddressScheme?.trim() ?? "";
  const uaeScheme = !electronicAddressScheme || electronicAddressScheme === UAE_ENDPOINT_SCHEME;
  if (uaeScheme && delivery === "network" && isPredefinedEndpoint(electronicAddress)) {
    delivery = "not_on_einvoicing";
    electronicAddress = "";
  } else if (uaeScheme && isUae(data.countryCode) && /^1\d{9}$/.test(electronicAddress)) {
    // Moved or dropped only when the address the e-invoice carries stays the same.
    if (!tin && electronicAddress !== tinFromTrn(data.trn)) tin = electronicAddress;
    if (electronicAddress === (tin || tinFromTrn(data.trn))) electronicAddress = "";
  }
  if (tin && isUae(data.countryCode) && tin === tinFromTrn(data.trn)) tin = "";
  if (delivery !== "network") electronicAddress = "";
  if (!electronicAddress) electronicAddressScheme = "";
  return { ...data, tin, einvoiceDelivery: delivery, electronicAddress, electronicAddressScheme };
}

export const customerInputSchema = z.object({
  version: versionInput,
  name: z.string().trim().min(2, "Enter a customer name").max(160),
  email: z.union([z.email("Enter a valid email"), z.literal("")]).optional().default(""),
  phone: phoneSchema,
  ...partyIdentityShape,
  /** A UAE buyer's 10-digit TIN (empty: the first 10 digits of the TRN); a buyer abroad: its own tax number, any format. */
  tin: z.string().trim().max(30).optional().default(""),
  einvoiceDelivery: z.enum(BUYER_DELIVERY_VALUES).optional(),
  buyerReference: z.string().trim().max(80).optional().default(""),
  einvoicePartyKind: z.enum(einvoicePartyKinds).optional().default("business"),
  /** In the seller's own Tax Group: its invoices need no e-invoice (Ministerial Decision 269 of 2026, Art. 4(1)(f)). */
  einvoiceSameTaxGroup: z.boolean().optional().default(false),
  deliveryAddress: z.string().trim().max(1000).optional().default(""),
  /** A term of Settings; empty with 0 days: nothing agreed, the default applies. */
  paymentTermsId: z.string().trim().max(100).optional().default(""),
  paymentTermsDays: z.coerce.number().int().min(0).max(365).optional().default(0),
  /** Amount in the base currency as typed (e.g. "50000" or "50000.50"); stored in minor units. */
  creditLimit: z.union([z.literal(""), z.string().trim().regex(/^\d{1,13}(\.\d{1,3})?$/, "Enter an amount, e.g. 50000")]).optional().default(""),
  /** For a new one: the currency its first document starts in; empty: the business's own. After that it follows the documents. */
  defaultCurrencyCode: z.union([z.literal(""), z.string().trim().toUpperCase().regex(/^[A-Z]{3}$/, "Choose a currency")]).optional().default(""),
  isActive: z.boolean().default(true),
}).superRefine((data, ctx) => {
  refinePartyIdentity(data, ctx);
  refineElectronicAddressScheme(data, ctx);
  // Without a scheme a Peppol ID is saved under the UAE TIN scheme (0235), which a customer abroad's ID is not.
  const peppolId = data.electronicAddress?.trim();
  if (peppolId && !data.electronicAddressScheme?.trim() && !isUae(data.countryCode) && (data.einvoiceDelivery ?? "network") === "network" && !isPredefinedEndpoint(peppolId)) {
    ctx.addIssue({ code: "custom", path: ["electronicAddressScheme"], message: "Choose the scheme of the Peppol ID" });
  }
  if (data.tin && isUae(data.countryCode) && !/^1\d{9}$/.test(normalizeTinInput(data.tin))) {
    ctx.addIssue({ code: "custom", path: ["tin"], message: "TIN must be 10 digits starting with 1" });
  }
}).transform((data) => normaliseCustomerEInvoicing(normalisePartyIdentity(data)));

export type CustomerInput = z.input<typeof customerInputSchema>;

/** What an e-invoice most often lacks of a customer: asked for on the E-invoice tab itself. */
export const customerDetailsSchema = z.object({
  trn: z.string().trim().max(20),
  addressLine1: z.string().trim().max(255),
  city: z.string().trim().max(120),
  countrySubdivision: z.string().trim().max(120),
}).partial();
export type CustomerDetails = z.infer<typeof customerDetailsSchema>;
