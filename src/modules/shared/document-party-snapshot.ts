import type Database from "better-sqlite3";
import type { ResolvedBusinessProfile } from "@/modules/business-profile/business-profile-service";
import { vatRegisteredOn } from "@/modules/tax/vat-registration";
import { formatPartyAddress, isAddressOf } from "./party-identity";

export type PartySnapshot = { legalName: string; trn: string; address: string };

/**
 * Seller identity frozen on a sales document. The TRN has one owner,
 * business_tax_settings, and counts only while the business is registered for
 * VAT on `date`; name and address come from the business profile.
 */
export function sellerSnapshot(sqlite: Database.Database, profile: ResolvedBusinessProfile, date: string): PartySnapshot {
  return {
    legalName: profile.legalName || profile.tradingName || "",
    trn: sellerTrnOn(sqlite, date) ?? "",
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

/** The TRN a document of `date` shows; none while the business isn't registered for VAT, so it is no "Tax invoice" either. */
export function sellerTrnOn(sqlite: Database.Database, date: string): string | null {
  const tax = sqlite.prepare(`SELECT trn, vat_registered, vat_registration_effective_date AS effective, vat_deregistration_date AS ended FROM business_tax_settings WHERE id = 'default'`)
    .get() as { trn: string | null; vat_registered: number; effective: string | null; ended: string | null } | undefined;
  return tax && vatRegisteredOn({ vatRegistered: Boolean(tax.vat_registered), effectiveDate: tax.effective, deregistrationDate: tax.ended }, date) ? tax.trn : null;
}

function customerIdentity(sqlite: Database.Database, customerId: string) {
  const row = sqlite.prepare(`
    SELECT name, trn, address_line_1, address_line_2, city, country_subdivision, postal_code, country_code
    FROM customers WHERE id = ?
  `).get(customerId) as {
    name: string; trn: string | null; address_line_1: string | null; address_line_2: string | null;
    city: string | null; country_subdivision: string | null; postal_code: string | null; country_code: string | null;
  } | undefined;
  if (!row) return null;
  return {
    legalName: row.name || "",
    trn: row.trn ?? "",
    address: {
      addressLine1: row.address_line_1,
      addressLine2: row.address_line_2,
      city: row.city,
      countrySubdivision: row.country_subdivision,
      postalCode: row.postal_code,
      countryCode: row.country_code,
    },
  };
}

/** Customer identity frozen on a sales document. */
export function customerSnapshot(sqlite: Database.Database, customerId: string): PartySnapshot {
  const customer = customerIdentity(sqlite, customerId);
  return customer ? { ...customer, address: formatPartyAddress(customer.address) } : { legalName: "", trn: "", address: "" };
}

/** Whether `address`, as a document prints it, is where the customer is now. */
export function isCustomerAddress(sqlite: Database.Database, customerId: string, address: string): boolean {
  const customer = customerIdentity(sqlite, customerId);
  return customer ? isAddressOf(customer.address, address) : !address;
}
