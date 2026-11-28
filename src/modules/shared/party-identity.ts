import { countries, emirateLabel } from "@/modules/einvoicing/domain/codelists";

type PartyIdentityRecord = {
  legalName?: string | null;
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
    legalName: record.legalName ?? "",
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

/** Postal address as display lines: street lines, "City, Emirate Postcode", country. */
export function partyAddressLines(record: PartyIdentityRecord): string[] {
  const region = record.countryCode === "AE" || !record.countryCode
    ? emirateLabel(record.countrySubdivision)
    : (record.countrySubdivision ?? "").trim();
  const locality = [record.city?.trim(), [region, record.postalCode?.trim()].filter(Boolean).join(" ")].filter(Boolean);
  const country = record.countryCode ? (countries.name(record.countryCode) ?? record.countryCode) : "";
  return [
    record.addressLine1?.trim(),
    record.addressLine2?.trim(),
    // Avoid "Dubai, Dubai" when the city and the emirate are the same.
    [...new Set(locality)].join(", "),
    country,
  ].filter((line): line is string => Boolean(line));
}

/** Single-line postal address, as frozen on posted documents. */
export function formatPartyAddress(record: PartyIdentityRecord): string {
  return partyAddressLines(record).join(", ");
}
