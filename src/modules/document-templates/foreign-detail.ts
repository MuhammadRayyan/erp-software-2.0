import { formatMoney } from "@/core/format";
import { hasRate } from "@/modules/currency/rates";

/**
 * The exchange-rate line a foreign-currency document prints under its totals
 * ("Exchange rate and AED amounts", print field totals.foreign): the rate,
 * where it came from, and the totals in the base currency. A UAE tax invoice
 * in a foreign currency must show the VAT in AED and the rate (Executive
 * Regulation Art. 59(1)(k)). One sentence for every document type; each type
 * says which parts it has. Undefined for a base-currency document.
 */
export function foreignCurrencyDetail(input: {
  currency: string;
  baseCurrency: string;
  /** Base currency per unit of the document currency, as stored. */
  rate: unknown;
  /** Where the rate came from and its date: the Central Bank's says so in brackets, no other one does. */
  rateSource?: { source: unknown; date: unknown };
  baseTotalMinor: number;
  /** The VAT in the base currency (tax invoices and credit notes). */
  baseTaxMinor?: number;
  /** A receipt or payment's realised exchange difference (left out when zero). */
  realizedFxMinor?: number;
  /** "Original Rate" on a credit note (the invoice's rate). */
  rateLabel?: string;
  /** "Base Carrying Reduction" on a credit note. */
  totalLabel?: string;
}): string | undefined {
  const { currency, baseCurrency } = input;
  if (currency === baseCurrency || !hasRate(String(input.rate))) return undefined;
  const source = input.rateSource?.source === "CBUAE" ? ` (CBUAE, ${input.rateSource.date})` : "";
  const parts = [
    `${input.rateLabel ?? "Rate"}: 1 ${currency} = ${input.rate} ${baseCurrency}${source}`,
    `${input.totalLabel ?? "Base Total"}: ${formatMoney(input.baseTotalMinor, baseCurrency)}`,
    ...(input.baseTaxMinor !== undefined ? [`Base VAT: ${formatMoney(input.baseTaxMinor, baseCurrency)}`] : []),
    ...(input.realizedFxMinor !== undefined && Number(input.realizedFxMinor) !== 0 ? [`Realized FX: ${formatMoney(input.realizedFxMinor, baseCurrency)}`] : []),
  ];
  return parts.join(" • ");
}
