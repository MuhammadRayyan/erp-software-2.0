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

/** Marks a stored rate that came from a receipt, payment or refund: the bank's, which other documents never take. */
export const BANK_RATE_REFERENCE = "Receipt or payment";

/**
 * Where the rate of a document comes from: the Central Bank's (CBUAE), another
 * one of the rates list (Manual), or typed on the document itself (Typed). Only
 * the first is ever named as the Central Bank's.
 */
export type RateSource = "Base" | "Manual" | "CBUAE" | "Typed";

/** A rate as it is read: one worked out from two amounts has more decimals than anybody needs. */
export const rateText = (rate: string) => (hasRate(rate) ? new Decimal(rate).toDecimalPlaces(6).toString() : rate);

/** More than 2% away from the last known rate (`share`: another part of it): the form asks once whether it is meant (43.0 for 4.30). */
export function farFromLastRate(rate: string, last: string, share = "0.02") {
  if (!hasRate(rate) || !hasRate(last) || !/^\d+(\.\d+)?$/.test(rate.trim())) return false;
  return new Decimal(rate).minus(last).abs().gt(new Decimal(last).times(share));
}

/** What the log adds about a rate typed on a document; nothing for any other. */
export function typedRateNote(rate: { currencyCode: string; exchangeRateToBase: string; exchangeRateSource: RateSource; baseCurrencyCode: string }) {
  return rate.exchangeRateSource === "Typed" ? ` (rate typed: 1 ${rate.currencyCode} = ${rate.exchangeRateToBase} ${rate.baseCurrencyCode})` : "";
}

/** The currency a new document starts in: its customer's or supplier's, if that is on offer, else the business's own. */
export const startCurrency = (offered: readonly { code: string; is_active?: number }[], partyCurrency: string | null | undefined, baseCurrencyCode: string) => (
  partyCurrency && offered.some(({ code, is_active }) => code === partyCurrency && is_active !== 0) ? partyCurrency : baseCurrencyCode
);
