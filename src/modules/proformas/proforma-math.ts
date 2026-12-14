/**
 * What a pro forma invoice asks for (pure; used by the form and the server).
 *
 * A pro forma carries its full value (its lines) and asks for all of it, a
 * percentage of it, or an amount. A percentage or an amount without VAT is a
 * share of the value before VAT, with VAT added in proportion; an amount with
 * VAT is the total asked for, split back into its value and VAT. Example: a
 * 40% advance on 61,840 + VAT 3,092 asks for 24,736 + VAT 1,236.80 = 25,972.80;
 * 25% with VAT on 63,840 asks for 15,960.
 */

export type ProformaRequestMode = "full" | "percentage" | "amount";

export type ProformaRequest = { mode: ProformaRequestMode; value: string; includesVat: boolean };

export type ProformaRequestAmounts = { subtotalMinor: number; taxMinor: number; totalMinor: number };

export class ProformaRequestError extends Error {}

/** A plain positive number as typed: "40", "12.5", "5,000.00" (not "1e3", "40%" or text). */
export function parseRequestNumber(value: string): number | null {
  const text = value.trim().replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number > 0 ? number : null;
}

/** The amounts asked for, in minor units; throws a {@link ProformaRequestError} the person can act on. */
export function proformaRequestAmounts(
  document: { subtotalMinor: number; taxMinor: number; totalMinor: number },
  request: ProformaRequest,
  minorUnit: number,
): ProformaRequestAmounts {
  const { subtotalMinor, taxMinor, totalMinor } = document;
  if (request.mode === "full") return { subtotalMinor, taxMinor, totalMinor };
  const number = parseRequestNumber(request.value);
  // VAT on a share of the value before VAT, in proportion.
  const share = (netMinor: number) => {
    const tax = subtotalMinor > 0 ? Math.round((taxMinor * netMinor) / subtotalMinor) : 0;
    return { subtotalMinor: netMinor, taxMinor: tax, totalMinor: netMinor + tax };
  };
  if (request.mode === "percentage") {
    if (number === null || number > 100) throw new ProformaRequestError("Enter a percentage between 0 and 100.");
    return share(Math.round((subtotalMinor * number) / 100));
  }
  if (number === null) throw new ProformaRequestError("Enter an amount above zero.");
  const amountMinor = Math.round(number * 10 ** minorUnit);
  if (request.includesVat) {
    if (amountMinor > totalMinor) throw new ProformaRequestError("The amount asked for is more than the total.");
    const netMinor = totalMinor > 0 ? Math.round((amountMinor * subtotalMinor) / totalMinor) : amountMinor;
    return { subtotalMinor: netMinor, taxMinor: amountMinor - netMinor, totalMinor: amountMinor };
  }
  if (amountMinor > subtotalMinor) throw new ProformaRequestError("The amount asked for is more than the value before VAT.");
  return share(amountMinor);
}

/** "40% advance", "Advance" (an amount) or "" (the full value), for labels and the PDF. */
export function proformaRequestLabel(request: { mode: ProformaRequestMode; value: string }) {
  if (request.mode === "percentage") return `${request.value.trim().replace(/\.0+$/, "")}% advance`;
  if (request.mode === "amount") return "Advance";
  return "";
}
