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
