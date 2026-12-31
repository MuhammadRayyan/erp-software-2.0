import { calculateDiscount, multiplyMoneyByQuantity, parseQuantityToMicros, quantityMicrosToInput } from "./money";
import type { DiscountType, DocumentDiscount } from "./document-pricing";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";

/**
 * The lines of a credit or debit note for a part of an invoice, made from what
 * is left of the invoice (`noteStart`): goods that came back, or a lower price.
 *
 * Pure, so the window shows the amount the server posts.
 */

type Line = {
  itemId: string; description: string; quantity: string; unitPrice: string; discountType: DiscountType; discountValue: string;
  accountId: string; taxCodeId: string; projectId: string;
};
export type PartOf<L extends Line> = { lines: L[]; amountsIncludeTax: boolean; documentDiscountType: DocumentDiscount["type"]; documentDiscountValue: string };

const share = (minor: number, part: number, whole: number) => (whole > 0 ? Number((BigInt(minor) * BigInt(part) * BigInt(2) + BigInt(whole)) / (BigInt(whole) * BigInt(2))) : 0);

function baseOf(line: Line, minorUnit: number) {
  const total = multiplyMoneyByQuantity(parseCurrencyAmountToMinor(line.unitPrice, minorUnit, "Unit price"), parseQuantityToMicros(line.quantity));
  return total - calculateDiscount(total, line.discountType, line.discountValue || "0", minorUnit);
}

/** A quantity as typed; 0 while it is empty. Throws what is wrong with it. */
function pieces(line: Line, typed: string) {
  if (!typed.trim()) return 0;
  const micros = Number(typed) === 0 ? 0 : parseQuantityToMicros(typed);
  if (micros > parseQuantityToMicros(line.quantity)) throw new Error(`Only ${Number(line.quantity)} of ${line.description} can come back.`);
  return micros;
}

/** These quantities of each line, at the invoice's own prices; discounts in money go along in proportion. */
export function goodsBack<L extends Line>(start: PartOf<L>, quantities: readonly string[], minorUnit: number): PartOf<L> {
  const back = start.lines.map((line, index) => ({ line, all: parseQuantityToMicros(line.quantity), micros: pieces(line, quantities[index] ?? "") }));
  if (back.every(({ all, micros }) => all === micros)) return start;
  const lines = back.filter(({ micros }) => micros > 0).map(({ line, all, micros }) => ({
    ...line,
    quantity: quantityMicrosToInput(micros),
    ...(line.discountType === "fixed" ? { discountValue: minorToCurrencyInput(share(parseCurrencyAmountToMinor(line.discountValue || "0", minorUnit), micros, all), minorUnit) } : {}),
  }));
  const sum = (rows: readonly Line[]) => rows.reduce((total, line) => total + baseOf(line, minorUnit), 0);
  return {
    ...start,
    lines,
    ...(start.documentDiscountType === "fixed"
      ? { documentDiscountValue: minorToCurrencyInput(share(parseCurrencyAmountToMinor(start.documentDiscountValue || "0", minorUnit), sum(lines), sum(start.lines)), minorUnit) }
      : {}),
  };
}

/**
 * An amount off, VAT included: one for the whole invoice when it has one VAT
 * rate, else one for each line, as a different rate means different VAT. It
 * goes to the accounts and projects of the lines, in proportion to what is
 * left on them.
 */
export function amountOff<L extends Line>(start: PartOf<L>, amounts: readonly string[], minorUnit: number, description: string): PartOf<L> {
  const minorOf = (typed: string | undefined) => (typed?.trim() ? parseCurrencyAmountToMinor(typed, minorUnit) : 0);
  const byLine = hasSeveralRates(start.lines) ? start.lines.map((_, index) => minorOf(amounts[index])) : spreadOver(start.lines.map((line) => baseOf(line, minorUnit)), minorOf(amounts[0]));
  if (byLine.some((minor) => minor < 0)) throw new Error("Amount must be greater than zero.");
  const sums = new Map<string, { line: L; minor: number }>();
  start.lines.forEach((line, index) => {
    const key = [line.taxCodeId, line.accountId, line.projectId].join("|");
    const sum = sums.get(key) ?? { line, minor: 0 };
    sum.minor += byLine[index];
    sums.set(key, sum);
  });
  return {
    amountsIncludeTax: true,
    documentDiscountType: "none",
    documentDiscountValue: "",
    lines: [...sums.values()].filter(({ minor }) => minor > 0).map(({ line, minor }) => {
      const { customFields: _own, descriptionRich: _rich, ...plain } = line as L & { customFields?: unknown; descriptionRich?: unknown };
      void _own; void _rich;
      return { ...plain, itemId: "", description, quantity: "1", unitPrice: minorToCurrencyInput(minor, minorUnit), discountType: "none", discountValue: "0" } as unknown as L;
    }),
  };
}

export const hasSeveralRates = (lines: readonly { taxCodeId: string }[]) => new Set(lines.map((line) => line.taxCodeId)).size > 1;

/** An amount in proportion to these; the last one with a share takes the rounding. */
function spreadOver(weights: readonly number[], amountMinor: number): number[] {
  let [weightLeft, amountLeft] = [weights.reduce((sum, weight) => sum + weight, 0), amountMinor];
  return weights.map((weight) => {
    const part = share(amountLeft, weight, weightLeft);
    weightLeft -= weight;
    amountLeft -= part;
    return part;
  });
}
