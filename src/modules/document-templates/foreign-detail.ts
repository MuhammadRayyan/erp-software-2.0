import { formatAmount } from "@/core/format";
import { hasRate } from "@/modules/currency/rates";
import { totalIn, vatIn } from "@/modules/documents/document-words";

/**
 * The exchange-rate line a foreign-currency document prints under its totals
 * ("Exchange rate and AED amounts", print field totals.foreign): the rate,
 * where it came from, and the totals in the base currency. A UAE tax invoice
 * in a foreign currency must show the VAT in AED and the rate (Executive
 * Regulation Art. 59(1)(k)). One sentence for every document type; each type
 * says which parts it has. A receipt or payment has the rate alone: what we
 * gained or lost on it is ours to know. Undefined for a base-currency document.
 */
export function foreignCurrencyDetail(input: {
  currency: string;
  baseCurrency: string;
  /** Base currency per unit of the document currency, as stored. */
  rate: unknown;
  /** Where the rate came from and its date (written as the document writes dates): the Central Bank's says so in brackets, no other one does. */
  rateSource?: { source: unknown; date: string };
  baseTotalMinor?: number;
  /** The VAT in the base currency (tax invoices and credit notes). */
  baseTaxMinor?: number;
  /** "Rate of the invoice" on a credit note. */
  rateLabel?: string;
}): string | undefined {
  const { currency, baseCurrency } = input;
  if (currency === baseCurrency || !hasRate(String(input.rate))) return undefined;
  const source = input.rateSource?.source === "CBUAE" ? ` (CBUAE, ${input.rateSource.date})` : "";
  return [
    `${input.rateLabel ?? "Rate"}: 1 ${currency} = ${input.rate} ${baseCurrency}${source}`,
    ...(input.baseTotalMinor !== undefined ? [`${totalIn(baseCurrency)}: ${formatAmount(input.baseTotalMinor, baseCurrency)}`] : []),
    ...(input.baseTaxMinor !== undefined ? [`${vatIn(baseCurrency)}: ${formatAmount(input.baseTaxMinor, baseCurrency)}`] : []),
  ].join(" • ");
}
