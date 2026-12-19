"use client";

import { useMemo } from "react";
import type { Control, FieldValues } from "react-hook-form";
import { useWatch } from "react-hook-form";
import { calculateDiscount, multiplyMoneyByQuantity, parseQuantityToMicros } from "@/modules/accounting/calculations/money";
import {
  documentDiscountTooLargeMessage,
  NO_DOCUMENT_DISCOUNT,
  normalizeDocumentDiscount,
  priceDocumentLines,
  type DiscountType,
  type DocumentDiscount,
  type PricedDocument,
  type PricingLine,
} from "@/modules/accounting/calculations/document-pricing";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { isSelfAssessedVatCategory } from "@/modules/tax/uae-vat-config";

export interface DocumentLineTaxOption {
  id: string;
  name: string;
  rateBasisPoints: number;
  vatCategory?: string | null;
}

type TaxCodedLine = { taxCodeId?: string | null } | null | undefined;

/**
 * The different tax codes on the lines, in line order. A line without a code
 * counts as "": it cannot be saved, so it must not hide behind the others.
 */
export function lineTaxCodeIds(lines: readonly TaxCodedLine[] | null | undefined): string[] {
  return [...new Set((lines ?? []).map((line) => line?.taxCodeId ?? ""))];
}

/** The tax code every line has; null when the lines differ, a line has none, or there are no lines. */
export function commonTaxCodeId(lines: readonly TaxCodedLine[] | null | undefined): string | null {
  const ids = lineTaxCodeIds(lines);
  return ids.length === 1 && ids[0] ? ids[0] : null;
}

/**
 * The tax code a new line takes: the last line's code (the shared one when the
 * lines agree, so it matches "Default tax"), else `fallback` (the last code
 * chosen in "Default tax") when no line has one.
 */
export function newLineTaxCodeId(lines: readonly TaxCodedLine[] | null | undefined, fallback: string): string {
  const list = lines ?? [];
  for (let index = list.length - 1; index >= 0; index -= 1) {
    const id = list[index]?.taxCodeId;
    if (id) return id;
  }
  return fallback;
}

export interface DocumentLinePreview {
  netMinor: number;
  taxMinor: number;
  grossMinor: number;
}

type PreviewLine = {
  unitPrice?: string | number | null;
  quantity?: string | number | null;
  discountType?: string | null;
  discountValue?: string | number | null;
  taxCodeId?: string | null;
};

/** The line as the shared pricing sees it; 0 while the input is incomplete. */
function pricingLine(line: PreviewLine | undefined, taxCodes: DocumentLineTaxOption[], minorUnit: number): PricingLine {
  const taxOption = taxCodes.find((tax) => tax.id === line?.taxCodeId);
  const rate = taxOption?.rateBasisPoints ?? 0;
  const selfAssessed = isSelfAssessedVatCategory(taxOption?.vatCategory);
  let baseMinor = 0;
  try {
    const unitPriceMinor = parseCurrencyAmountToMinor(String(line?.unitPrice || "0"), minorUnit, "Unit price");
    const lineTotalMinor = multiplyMoneyByQuantity(unitPriceMinor, parseQuantityToMicros(String(line?.quantity || "0")));
    baseMinor = lineTotalMinor - calculateDiscount(lineTotalMinor, (line?.discountType as DiscountType) || "none", String(line?.discountValue || "0"), minorUnit);
  } catch {
    baseMinor = 0;
  }
  return { baseMinor, rateBasisPoints: rate, selfAssessed, groupKey: `${taxOption?.vatCategory ?? "none"}|${rate}|${selfAssessed ? "self" : "charged"}` };
}

function safePrice(lines: PricingLine[], options: Parameters<typeof priceDocumentLines>[1]): PricedDocument {
  try {
    return priceDocumentLines(lines, options);
  } catch {
    // An unfinished discount value while typing: show the totals without it.
    return priceDocumentLines(lines, { ...options, discount: NO_DOCUMENT_DISCOUNT });
  }
}

/** One line on its own (no document discount, VAT rounded on the line). */
export function previewDocumentLine(line: PreviewLine | undefined, taxCodes: DocumentLineTaxOption[], minorUnit: number, amountsIncludeTax = false): DocumentLinePreview {
  const [row] = safePrice([pricingLine(line, taxCodes, minorUnit)], { amountsIncludeTax, calculationVersion: 1, discount: NO_DOCUMENT_DISCOUNT, minorUnit }).lines;
  return { netMinor: row.netAmountMinor, taxMinor: row.taxAmountMinor, grossMinor: row.grossAmountMinor };
}

/**
 * The form-side check of a fixed discount on the total (the server refuses the
 * same): null when it fits the lines' amounts after their own discounts.
 */
export function documentDiscountError(
  values: { lines?: PreviewLine[] | null; documentDiscountType?: unknown; documentDiscountValue?: unknown },
  minorUnit: number,
): string | null {
  const discount = normalizeDocumentDiscount(values.documentDiscountType, values.documentDiscountValue);
  const baseTotalMinor = (values.lines ?? []).reduce((sum, line) => sum + pricingLine(line, [], minorUnit).baseMinor, 0);
  return documentDiscountTooLargeMessage(baseTotalMinor, discount, minorUnit);
}

export type DocumentTotals = {
  previews: DocumentLinePreview[];
  /** Taxable amount: lines after line and document discounts. */
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
  /** Net amount of the lines before the document discount. */
  subtotalBeforeDiscountMinor: number;
  /** Net value of the document discount. */
  documentDiscountNetMinor: number;
};

export function computeDocumentTotals(
  lines: any[],
  taxCodes: DocumentLineTaxOption[],
  minorUnit: number,
  amountsIncludeTax: boolean,
  calculationVersion = 2,
  discount: DocumentDiscount = NO_DOCUMENT_DISCOUNT,
): DocumentTotals {
  const priced = safePrice((lines ?? []).map((line) => pricingLine(line, taxCodes, minorUnit)), { amountsIncludeTax, calculationVersion, discount, minorUnit });
  return {
    // A line's own figures before the document discount, as the line table shows them.
    previews: priced.lines.map((row) => ({
      netMinor: row.netAmountMinor + row.documentDiscountNetMinor,
      taxMinor: row.taxAmountMinor + row.documentDiscountTaxMinor,
      grossMinor: row.grossAmountMinor + row.documentDiscountGrossMinor,
    })),
    subtotalMinor: priced.subtotalMinor,
    taxMinor: priced.taxMinor,
    totalMinor: priced.totalMinor,
    subtotalBeforeDiscountMinor: priced.subtotalMinor + priced.documentDiscountNetMinor,
    documentDiscountNetMinor: priced.documentDiscountNetMinor,
  };
}

export function useDocumentTotals<TFieldValues extends FieldValues = any>({
  control,
  taxCodes,
  minorUnit,
}: {
  control: Control<TFieldValues>;
  taxCodes: DocumentLineTaxOption[];
  minorUnit: number;
}) {
  const watchedLines = useWatch({ control, name: "lines" as any });
  const lines = useMemo(() => (watchedLines ?? []) as any[], [watchedLines]);
  const amountsIncludeTax =
    (useWatch({ control, name: "amountsIncludeTax" as any }) as boolean) ?? false;
  // Edit forms of posted documents carry the stored calculation version (D3); new documents use 2.
  const calculationVersion = (useWatch({ control, name: "calculationVersion" as any }) as unknown as number | undefined) ?? 2;

  const discountType = useWatch({ control, name: "documentDiscountType" as any }) as unknown;
  const discountValue = useWatch({ control, name: "documentDiscountValue" as any }) as unknown;
  const discount = useMemo(() => normalizeDocumentDiscount(discountType, discountValue), [discountType, discountValue]);

  const totals = useMemo(
    () => computeDocumentTotals(lines, taxCodes, minorUnit, amountsIncludeTax, calculationVersion, discount),
    [lines, taxCodes, minorUnit, amountsIncludeTax, calculationVersion, discount]
  );

  return { lines, amountsIncludeTax, discount, ...totals };
}
