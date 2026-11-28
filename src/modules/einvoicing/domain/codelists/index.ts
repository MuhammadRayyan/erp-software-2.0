import { ISO_COUNTRIES } from "./generated/countries";
import { UNECE_UNITS } from "./generated/units";
import { PAYMENT_MEANS_CODES } from "./generated/payment-means";
import { CREDIT_NOTE_REASON_CODES } from "./generated/credit-note-reasons";
import { EXEMPTION_REASON_CODES } from "./generated/exemption-reasons";
import { ITEM_TYPE_CODES } from "./generated/item-types";
import { TAX_CATEGORY_CODES } from "./generated/tax-categories";
import type { VatCategory } from "@/modules/tax/uae-vat-config";

export { ISO_COUNTRIES, UNECE_UNITS, PAYMENT_MEANS_CODES, CREDIT_NOTE_REASON_CODES, EXEMPTION_REASON_CODES, ITEM_TYPE_CODES, TAX_CATEGORY_CODES };
export { CODELIST_SOURCE } from "./generated/source";
export * from "./emirates";
export * from "./registration-types";

type Coded = readonly { code: string; name: string }[];

function lookup(list: Coded) {
  const map = new Map(list.map((entry) => [entry.code, entry.name]));
  return {
    has: (code: string | null | undefined) => Boolean(code && map.has(code)),
    name: (code: string | null | undefined) => (code ? map.get(code) ?? null : null),
  };
}

export const countries = lookup(ISO_COUNTRIES);
export const unitCodes = lookup(UNECE_UNITS);
export const paymentMeans = lookup(PAYMENT_MEANS_CODES);
export const creditNoteReasons = lookup(CREDIT_NOTE_REASON_CODES);
export const exemptionReasons = lookup(EXEMPTION_REASON_CODES);
export const itemTypes = lookup(ITEM_TYPE_CODES);

export const PAYMENT_MEANS_CODE_VALUES = PAYMENT_MEANS_CODES.map((entry) => entry.code) as [string, ...string[]];
export const CREDIT_NOTE_REASON_CODE_VALUES = CREDIT_NOTE_REASON_CODES.map((entry) => entry.code) as [string, ...string[]];
export const EXEMPTION_REASON_CODE_VALUES = EXEMPTION_REASON_CODES.map((entry) => entry.code) as [string, ...string[]];
export const ITEM_TYPE_CODE_VALUES = ["G", "S", "B"] as const;
export type ItemTypeCode = (typeof ITEM_TYPE_CODE_VALUES)[number];

/** Countries sorted by name for pickers; the UAE first because most parties are local. */
export const COUNTRY_OPTIONS = [...ISO_COUNTRIES]
  .sort((a, b) => (a.code === "AE" ? -1 : b.code === "AE" ? 1 : a.name.localeCompare(b.name)))
  .map((entry) => ({ value: entry.code, label: entry.name }));

/** PINT VAT category (IBT-151/118) for the app's tax-code category. `import` is purchase-only. */
export function pintVatCategory(category: VatCategory | null | undefined): "S" | "Z" | "E" | "O" | "AE" | null {
  switch (category) {
    case "standard": return "S";
    case "zero_rated": return "Z";
    case "exempt": return "E";
    case "out_of_scope": return "O";
    case "reverse_charge": return "AE";
    default: return null;
  }
}

/** Peppol participant scheme for the UAE (TIN-based endpoint). */
export const UAE_ENDPOINT_SCHEME = "0235";

/** Predefined buyer endpoints that route the document to FTA reporting only. */
export const PREDEFINED_BUYER_ENDPOINTS = [
  { value: "9900000097", label: "Deemed supply" },
  { value: "9900000098", label: "Buyer not on UAE e-invoicing" },
  { value: "9900000099", label: "Export, buyer not on Peppol" },
] as const;

/** Endpoint (IBT-034 / IBT-049) derived from a TRN: the first 10 digits (the TIN), scheme 0235. */
export function endpointFromTrn(trn: string | null | undefined): string | null {
  const digits = (trn ?? "").replace(/\D/g, "");
  return digits.length === 15 ? digits.slice(0, 10) : null;
}
