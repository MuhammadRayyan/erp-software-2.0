import type Database from "better-sqlite3";
import { emiratePintCode } from "@/modules/einvoicing/domain/codelists/emirates";
import { endpointFromTrn, normalizeTinInput, predefinedBuyerEndpoint, tinFromTrn, UAE_ENDPOINT_SCHEME } from "@/modules/einvoicing/domain/codelists";
import type { CanonicalAddress, CanonicalBuyer, CanonicalParty } from "@/modules/einvoicing/domain/canonical";
import type { EInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { cleanIdentifier, cleanText } from "@/modules/einvoicing/domain/text";
import { normalizeTrnInput } from "@/modules/tax/trn-validation";

/** Single-line text as the e-invoice carries it: XML-illegal characters removed, whitespace collapsed, invisible-only values blank. */
const clean = (value: string | null | undefined) => cleanText(value);

function address(input: {
  line1: string | null; line2: string | null; city: string | null; subdivision: string | null; postalCode: string | null; countryCode: string | null;
}): CanonicalAddress {
  const countryCode = clean(input.countryCode)?.toUpperCase() ?? null;
  return {
    line1: clean(input.line1),
    line2: clean(input.line2),
    city: clean(input.city),
    // UAE addresses store the emirate slug; PINT wants the code (ibr-128-ae).
    subdivision: countryCode === "AE" ? emiratePintCode(input.subdivision) : clean(input.subdivision),
    postalCode: clean(input.postalCode),
    countryCode,
  };
}

/** Seller identity from its single owners: business profile, tax settings, e-invoicing settings. */
export function readSellerParty(sqlite: Database.Database, settings: EInvoiceSettings): CanonicalParty & { vatRegistered: boolean } {
  const profile = sqlite.prepare(`
    SELECT legal_name, trading_name, company_registration_number, address_line_1, address_line_2, city,
      state_or_emirate, postal_code, country_code
    FROM business_profile WHERE id = 'default'
  `).get() as Record<string, string | null> | undefined;
  const tax = sqlite.prepare("SELECT trn, vat_registered FROM business_tax_settings WHERE id = 'default'").get() as { trn: string | null; vat_registered: number } | undefined;
  const trn = cleanIdentifier(normalizeTrnInput(tax?.trn));
  const legalName = clean(profile?.legal_name) ?? clean(profile?.trading_name) ?? "";
  const tradingName = clean(profile?.trading_name);
  const endpointId = cleanIdentifier(settings.endpointIdentifier) ?? endpointFromTrn(trn);
  const registrationId = cleanIdentifier(profile?.company_registration_number);
  return {
    legalName,
    tradingName: tradingName && tradingName !== legalName ? tradingName : null,
    trn,
    endpoint: endpointId ? { scheme: UAE_ENDPOINT_SCHEME, id: endpointId } : null,
    identifier: null,
    legalRegistration: registrationId
      ? { id: registrationId, type: cleanIdentifier(settings.legalRegistrationType)?.toUpperCase() ?? null, authority: clean(settings.legalRegistrationAuthority) }
      : null,
    address: address({
      line1: profile?.address_line_1 ?? null,
      line2: profile?.address_line_2 ?? null,
      city: profile?.city ?? null,
      subdivision: profile?.state_or_emirate ?? null,
      postalCode: profile?.postal_code ?? null,
      countryCode: profile?.country_code ?? null,
    }),
    vatRegistered: Boolean(tax?.vat_registered),
  };
}

type CustomerRow = {
  id: string; name: string; trn: string | null;
  legal_registration_identifier: string | null; legal_registration_type: string | null; legal_registration_authority: string | null;
  electronic_address: string | null; electronic_address_scheme: string | null; tin: string | null; einvoice_delivery: string | null;
  address_line_1: string | null; address_line_2: string | null; city: string | null; country_subdivision: string | null;
  postal_code: string | null; country_code: string | null; buyer_reference: string | null; einvoice_party_kind: string | null;
};

export function readBuyerParty(sqlite: Database.Database, customerId: string): (CanonicalBuyer & { buyerReference: string | null }) | null {
  const row = sqlite.prepare(`
    SELECT id, name, trn, legal_registration_identifier, legal_registration_type, legal_registration_authority,
      electronic_address, electronic_address_scheme, tin, einvoice_delivery, address_line_1, address_line_2, city, country_subdivision,
      postal_code, country_code, buyer_reference, einvoice_party_kind
    FROM customers WHERE id = ?
  `).get(customerId) as CustomerRow | undefined;
  if (!row) return null;
  return buyerFromCustomerRow(row);
}

/**
 * Buyer identity from the customer record (business schema v79):
 * - electronic address (IBT-049): the predefined endpoint of the delivery
 *   choice; on the UAE network the explicit electronic address when one is
 *   set (a foreign or other Peppol ID), else the buyer's TIN, scheme 0235;
 * - TIN: the customer's own TIN, else the first 10 digits of the TRN (a
 *   tax-group member's TIN differs from the group TRN's);
 * - buyer identifier (IBT-046): the TIN, scheme 0235, only when the buyer has
 *   no TRN (ibr-135-ae; MoF Guidelines V2.1 §18.2.1). Never the registration
 *   number, which is IBT-047 and "shall not be used interchangeably".
 */
export function buyerFromCustomerRow(row: CustomerRow): CanonicalBuyer & { buyerReference: string | null } {
  const trn = cleanIdentifier(normalizeTrnInput(row.trn));
  const legalName = clean(row.name) ?? "";
  const ownTin = cleanIdentifier(normalizeTinInput(row.tin));
  const tin = ownTin ?? tinFromTrn(trn);
  const predefined = predefinedBuyerEndpoint(row.einvoice_delivery);
  const override = predefined ? null : cleanIdentifier(row.electronic_address);
  const endpointId = predefined ?? override ?? tin;
  const scheme = override ? cleanIdentifier(row.electronic_address_scheme) ?? UAE_ENDPOINT_SCHEME : UAE_ENDPOINT_SCHEME;
  const registrationId = cleanIdentifier(row.legal_registration_identifier);
  const tradingName = clean(row.name);
  const identifier = trn ? null : ownTin;
  return {
    customerId: row.id,
    legalName,
    tradingName: tradingName && tradingName !== legalName ? tradingName : null,
    trn,
    endpoint: endpointId ? { scheme, id: endpointId } : null,
    identifier,
    identifierScheme: identifier ? UAE_ENDPOINT_SCHEME : null,
    legalRegistration: registrationId
      ? { id: registrationId, type: cleanIdentifier(row.legal_registration_type)?.toUpperCase() ?? null, authority: clean(row.legal_registration_authority) }
      : null,
    address: address({
      line1: row.address_line_1, line2: row.address_line_2, city: row.city,
      subdivision: row.country_subdivision, postalCode: row.postal_code, countryCode: row.country_code,
    }),
    partyKind: (row.einvoice_party_kind as CanonicalBuyer["partyKind"]) ?? "business",
    buyerReference: clean(row.buyer_reference),
  };
}
