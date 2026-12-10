/**
 * Legal registration identifier types (BTAE-15 seller, BTAE-16 buyer), sent
 * as `schemeAgencyID` on PartyLegalEntity/CompanyID. Listed in rules
 * ibr-173-ae (seller) and ibr-183-ae (buyer): TL, EID, PAS, CD. PINT AE 1.0.5
 * dropped the undocumented buyer-only `CL` (Change 18); business schema v70
 * moved stored CL values to TL. PAS additionally needs the issuing country as
 * `schemeAgencyName`.
 */
export const LEGAL_REGISTRATION_TYPES = [
  { code: "TL", name: "Commercial / trade licence", parties: ["seller", "buyer"] },
  { code: "EID", name: "Emirates ID", parties: ["seller", "buyer"] },
  { code: "PAS", name: "Passport", parties: ["seller", "buyer"] },
  { code: "CD", name: "Cabinet decision", parties: ["seller", "buyer"] },
] as const;

export type LegalRegistrationType = (typeof LEGAL_REGISTRATION_TYPES)[number]["code"];

export const LEGAL_REGISTRATION_TYPE_CODES = LEGAL_REGISTRATION_TYPES.map((type) => type.code) as [LegalRegistrationType, ...LegalRegistrationType[]];

export const SELLER_REGISTRATION_TYPE_CODES = LEGAL_REGISTRATION_TYPES
  .filter((type) => (type.parties as readonly string[]).includes("seller"))
  .map((type) => type.code) as [LegalRegistrationType, ...LegalRegistrationType[]];
