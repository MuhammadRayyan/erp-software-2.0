import type { ReadinessFixTarget, ReadinessIssue } from "@/modules/einvoicing/readiness/rules";
import { ASKED_FIELD } from "@/lib/way-back";

/** The button that opens the record that has to change. */
export const FIX_ACTION: Record<ReadinessFixTarget, string> = {
  customer: "Edit customer",
  item: "Edit item",
  "tax-code": "Edit tax code",
  unit: "Open units",
  "business-profile": "Open business profile",
  "tax-settings": "Open VAT settings",
  "einvoice-settings": "Open e-invoicing settings",
  "bank-account": "Open bank accounts",
  document: "Edit",
};

/** The field of its form that a rule is about (the ids of the inputs). */
export const FIELD_OF_RULE: Record<string, string> = {
  BUYER_NAME: "name",
  BUYER_TRN: "trn",
  BUYER_ENDPOINT: "trn",
  BUYER_IDENTIFIER: "trn",
  BUYER_ENDPOINT_FORMAT: "electronicAddress",
  BUYER_TIN: "tin",
  BUYER_REGISTRATION: "legalRegistrationIdentifier",
  BUYER_REGISTRATION_TYPE: "legalRegistrationType",
  BUYER_REGISTRATION_AUTHORITY: "legalRegistrationAuthority",
  BUYER_PASSPORT_COUNTRY: "legalRegistrationAuthority",
  BUYER_ADDRESS_LINE: "addressLine1",
  BUYER_ADDRESS_CITY: "city",
  BUYER_ADDRESS_COUNTRY: "countryCode",
  BUYER_EMIRATE: "countrySubdivision",
  BUYER_SUBDIVISION: "countrySubdivision",
  SELLER_NAME: "legalName",
  SELLER_REGISTRATION: "companyRegistrationNumber",
  SELLER_ADDRESS_LINE: "addressLine1",
  SELLER_ADDRESS_CITY: "city",
  SELLER_ADDRESS_COUNTRY: "country",
  SELLER_EMIRATE: "stateOrEmirate",
  SELLER_SUBDIVISION: "stateOrEmirate",
  SELLER_TRN: "trn",
  SELLER_TIN: "einv-tin",
  SELLER_ENDPOINT: "einv-endpoint",
  SELLER_REGISTRATION_TYPE: "einv-reg-type",
  SELLER_REGISTRATION_AUTHORITY: "einv-reg-authority",
  SELLER_PASSPORT_COUNTRY: "einv-reg-authority",
  PAYMENT_MEANS: "paymentMeansCode",
  CREDIT_REASON: "einvoiceReasonCode",
  LINE_EXEMPTION_REASON: "exemption-reason",
};

/** The page where a missing detail is filled in, at the field of `ruleId` (`editHref`: the document itself). */
export function fixHref(businessId: string, fix: ReadinessIssue["fix"], editHref: string, ruleId?: string) {
  const base = `/b/${businessId}`;
  const at = (path: string, params: Record<string, string | null | undefined> = {}) => {
    const search = new URLSearchParams(Object.entries({ ...params, [ASKED_FIELD]: ruleId && FIELD_OF_RULE[ruleId] }).filter((entry): entry is [string, string] => Boolean(entry[1])));
    return search.size ? `${path}?${search}` : path;
  };
  switch (fix.target) {
    case "customer": return fix.id ? at(`${base}/customers/${fix.id}/edit`, { section: "einvoicing" }) : `${base}/customers`;
    case "item": return fix.id ? at(`${base}/inventory/items/${fix.id}/edit`) : `${base}/inventory/items`;
    case "tax-code": return at(`${base}/settings/tax`, { tab: "codes", code: fix.id });
    case "unit": return `${base}/settings/form-defaults?tab=units`;
    case "business-profile": return at(`${base}/settings/business-profile`, { tab: fix.tab });
    case "tax-settings": return at(`${base}/settings/tax`);
    case "einvoice-settings": return at(`${base}/settings/einvoicing`);
    case "bank-account": return `${base}/banking/accounts`;
    default: return editHref && at(editHref);
  }
}
