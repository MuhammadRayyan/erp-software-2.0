import { minorToInput } from "@/modules/accounting/calculations/money";
import { ungroupNumber } from "@/lib/number-text";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";

/** An amount as it is typed: "" for nothing. */
export const amountText = (minor: number | null | undefined, minorUnit: number) => (minor ? minorToInput(minor, minorUnit) : "");

/** A column copied from a spreadsheet, a value a line; a dash is how accounting formats show nothing. */
export const pastedAmounts = (text: string) => text.replace(/\r?\n$/, "").split(/\r?\n/).map((line) => ungroupNumber(line.split("\t")[0]).replace(/^[-–—]$/, ""));

/** What a typed amount is worth, 0 while it is empty or not a number yet (for totals shown while typing). */
export function amountOf(text: string, minorUnit: number) {
  try {
    return readAmount(text, minorUnit, "Amount");
  } catch {
    return 0;
  }
}

/** The same for saving: throws, naming the field, when it is not an amount. */
export function readAmount(text: string, minorUnit: number, label: string) {
  const plain = ungroupNumber(text);
  if (!plain) return 0;
  if (!/^\d+(\.\d+)?$/.test(plain)) throw new Error(`${label}: enter an amount like ${minorUnit ? "1500.50" : "1500"}`);
  if (plain.split(".")[0].length > 12) throw new Error(`${label}: this amount is too large`);
  return parseCurrencyAmountToMinor(plain, minorUnit, label);
}

/** Days or hours as typed ("1.5"), in millionths; 0 while empty or not a number. */
export const daysOf = (text: string) => (/^\d{1,3}(\.\d{1,2})?$/.test(text.trim()) ? Math.round(Number(text) * 1_000_000) : 0);

/** The same for saving: throws, naming the field, when it is not a number. */
export function readDays(text: string, label: string) {
  const micros = daysOf(text);
  if (text.trim() && !micros && Number(text) !== 0) throw new Error(`${label}: enter a number like 2 or 1.5`);
  return micros;
}

/** A leave balance as people say it: to the tenth of a day. */
export const leaveDays = (micros: number) => String(Math.round(micros / 100_000) / 10);
