import { vatRegisteredOn } from "./vat-registration";

/**
 * The tax code a new document starts with. One rule for every form: a business
 * that isn't registered for VAT on the document's date starts with No VAT; a
 * supplier outside the UAE without a TRN with reverse charge; else the code set
 * in Settings → Document defaults, or the built-in 5% code. The three codes are
 * worked out once on the server (`getTaxDefaults`); the form picks again when
 * its date or party changes (`useDefaultTaxCode`).
 */
export type TaxDefaults = {
  vat: { vatRegistered: boolean; effectiveDate: string | null; deregistrationDate: string | null };
  /** For a business registered for VAT. */
  standard: string;
  /** For one that isn't. */
  noVat: string;
  /** For a supplier abroad; empty on sales. */
  reverseCharge: string;
};

type Code = { id: string; rateBasisPoints: number; vatCategory?: string | null; isRecoverable?: boolean };
export type TaxParty = { countryCode?: string | null; trn?: string | null } | null | undefined;

/** The codes of one side (sales or purchases, active only) → what a new document can start with. */
export function taxDefaultsFrom(codes: readonly Code[], side: "sales" | "purchases", vat: TaxDefaults["vat"], formDefaultId?: string): TaxDefaults {
  const chosen = codes.find((code) => code.id === formDefaultId);
  const fivePercent = codes.filter((code) => code.vatCategory === "standard" && code.rateBasisPoints === 500);
  // Never simply the first by name: a code added later ("Blocked VAT 5%") would become the default.
  const standard = chosen ?? fivePercent.find((code) => code.id === "tax-uae-vat-5") ?? fivePercent.find((code) => code.id === `tax-uae-vat-5-${side}`)
    ?? fivePercent.find((code) => side === "sales" || code.isRecoverable !== false) ?? fivePercent[0] ?? codes[0];
  const outOfScope = codes.filter((code) => code.vatCategory === "out_of_scope");
  const noVat = (chosen?.rateBasisPoints === 0 ? chosen : undefined) ?? outOfScope.find((code) => code.id === "tax-no-vat") ?? outOfScope[0] ?? codes.find((code) => code.rateBasisPoints === 0) ?? standard;
  const reverseCharge = side === "purchases" ? codes.filter((code) => code.vatCategory === "reverse_charge") : [];
  return {
    vat,
    standard: standard?.id ?? "",
    noVat: noVat?.id ?? "",
    reverseCharge: (reverseCharge.find((code) => code.id === "tax-reverse-charge-purchases") ?? reverseCharge[0])?.id ?? "",
  };
}

/** A party in another country without a UAE TRN: it charges no UAE VAT. */
export const isAbroad = (party: TaxParty) => Boolean(party?.countryCode && party.countryCode.toUpperCase() !== "AE" && !party.trn?.trim());

export function defaultTaxCodeId(defaults: TaxDefaults, date: string | null | undefined, party?: TaxParty): string {
  if (!vatRegisteredOn(defaults.vat, date)) return defaults.noVat;
  return (isAbroad(party) && defaults.reverseCharge) || defaults.standard;
}

/** The codes the rules of this app name themselves: they are deactivated, never deleted. */
export const OWN_TAX_CODE_IDS: readonly string[] = ["tax-uae-vat-5", "tax-no-vat", "tax-reverse-charge-purchases"];
