import Decimal from "decimal.js";

/** The dirham is tied to the dollar at this rate, so USD never has to be typed. */
export const USD_RATE_TO_AED = "3.6725";

/**
 * A draft in a currency nobody gave a rate for yet is saved with this one: its
 * amounts in the base currency are 0 until the rate is known. Nothing is posted
 * with it.
 */
export const NO_RATE = "0";

export const hasRate = (rate: string | null | undefined): rate is string => Boolean(rate?.trim() && !/^0*\.?0*$/.test(rate.trim()));

/** The rate a currency has without anybody typing one, or null. */
export const fixedRateOf = (currencyCode: string, baseCurrencyCode: string) => (currencyCode === "USD" && baseCurrencyCode === "AED" ? USD_RATE_TO_AED : null);

/** Marks a stored rate typed on a receipt, payment or refund: the bank's, which other documents never take. */
export const BANK_RATE_REFERENCE = "Receipt or payment";

/** More than a fifth away from the last known rate: more likely a slip (42.0 for 4.20) than a real change. */
export function farFromLastRate(rate: string, last: string) {
  if (!hasRate(rate) || !hasRate(last) || !/^\d+(\.\d+)?$/.test(rate.trim())) return false;
  const ratio = new Decimal(rate).div(last);
  return ratio.gt("1.25") || ratio.lt("0.8");
}
