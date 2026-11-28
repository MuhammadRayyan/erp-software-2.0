import type Database from "better-sqlite3";
import type { ResolvedBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { formatPartyAddress } from "./party-identity";

export type PartySnapshot = { legalName: string; trn: string; address: string };

/**
 * Seller identity frozen on a sales document. The TRN has one owner,
 * business_tax_settings; name and address come from the business profile.
 */
export function sellerSnapshot(sqlite: Database.Database, profile: ResolvedBusinessProfile): PartySnapshot {
  const tax = sqlite.prepare(`SELECT trn FROM business_tax_settings WHERE id = 'default'`).get() as { trn: string | null } | undefined;
  return {
    legalName: profile.legalName || profile.tradingName || "",
    trn: tax?.trn ?? "",
    address: formatPartyAddress({
      addressLine1: profile.addressLine1,
      addressLine2: profile.addressLine2,
      city: profile.city,
      countrySubdivision: profile.stateOrEmirate,
      postalCode: profile.postalCode,
      countryCode: profile.countryCode,
    }),
  };
}

/** Customer identity frozen on a sales document. */
export function customerSnapshot(sqlite: Database.Database, customerId: string): PartySnapshot {
  const row = sqlite.prepare(`
    SELECT name, legal_name, trn, address_line_1, address_line_2, city, country_subdivision, postal_code, country_code
    FROM customers WHERE id = ?
  `).get(customerId) as {
    name: string; legal_name: string | null; trn: string | null; address_line_1: string | null; address_line_2: string | null;
    city: string | null; country_subdivision: string | null; postal_code: string | null; country_code: string | null;
  } | undefined;
  if (!row) return { legalName: "", trn: "", address: "" };
  return {
    legalName: row.legal_name || row.name || "",
    trn: row.trn ?? "",
    address: formatPartyAddress({
      addressLine1: row.address_line_1,
      addressLine2: row.address_line_2,
      city: row.city,
      countrySubdivision: row.country_subdivision,
      postalCode: row.postal_code,
      countryCode: row.country_code,
    }),
  };
}
