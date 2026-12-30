import Decimal from "decimal.js";
import { minorToDecimalString } from "@/core/format";
import { ungroupNumber } from "@/lib/number-text";
import type { RateSnapshot } from "./validation";
import { hasRate, NO_RATE } from "./rates";
import { addMinor } from "@/modules/accounting/calculations/money";

Decimal.set({ precision: 40, rounding: Decimal.ROUND_HALF_UP });

const powersOfTen = new Map<number, Decimal>();
function powerOfTen(exponent: number) {
  let power = powersOfTen.get(exponent);
  if (!power) powersOfTen.set(exponent, power = new Decimal(10).pow(exponent));
  return power;
}

function safeMinor(value: Decimal, label: string) {
  const rounded = value.toDecimalPlaces(0, Decimal.ROUND_HALF_UP);
  const number = rounded.toNumber();
  if (!Number.isSafeInteger(number)) throw new Error(`${label} is too large.`);
  return number;
}

export function validateMinorUnit(minorUnit: number) {
  if (!Number.isInteger(minorUnit) || minorUnit < 0 || minorUnit > 6) {
    throw new Error("Currency minor unit must be between 0 and 6.");
  }
  return minorUnit;
}

export function validateExchangeRate(rateToBase: string) {
  const value = rateToBase.trim();
  if (!/^\d{1,12}(?:\.\d{1,12})?$/.test(value)) {
    throw new Error("Exchange rate must be a positive decimal with up to 12 decimal places.");
  }
  const rate = new Decimal(value);
  if (!rate.isFinite() || rate.lte(0)) throw new Error("Exchange rate must be greater than zero.");
  return value;
}

export function parseCurrencyAmountToMinor(value: string, minorUnit: number, label = "Amount") {
  validateMinorUnit(minorUnit);
  const normalized = ungroupNumber(value);
  const pattern = new RegExp(`^\\d{1,12}${minorUnit > 0 ? `(?:\\.\\d{1,${minorUnit}})?` : ""}$`);
  if (!pattern.test(normalized)) {
    if (!/^\d{1,12}(?:\.\d+)?$/.test(normalized)) throw new Error(`${label} must be a positive number.`);
    throw new Error(minorUnit === 0
      ? `${label} must be a whole number in this currency.`
      : `${label} must have no more than ${minorUnit} decimal place${minorUnit === 1 ? "" : "s"}.`);
  }
  return safeMinor(new Decimal(normalized).mul(powerOfTen(minorUnit)), label);
}

/**
 * Form hint for an amount typed with more decimals than its currency has
 * (e.g. "1.255" in AED, "10.5" in JPY); null when it fits or is not a number.
 */
export function currencyDecimalsError(value: unknown, minorUnit: number, currencyCode: string) {
  const match = /^\s*\d+\.(\d+)\s*$/.exec(String(value ?? ""));
  if (!match || match[1].length <= minorUnit) return null;
  return minorUnit === 0
    ? `${currencyCode} amounts have no decimals`
    : `${currencyCode} amounts have up to ${minorUnit} decimals`;
}

/** Inventory item prices are stored with 2 decimals (`parseMoneyToMinor`). */
const ITEM_PRICE_MINOR_UNIT = 2;

/**
 * An item's price as a line's unit price in a document with `minorUnit`
 * decimals. Item prices are in the base currency, so a document in another
 * one converts them at its rate (`rateToBase`; "1" in the base currency): AED
 * 2,750 is USD 748.81 at 3.6725. Without a rate the price is left empty.
 */
export function itemPriceInput(priceMinor: number, minorUnit: number, rateToBase: string) {
  validateMinorUnit(minorUnit);
  if (!hasRate(rateToBase) || !/^\d{1,12}(?:\.\d{1,12})?$/.test(rateToBase.trim())) return "";
  const rescaled = safeMinor(new Decimal(priceMinor).div(new Decimal(rateToBase)).mul(powerOfTen(minorUnit - ITEM_PRICE_MINOR_UNIT)), "Item price");
  return minorToCurrencyInput(rescaled, minorUnit);
}

export function minorToCurrencyInput(amountMinor: number, minorUnit: number) {
  validateMinorUnit(minorUnit);
  if (!Number.isSafeInteger(amountMinor)) throw new Error("Amount is invalid.");
  return minorToDecimalString(amountMinor, undefined, minorUnit);
}

// Used by unit tests only.
export function roundCurrencyAmount(value: Decimal.Value, minorUnit: number) {
  validateMinorUnit(minorUnit);
  return new Decimal(value).toDecimalPlaces(minorUnit, Decimal.ROUND_HALF_UP).toFixed(minorUnit);
}

/** The rate two amounts of the same money stand for: base-currency units for one foreign unit. */
export function impliedRate(baseMinor: number, baseMinorUnit: number, foreignMinor: number, foreignMinorUnit: number) {
  return new Decimal(baseMinor).div(powerOfTen(baseMinorUnit)).div(new Decimal(foreignMinor).div(powerOfTen(foreignMinorUnit))).toDecimalPlaces(12).toFixed();
}

/** rate_to_base is always base-currency units for one foreign-currency unit. */
export function convertToBase(
  foreignAmountMinor: number,
  foreignMinorUnit: number,
  baseMinorUnit: number,
  rateToBase: string,
) {
  if (!Number.isSafeInteger(foreignAmountMinor)) throw new Error("Foreign amount is invalid.");
  validateMinorUnit(foreignMinorUnit);
  validateMinorUnit(baseMinorUnit);
  // Most documents are in the base currency: the amount is already the answer.
  if (rateToBase === "1" && foreignMinorUnit === baseMinorUnit) return foreignAmountMinor;
  // A draft nobody gave a rate for yet.
  if (rateToBase === NO_RATE) return 0;
  const rate = new Decimal(validateExchangeRate(rateToBase));
  return safeMinor(
    new Decimal(foreignAmountMinor)
      .div(powerOfTen(foreignMinorUnit))
      .mul(rate)
      .mul(powerOfTen(baseMinorUnit)),
    "Base amount",
  );
}

// Used by unit tests only.
export function convertFromBase(
  baseAmountMinor: number,
  baseMinorUnit: number,
  foreignMinorUnit: number,
  rateToBase: string,
) {
  if (!Number.isSafeInteger(baseAmountMinor)) throw new Error("Base amount is invalid.");
  validateMinorUnit(foreignMinorUnit);
  validateMinorUnit(baseMinorUnit);
  const rate = new Decimal(validateExchangeRate(rateToBase));
  return safeMinor(
    new Decimal(baseAmountMinor)
      .div(powerOfTen(baseMinorUnit))
      .div(rate)
      .mul(powerOfTen(foreignMinorUnit)),
    "Foreign amount",
  );
}

export function proportionalCarryingRelease(
  foreignAmountAllocated: number,
  foreignOpenBefore: number,
  baseCarryingBefore: number,
) {
  if (
    !Number.isSafeInteger(foreignAmountAllocated)
    || !Number.isSafeInteger(foreignOpenBefore)
    || !Number.isSafeInteger(baseCarryingBefore)
    || foreignAmountAllocated <= 0
    || foreignAmountAllocated > foreignOpenBefore
    || baseCarryingBefore < 0
  ) {
    throw new Error("Settlement allocation amounts are invalid.");
  }
  if (foreignAmountAllocated === foreignOpenBefore) return baseCarryingBefore;
  return safeMinor(
    new Decimal(baseCarryingBefore).mul(foreignAmountAllocated).div(foreignOpenBefore),
    "Released carrying amount",
  );
}

export function convertDocumentLinesToBase<T extends {
  netAmountMinor: number;
  taxAmountMinor: number;
  grossAmountMinor: number;
}>(lines: readonly T[], rate: RateSnapshot) {
  const converted = lines.map((line) => {
    const baseNetAmountMinor = convertToBase(
      line.netAmountMinor,
      rate.currencyMinorUnit,
      rate.baseMinorUnit,
      rate.exchangeRateToBase,
    );
    const baseTaxAmountMinor = convertToBase(
      line.taxAmountMinor,
      rate.currencyMinorUnit,
      rate.baseMinorUnit,
      rate.exchangeRateToBase,
    );
    return {
      ...line,
      baseNetAmountMinor,
      baseTaxAmountMinor,
      baseGrossAmountMinor: line.grossAmountMinor === line.netAmountMinor
        ? baseNetAmountMinor
        : addMinor([baseNetAmountMinor, baseTaxAmountMinor]),
    };
  });
  return {
    lines: converted,
    baseSubtotalMinor: addMinor(converted.map((line) => line.baseNetAmountMinor)),
    baseTaxMinor: addMinor(converted.map((line) => line.baseTaxAmountMinor)),
    baseTotalMinor: addMinor(converted.map((line) => line.baseGrossAmountMinor)),
  };
}
