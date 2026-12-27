import { minorToInput } from "@/modules/accounting/calculations/money";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";

/** An amount as it is typed: "" for nothing. */
export const amountText = (minor: number | null | undefined, minorUnit: number) => (minor ? minorToInput(minor, minorUnit) : "");

/** What a typed amount is worth, 0 while it is empty or not a number yet (for totals shown while typing). */
export function amountOf(text: string, minorUnit: number) {
  try {
    return text.trim() ? parseCurrencyAmountToMinor(text, minorUnit) : 0;
  } catch {
    return 0;
  }
}

/** The same for saving: throws, naming the field, when it is not an amount. */
export const readAmount = (text: string, minorUnit: number, label: string) => (text.trim() ? parseCurrencyAmountToMinor(text, minorUnit, label) : 0);
