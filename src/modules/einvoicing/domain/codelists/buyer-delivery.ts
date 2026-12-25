/**
 * Whether a customer receives e-invoices on the UAE network
 * (customers.einvoice_delivery, business schema v79; two choices since v88).
 * The buyer electronic address (IBT-049) follows from it and from the document:
 *
 * - `network`: the address is 0235 + the buyer's TIN, or the Peppol ID kept on
 *   the customer (a foreign buyer, or another scheme).
 * - `not_on_einvoicing`: a predefined address that routes the document to FTA
 *   reporting only: 9900000099 on an export, else 9900000098 (MoF E-Invoicing
 *   Guidelines V2.1, 25 Nov 2026, §10.2.2 and §18.3.3). Export and deemed
 *   supply are facts of a sale, not of a customer, so they are no longer
 *   choices here; v88 moved those customers to `not_on_einvoicing`.
 */
export const BUYER_DELIVERY_OPTIONS = [
  { value: "network", label: "On the UAE network" },
  { value: "not_on_einvoicing", label: "Not on the network" },
] as const;

export type BuyerDelivery = (typeof BUYER_DELIVERY_OPTIONS)[number]["value"];

export const BUYER_DELIVERY_VALUES = BUYER_DELIVERY_OPTIONS.map((option) => option.value) as [BuyerDelivery, ...BuyerDelivery[]];

/** Buyer not on UAE e-invoicing. */
export const NOT_ON_NETWORK_ENDPOINT = "9900000098";
/** Export, buyer not on Peppol. */
export const EXPORT_ENDPOINT = "9900000099";
/** Predefined addresses of PINT AE (9900000097 is the deemed supply one, which this app never issues). */
const PREDEFINED_ENDPOINT = /^99000000\d\d$/;

/** The predefined address (IBT-049) of a buyer that is not on the network. */
export function offNetworkEndpoint(isExport: boolean): string {
  return isExport ? EXPORT_ENDPOINT : NOT_ON_NETWORK_ENDPOINT;
}

/** True for a predefined address: such a buyer is not on the network. */
export function isPredefinedEndpoint(endpoint: string | null | undefined): boolean {
  return PREDEFINED_ENDPOINT.test((endpoint ?? "").trim());
}

/** The 10-digit TIN: digits only, spaces and dashes removed. Not validated here. */
export function normalizeTinInput(value: string | null | undefined): string {
  return (value ?? "").replace(/[\s-]/g, "");
}

/** The UAE TIN carried in the first 10 digits of a 15-digit TRN. */
export function tinFromTrn(trn: string | null | undefined): string | null {
  const digits = (trn ?? "").replace(/\D/g, "");
  return digits.length === 15 ? digits.slice(0, 10) : null;
}
