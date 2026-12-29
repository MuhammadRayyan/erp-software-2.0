import { countries, emirateLabel } from "@/modules/einvoicing/domain/codelists";

type PartyIdentityRecord = {
  trn?: string | null;
  addressLine1?: string | null;
  addressLine2?: string | null;
  city?: string | null;
  countrySubdivision?: string | null;
  postalCode?: string | null;
  countryCode?: string | null;
  legalRegistrationIdentifier?: string | null;
  legalRegistrationType?: string | null;
  legalRegistrationAuthority?: string | null;
  electronicAddress?: string | null;
  electronicAddressScheme?: string | null;
};

/** Form initial values for the shared party identity fields. */
export function partyIdentityFormValues(record: PartyIdentityRecord) {
  return {
    trn: record.trn ?? "",
    addressLine1: record.addressLine1 ?? "",
    addressLine2: record.addressLine2 ?? "",
    city: record.city ?? "",
    countrySubdivision: record.countrySubdivision ?? "",
    postalCode: record.postalCode ?? "",
    countryCode: record.countryCode ?? "",
    legalRegistrationIdentifier: record.legalRegistrationIdentifier ?? "",
    legalRegistrationType: (record.legalRegistrationType ?? "") as "",
    legalRegistrationAuthority: record.legalRegistrationAuthority ?? "",
    electronicAddress: record.electronicAddress ?? "",
    electronicAddressScheme: record.electronicAddressScheme ?? "",
  };
}

const PO_BOX = /\bp\.?\s*o\.?\s*box\b/i;

/**
 * Postal address as display lines: street lines, "City, Emirate Postcode",
 * country. The UAE has no postcodes: there the number is a P.O. Box, on a line
 * of its own before the city (once, when a street line names it already).
 */
export function partyAddressLines(record: PartyIdentityRecord): string[] {
  return addressLines(record, record.countryCode === "AE" || !record.countryCode);
}

/** `poBoxLine`: the number stands before the city as a P.O. Box, not after the region as a postcode. */
function addressLines(record: PartyIdentityRecord, poBoxLine: boolean): string[] {
  const uae = record.countryCode === "AE" || !record.countryCode;
  const region = uae ? emirateLabel(record.countrySubdivision) : (record.countrySubdivision ?? "").trim();
  const postalCode = record.postalCode?.trim() ?? "";
  const named = PO_BOX.test(`${record.addressLine1 ?? ""} ${record.addressLine2 ?? ""}`);
  const poBox = !poBoxLine || !postalCode || named ? "" : PO_BOX.test(postalCode) ? postalCode : `P.O. Box ${postalCode}`;
  const locality = [record.city?.trim(), [region, poBoxLine ? "" : postalCode].filter(Boolean).join(" ")].filter(Boolean);
  const country = record.countryCode ? (countries.name(record.countryCode) ?? record.countryCode) : "";
  return [
    record.addressLine1?.trim(),
    record.addressLine2?.trim(),
    poBox,
    // Avoid "Dubai, Dubai" when the city and the emirate are the same.
    [...new Set(locality)].join(", "),
    country,
  ].filter((line): line is string => Boolean(line));
}

/** Single-line postal address, as frozen on posted documents. */
export function formatPartyAddress(record: PartyIdentityRecord): string {
  return partyAddressLines(record).join(", ");
}

/**
 * Whether `text`, as a document prints it, is this address. Papers posted before
 * the P.O. Box had its own place say the number after the emirate; that is the
 * one difference which isn't a move. Any other (also the order of the words: "Office
 * 12, Floor 5" is not "Office 5, Floor 12") is another address.
 */
export function isAddressOf(record: PartyIdentityRecord, text: string): boolean {
  return text === formatPartyAddress(record) || text === addressLines(record, false).join(", ");
}
