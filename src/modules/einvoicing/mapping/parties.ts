import type Database from "better-sqlite3";
import { emiratePintCode } from "@/modules/einvoicing/domain/codelists/emirates";
import { endpointFromTrn, normalizeTinInput, offNetworkEndpoint, tinFromTrn, UAE_ENDPOINT_SCHEME } from "@/modules/einvoicing/domain/codelists";
import type { CanonicalAddress, CanonicalBuyer, CanonicalParty } from "@/modules/einvoicing/domain/canonical";
import type { EInvoiceSettings } from "@/modules/einvoicing/settings-service";
import { cleanIdentifier, cleanText } from "@/modules/einvoicing/domain/text";
import { isAddressOf } from "@/modules/shared/party-identity";
import { meetsPintAeTrnRule, normalizeTrnInput } from "@/modules/tax/trn-validation";
import { vatRegisteredOn } from "@/modules/tax/vat-registration";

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

/**
 * The address as a document prints it, where only that text is known: which
 * part of it is the city and which the emirate can't be told, and it is never
 * completed from the customer's present address. The e-invoice waits then.
 */
export const printedAddress = (text: string): CanonicalAddress => address({ line1: text, line2: null, city: null, subdivision: null, postalCode: null, countryCode: null });

/** Whether this address is the one a document prints. */
export const isPrintedAddress = (parts: CanonicalAddress, text: string) =>
  isAddressOf({ addressLine1: parts.line1, addressLine2: parts.line2, city: parts.city, countrySubdivision: parts.subdivision, postalCode: parts.postalCode, countryCode: parts.countryCode }, text);

/**
 * Seller identity from its single owners: business profile, tax settings,
 * e-invoicing settings. A business that is not VAT registered is identified by
 * the TIN typed in the e-invoicing settings (`seller_tin`: IBT-032, and its
 * electronic address); it is never derived from another number (MoF
 * Guidelines V2.1 §18.1.2: a business's tax profiles can differ), never taken
 * from the VAT group address override, and no TRN is sent for it.
 *
 * `on`: the tax date of the document. The business is VAT registered or not as
 * it was on that day (Settings → Tax: effective and deregistration dates), so
 * a document from before registration stays a commercial one and a document
 * from before deregistration stays a tax one. Without a date: as it is today.
 *
 * `businessName`: the name in the list of businesses, used while the profile
 * has none of its own, as the profile page and the papers do.
 */
export function readSellerParty(sqlite: Database.Database, settings: EInvoiceSettings, on?: string | null, businessName?: string | null): CanonicalParty & { vatRegistered: boolean } {
  const profile = sqlite.prepare(`
    SELECT legal_name, trading_name, company_registration_number, address_line_1, address_line_2, city,
      state_or_emirate, postal_code, country_code
    FROM business_profile WHERE id = 'default'
  `).get() as Record<string, string | null> | undefined;
  const tax = sqlite.prepare("SELECT trn, vat_registered, vat_registration_effective_date AS effective, vat_deregistration_date AS deregistered FROM business_tax_settings WHERE id = 'default'")
    .get() as { trn: string | null; vat_registered: number; effective: string | null; deregistered: string | null } | undefined;
  const vatRegistered = vatRegisteredOn({ vatRegistered: Boolean(tax?.vat_registered), effectiveDate: tax?.effective, deregistrationDate: tax?.deregistered }, on);
  const trn = vatRegistered ? cleanIdentifier(normalizeTrnInput(tax?.trn)) : null;
  const sellerTin = cleanIdentifier(normalizeTinInput(settings.sellerTin));
  const legalName = clean(profile?.legal_name) ?? clean(profile?.trading_name) ?? clean(businessName) ?? "";
  const tradingName = clean(profile?.trading_name);
  const endpointId = vatRegistered ? cleanIdentifier(settings.endpointIdentifier) ?? endpointFromTrn(trn) : sellerTin;
  const registrationId = cleanIdentifier(profile?.company_registration_number);
  return {
    legalName,
    tradingName: tradingName && tradingName !== legalName ? tradingName : null,
    trn,
    ...(vatRegistered ? {} : { taxRegistrationId: sellerTin }),
    endpoint: endpointId ? { scheme: UAE_ENDPOINT_SCHEME, id: endpointId } : null,
    identifier: null,
    // A business is registered by its trade licence unless it says otherwise. The number may still be missing (readiness).
    legalRegistration: { id: registrationId ?? "", type: cleanIdentifier(settings.legalRegistrationType)?.toUpperCase() ?? "TL", authority: clean(settings.legalRegistrationAuthority) },
    address: address({
      line1: profile?.address_line_1 ?? null,
      line2: profile?.address_line_2 ?? null,
      city: profile?.city ?? null,
      subdivision: profile?.state_or_emirate ?? null,
      postalCode: profile?.postal_code ?? null,
      countryCode: profile?.country_code ?? null,
    }),
    vatRegistered,
  };
}

type CustomerRow = {
  id: string; name: string; trn: string | null;
  legal_registration_identifier: string | null; legal_registration_type: string | null; legal_registration_authority: string | null;
  electronic_address: string | null; electronic_address_scheme: string | null; tin: string | null; einvoice_delivery: string | null;
  address_line_1: string | null; address_line_2: string | null; city: string | null; country_subdivision: string | null;
  postal_code: string | null; country_code: string | null; buyer_reference: string | null; einvoice_party_kind: string | null;
  einvoice_same_tax_group?: number | null;
};

type BuyerResult = CanonicalBuyer & { buyerReference: string | null; sameTaxGroup: boolean };

/** `paper`: the name and TRN the document prints, when the customer has others now. */
export function readBuyerParty(sqlite: Database.Database, customerId: string, document: { export?: boolean; paper?: { legalName: string; trn: string } | null } = {}): BuyerResult | null {
  const row = sqlite.prepare(`
    SELECT id, name, trn, legal_registration_identifier, legal_registration_type, legal_registration_authority,
      electronic_address, electronic_address_scheme, tin, einvoice_delivery, address_line_1, address_line_2, city, country_subdivision,
      postal_code, country_code, buyer_reference, einvoice_party_kind, einvoice_same_tax_group
    FROM customers WHERE id = ?
  `).get(customerId) as CustomerRow | undefined;
  if (!row) return null;
  const { paper } = document;
  return buyerFromCustomerRow(paper ? { ...row, name: paper.legalName || row.name, trn: paper.trn || null } : row, document);
}

/**
 * Buyer identity from the customer record and the document (business schema
 * v79, v88):
 * - TRN (IBT-048): a number in the UAE format is a UAE TRN whatever the
 *   country (a non-resident registrant), and its first 10 digits are the TIN;
 *   any other number of a customer abroad is its own VAT number, as typed;
 * - electronic address (IBT-049): on the UAE network, the customer's Peppol ID
 *   when one is set, else its TIN, scheme 0235; none when it has neither (a
 *   readiness issue, never a silent fallback). Not on the network: the
 *   predefined address, 9900000099 when the document is an export, else
 *   9900000098 (MoF Guidelines V2.1 §18.3.3: chosen by the transaction and the
 *   buyer together);
 * - buyer identifier (IBT-046): a UAE buyer's TIN, scheme 0235, only when it
 *   has no TRN (ibr-135-ae; §18.2.1), never the registration number (IBT-047);
 *   a buyer abroad: its own tax number without a scheme (§18.2.2).
 */
export function buyerFromCustomerRow(row: CustomerRow, document: { export?: boolean } = {}): BuyerResult {
  const countryCode = clean(row.country_code)?.toUpperCase() ?? null;
  const abroad = Boolean(countryCode && countryCode !== "AE");
  const uaeTrn = !abroad || meetsPintAeTrnRule(row.trn);
  const trn = uaeTrn ? cleanIdentifier(normalizeTrnInput(row.trn)) : cleanIdentifier(row.trn?.trim());
  const legalName = clean(row.name) ?? "";
  const ownTin = abroad ? cleanIdentifier(row.tin?.trim()) : cleanIdentifier(normalizeTinInput(row.tin));
  const tin = abroad ? (uaeTrn ? tinFromTrn(trn) : null) : ownTin ?? tinFromTrn(trn);
  const onNetwork = (row.einvoice_delivery ?? "network") === "network";
  const override = onNetwork ? cleanIdentifier(row.electronic_address) : null;
  const endpointId = onNetwork ? override ?? tin : offNetworkEndpoint(Boolean(document.export));
  const scheme = override ? cleanIdentifier(row.electronic_address_scheme) ?? UAE_ENDPOINT_SCHEME : UAE_ENDPOINT_SCHEME;
  const registrationId = cleanIdentifier(row.legal_registration_identifier);
  const tradingName = clean(row.name);
  const identifier = abroad ? ownTin : trn ? null : ownTin;
  return {
    customerId: row.id,
    legalName,
    tradingName: tradingName && tradingName !== legalName ? tradingName : null,
    trn,
    endpoint: endpointId ? { scheme, id: endpointId } : null,
    identifier,
    identifierScheme: identifier && !abroad ? UAE_ENDPOINT_SCHEME : null,
    legalRegistration: registrationId
      ? { id: registrationId, type: cleanIdentifier(row.legal_registration_type)?.toUpperCase() ?? null, authority: clean(row.legal_registration_authority) }
      : null,
    address: address({
      line1: row.address_line_1, line2: row.address_line_2, city: row.city,
      subdivision: row.country_subdivision, postalCode: row.postal_code, countryCode: row.country_code,
    }),
    partyKind: (row.einvoice_party_kind as CanonicalBuyer["partyKind"]) ?? "business",
    buyerReference: clean(row.buyer_reference),
    sameTaxGroup: Boolean(row.einvoice_same_tax_group),
  };
}
