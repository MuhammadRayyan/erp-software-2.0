import { countLabel } from "@/core/format";
import { roundMinorRatio } from "@/modules/accounting/calculations/money";

/**
 * Overtime typed as hours (browser-safe). Labour Law, Article 19: the hour of
 * the basic salary (a thirtieth of the month, an eighth of the day, as MOHRE
 * works it out) and a quarter more; half more between 10 pm and 4 am, except
 * for shift workers. A rest day or public holiday (Articles 19(4) and 28(2)) is
 * another day off, or paid with half more: the day itself is in the monthly
 * salary already, so this comes on top (read 30 Dec 2026).
 */
const HOUR = 1_000_000;
/** 1.25 is 12500. */
const RATE_SCALE = 10_000;

export const NIGHT_OVERTIME = "item-overtime-night";
export const REST_DAY_OVERTIME = "item-overtime-rest-day";

/** The least the law gives, for the item that has it. */
export const leastOvertimeRate = (itemId: string) => (itemId === NIGHT_OVERTIME || itemId === REST_DAY_OVERTIME ? 15_000 : 12_500);
export const rateText = (rateBasisPoints: number) => String(rateBasisPoints / RATE_SCALE);
/** A rate as typed; null when it is none. */
export const rateOf = (text: string) => (/^\d(\.\d{1,4})?$/.test(text.trim()) ? Math.round(Number(text) * RATE_SCALE) : null);

/** In place of the hours, when there is nothing to work them out on. */
export const NO_BASIC = "No basic salary: enter the amount.";

/** Beside an item of overtime. */
export function overtimeHelp(itemId: string, rateBasisPoints: number) {
  const sum = `Basic salary / 30 / 8 x ${rateText(rateBasisPoints)} for each hour.`;
  return itemId === NIGHT_OVERTIME ? `From 10 pm to 4 am, not for shift workers. ${sum}` : itemId === REST_DAY_OVERTIME ? `Or give another day off. ${sum}` : sum;
}

/** What hours are worth, rounded once. */
export const overtimeMinor = (basicMinor: number, hoursMicros: number, rateBasisPoints: number) =>
  roundMinorRatio(BigInt(basicMinor) * BigInt(hoursMicros) * BigInt(rateBasisPoints), 240n * BigInt(HOUR) * BigInt(RATE_SCALE));

export const hoursText = (hoursMicros: number) => countLabel(hoursMicros / HOUR, "hour");

/** Hours and the amount beside them as typed, for saving: an amount that is only the sum is left out, so that it goes on following the salary. */
export const overtimeEntry = (basicMinor: number, hoursMicros: number, rateBasisPoints: number, amountMinor: number) =>
  ({ hoursMicros, amountMinor: hoursMicros && amountMinor === overtimeMinor(basicMinor, hoursMicros, rateBasisPoints) ? 0 : amountMinor });

/** The sum in words, "6 h x 26.04 = 156.25", and whether another amount stands beside it. */
export function overtimeSum(basicMinor: number, hoursMicros: number, rateBasisPoints: number, amountMinor: number, money: (minor: number) => string) {
  const minor = overtimeMinor(basicMinor, hoursMicros, rateBasisPoints);
  return `${hoursMicros / HOUR} h x ${money(overtimeMinor(basicMinor, HOUR, rateBasisPoints))} = ${money(minor)}${amountMinor === minor ? "" : ", another amount typed"}`;
}
