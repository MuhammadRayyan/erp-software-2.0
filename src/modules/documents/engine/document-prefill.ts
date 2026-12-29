import { minorToDecimalString } from "@/core/format";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import type { RichDoc } from "@/modules/document-sections/rich-text";
import { formattedDescription } from "@/modules/documents/line-description";

/**
 * Stored lines of one document → form input lines of the document made from
 * it (convert, prefill, duplicate). Every path goes through
 * `pricedLinesToInput`, so the line's item, quantity, price at the currency's
 * decimals, own discount (type and value), tax code and project always carry
 * over; each builder below adds only what its target needs (a line account)
 * or must leave out. Line custom fields go along under the ids of the source's
 * fields; `carryLineFields` turns them into the target's. Header fields (tax-inclusive flag, discount
 * on the total, sections and subject, currency and rate) come from
 * `documentDiscountInputOf`, `documentSectionsInputOf` and the source header.
 */

export type StoredPricedLine = {
  itemId: string | null;
  description: string;
  /** Stored as JSON (line-description.ts). */
  descriptionRich?: string | null;
  quantityMicros: number;
  discountType: string | null;
  discountValue: string | null;
  unitPriceMinor: number;
  taxCodeId: string | null;
  projectId: string | null;
  customFields?: Record<string, string>;
};

export type PricedLineInput = {
  itemId: string;
  description: string;
  descriptionRich?: RichDoc;
  quantity: string;
  discountType: "none" | "percentage" | "fixed";
  discountValue: string;
  unitPrice: string;
  taxCodeId: string;
  projectId: string;
  customFields?: Record<string, string>;
};

/**
 * Stored quote/order lines → form input lines for another document.
 * `minorUnit` is passed when duplicating (configured currency precision);
 * `customFields`: the copy has the same fields (duplicates).
 */
export function pricedLinesToInput(
  lines: readonly StoredPricedLine[],
  currencyCode: string,
  options: { minorUnit?: number; customFields?: boolean } = {},
): PricedLineInput[] {
  return lines.map((line) => ({
    itemId: line.itemId || "",
    description: line.description,
    ...formattedDescription(line),
    quantity: quantityMicrosToInput(line.quantityMicros),
    discountType: (line.discountType || "none") as "none" | "percentage" | "fixed",
    discountValue: line.discountValue || "0",
    unitPrice: minorToDecimalString(line.unitPriceMinor, currencyCode, options.minorUnit),
    taxCodeId: line.taxCodeId || "",
    projectId: line.projectId || "",
    ...(options.customFields || Object.keys(line.customFields ?? {}).length ? { customFields: line.customFields ?? {} } : {}),
  }));
}

/** Lines of an order made from a quote (sales or purchase); a line without a tax code takes the default. */
export function orderLinesFromQuote(lines: readonly StoredPricedLine[], currencyCode: string, minorUnit: number, defaultTaxCodeId: string) {
  return pricedLinesToInput(lines, currencyCode, { minorUnit }).map((line) => ({ ...line, taxCodeId: line.taxCodeId || defaultTaxCodeId }));
}

/** Lines of an invoice or bill made from an order or quote: each starts on `accountId` (item lines post to the item's account). */
export function invoiceLinesFromOrder<Field extends "salesAccountId" | "expenseAccountId">(
  lines: readonly StoredPricedLine[],
  currencyCode: string,
  minorUnit: number,
  account: { field: Field; id: string },
  defaultTaxCodeId: string,
) {
  return orderLinesFromQuote(lines, currencyCode, minorUnit, defaultTaxCodeId)
    .map((line) => ({ ...line, [account.field]: account.id }) as PricedLineInput & Record<Field, string>);
}
