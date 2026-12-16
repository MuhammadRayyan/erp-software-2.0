import { z } from "zod";

import { normalizeTrnInput, validateUaeTrn } from "@/modules/tax/trn-validation";
import { parseEmirate } from "@/modules/einvoicing/domain/codelists/emirates";
import { LEGAL_REGISTRATION_TYPE_CODES } from "@/modules/einvoicing/domain/codelists/registration-types";
import { ELECTRONIC_ADDRESS_SCHEMES } from "@/modules/einvoicing/domain/codelists/generated/electronic-address-schemes";

/** Peppol participant scheme for the UAE (TIN-based endpoint); mirrors the e-invoicing codelists. */
const UAE_ENDPOINT_SCHEME = "0235";

const legalRegistrationIdentifierSchema = z.string().trim().max(80).optional().default("");
const electronicAddressSchema = z.string().trim().max(80).optional().default("");
const electronicAddressSchemeSchema = z.string().trim().max(10).optional().default("");

export const phoneSchema = z.union([
  z.literal(""),
  z.string()
    .trim()
    .max(30, "Phone number cannot exceed 30 characters")
    .refine((val) => {
      if (!/^\+?[0-9\s\-().]{7,30}$/.test(val)) return false;
      const digits = val.replace(/\D/g, "");
      return digits.length >= 7 && digits.length <= 15;
    }, {
      message: "Enter a valid phone number (7-15 digits, e.g. +971 50 123 4567)",
    }),
]).optional().default("");

const optionalText = (max: number) => z.string().trim().max(max).optional().default("");

/**
 * Identity, structured address and e-invoicing identifiers shared by customers
 * and suppliers. Each fact has one column; the forms bind to these names.
 */
export const partyIdentityShape = {
  /** UAE TRN when the country is AE (or not set); a foreign tax id otherwise. */
  trn: optionalText(50),
  addressLine1: optionalText(160),
  addressLine2: optionalText(160),
  city: optionalText(80),
  /** Emirate slug when the country is AE; free-text region otherwise. */
  countrySubdivision: optionalText(80),
  postalCode: optionalText(20),
  countryCode: z.string().trim().toUpperCase().regex(/^$|^[A-Z]{2}$/, "Use a two-letter country code").optional().default(""),
  legalRegistrationIdentifier: legalRegistrationIdentifierSchema,
  legalRegistrationType: z.union([z.literal(""), z.enum(LEGAL_REGISTRATION_TYPE_CODES)]).optional().default(""),
  legalRegistrationAuthority: optionalText(80),
  electronicAddress: electronicAddressSchema,
  electronicAddressScheme: electronicAddressSchemeSchema,
};

type PartyIdentityValues = {
  trn?: string;
  countryCode?: string;
  countrySubdivision?: string;
  electronicAddress?: string;
  electronicAddressScheme?: string;
  legalRegistrationIdentifier?: string;
  legalRegistrationType?: string;
};

const isUae = (countryCode: string | undefined) => !countryCode || countryCode === "AE";

/** Cross-field rules shared by the customer and supplier schemas. */
export function refinePartyIdentity(data: PartyIdentityValues, ctx: z.RefinementCtx) {
  if (data.trn && isUae(data.countryCode) && !validateUaeTrn(data.trn).validFormat) {
    ctx.addIssue({ code: "custom", path: ["trn"], message: "UAE TRN must be exactly 15 numeric digits starting with 1" });
  }
  if (data.countrySubdivision && data.countryCode === "AE" && !parseEmirate(data.countrySubdivision)) {
    ctx.addIssue({ code: "custom", path: ["countrySubdivision"], message: "Choose an emirate" });
  }
  if (data.legalRegistrationType && !data.legalRegistrationIdentifier) {
    ctx.addIssue({ code: "custom", path: ["legalRegistrationIdentifier"], message: "Enter the registration number for the selected type" });
  }
}

const ELECTRONIC_ADDRESS_SCHEME_CODES: ReadonlySet<string> = new Set(ELECTRONIC_ADDRESS_SCHEMES.map((scheme) => scheme.code));

/**
 * Customers: a Peppol ID's scheme must be one PINT AE accepts (its EAS code
 * list), checked when an ID is entered on the network; an empty scheme means 0235. Not
 * applied to suppliers, whose form has no scheme field to show the error on.
 */
export function refineElectronicAddressScheme(data: { electronicAddress?: string; electronicAddressScheme?: string; einvoiceDelivery?: string }, ctx: z.RefinementCtx) {
  // Off the network the Peppol ID is not used (and is cleared on save), so its scheme is not checked.
  if ((data.einvoiceDelivery ?? "network") !== "network") return;
  const scheme = data.electronicAddressScheme?.trim();
  if (data.electronicAddress?.trim() && scheme && !ELECTRONIC_ADDRESS_SCHEME_CODES.has(scheme)) {
    ctx.addIssue({ code: "custom", path: ["electronicAddressScheme"], message: "Choose a scheme from the list" });
  }
}

/**
 * Stores a UAE TRN digits-only and an emirate as its slug. The electronic
 * address scheme defaults to the UAE scheme (0235) when an address is given
 * (the supplier form has no scheme field; on the customer form an empty
 * scheme means 0235) and is cleared when there is none.
 */
export function normalisePartyIdentity<T extends PartyIdentityValues>(data: T): T {
  const electronicAddress = data.electronicAddress?.trim() ?? "";
  return {
    ...data,
    electronicAddressScheme: electronicAddress ? (data.electronicAddressScheme?.trim() || UAE_ENDPOINT_SCHEME) : "",
    trn: data.trn && isUae(data.countryCode) ? normalizeTrnInput(data.trn) : data.trn,
    countrySubdivision: data.countryCode === "AE" ? (parseEmirate(data.countrySubdivision) ?? "") : data.countrySubdivision,
  };
}

/** Empty strings from the form become NULL columns. */
export function partyIdentityColumns(data: {
  trn?: string; addressLine1?: string; addressLine2?: string; city?: string;
  countrySubdivision?: string; postalCode?: string; countryCode?: string;
  legalRegistrationIdentifier?: string; legalRegistrationType?: string; legalRegistrationAuthority?: string;
  electronicAddress?: string; electronicAddressScheme?: string;
}) {
  const orNull = (value: string | undefined) => (value && value.trim() ? value.trim() : null);
  return {
    trn: orNull(data.trn),
    addressLine1: orNull(data.addressLine1),
    addressLine2: orNull(data.addressLine2),
    city: orNull(data.city),
    countrySubdivision: orNull(data.countrySubdivision),
    postalCode: orNull(data.postalCode),
    countryCode: orNull(data.countryCode),
    legalRegistrationIdentifier: orNull(data.legalRegistrationIdentifier),
    legalRegistrationType: orNull(data.legalRegistrationType),
    legalRegistrationAuthority: orNull(data.legalRegistrationAuthority),
    electronicAddress: orNull(data.electronicAddress),
    electronicAddressScheme: orNull(data.electronicAddressScheme),
  };
}
