/**
 * How a customer's e-invoices reach them (customers.einvoice_delivery, business
 * schema v79). The buyer electronic address (IBT-049) is derived from it:
 *
 * - `network`: the buyer is on the UAE e-invoicing network; the address is
 *   0235 + the buyer's TIN (or an explicit Peppol ID kept as an override).
 * - the other choices are the predefined endpoints of PINT AE that route the
 *   document to FTA reporting only (MoF E-Invoicing Guidelines V2.1, 25 Nov
 *   2026, §10.2.2, §10.4 scenario 2 and §18.3.3).
 */
export const BUYER_DELIVERY_OPTIONS = [
  { value: "network", label: "UAE e-invoicing network", endpoint: null },
  { value: "not_on_einvoicing", label: "Buyer not on UAE e-invoicing", endpoint: "9900000098" },
  { value: "deemed_supply", label: "Deemed supply", endpoint: "9900000097" },
  { value: "export_not_on_peppol", label: "Export, buyer not on Peppol", endpoint: "9900000099" },
] as const;

export type BuyerDelivery = (typeof BUYER_DELIVERY_OPTIONS)[number]["value"];

export const BUYER_DELIVERY_VALUES = BUYER_DELIVERY_OPTIONS.map((option) => option.value) as [BuyerDelivery, ...BuyerDelivery[]];

/** The predefined endpoint (IBT-049) of a delivery choice; null for `network`. */
export function predefinedBuyerEndpoint(delivery: string | null | undefined): string | null {
  return BUYER_DELIVERY_OPTIONS.find((option) => option.value === delivery)?.endpoint ?? null;
}

/** The delivery choice a stored predefined endpoint stands for (9900000097/98/99), else null. */
export function deliveryForPredefinedEndpoint(endpoint: string | null | undefined): BuyerDelivery | null {
  const id = (endpoint ?? "").trim();
  return id ? BUYER_DELIVERY_OPTIONS.find((option) => option.endpoint === id)?.value ?? null : null;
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
