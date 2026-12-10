import { addMinor, calculateDiscount, calculateTax, splitTaxInclusive } from "./money";
import { allocateByLargestRemainder, allocateCategoryVat, type VatGroupInfo } from "./category-vat";
import { FieldInputError } from "@/lib/action-result";

/**
 * Prices a document's lines from their amounts after line discounts, including
 * the discount on the whole document. Pure, so the server calculator and the
 * on-screen totals give identical figures.
 *
 * Order of operations (UAE VAT: tax is due on the price after discount):
 *  1. Each line's amount after its own discount (the "base"). It is the net
 *     amount on tax-exclusive documents and the gross amount on tax-inclusive
 *     ones (except self-assessed lines, whose price is always the net).
 *  2. The document discount: a percentage of the summed bases, or a fixed
 *     amount in the same terms (net when exclusive, gross when inclusive);
 *     a fixed amount above the bases is refused. It is split over the lines
 *     pro rata to their bases (largest remainder), so the shares add up exactly.
 *  3. VAT on each line's reduced base, then (calculation version 2) once per
 *     VAT category and rate, allocated back to the lines.
 * The net value of the discount is the drop in net amounts it causes, line by
 * line, so Subtotal − Discount = Taxable amount exactly.
 */

export type DiscountType = "none" | "percentage" | "fixed";
export type DocumentDiscount = { type: DiscountType; value: string };

export const NO_DOCUMENT_DISCOUNT: DocumentDiscount = { type: "none", value: "0" };

export type PricingLine = {
  /** Amount after the line's own discount, in minor units (net or gross, see above). */
  baseMinor: number;
  rateBasisPoints: number;
  selfAssessed: boolean;
  /** VAT category grouping key (calculation version 2). */
  groupKey: string;
};

type PricedLine = {
  netAmountMinor: number;
  taxAmountMinor: number;
  grossAmountMinor: number;
  /** This line's share of the document discount, in the same terms as its base. */
  documentDiscountShareMinor: number;
  /** How much the document discount lowered this line's net, VAT and gross amounts (before − after). */
  documentDiscountNetMinor: number;
  documentDiscountTaxMinor: number;
  documentDiscountGrossMinor: number;
};

export type PricedDocument = {
  lines: PricedLine[];
  /** The document discount in the document's price terms (what the user typed, or the % of the bases). */
  documentDiscountMinor: number;
  /** Net value of the document discount: Subtotal before discount − Taxable amount. */
  documentDiscountNetMinor: number;
  /** VAT and gross the document discount took off (before − after). */
  documentDiscountTaxMinor: number;
  documentDiscountGrossMinor: number;
  subtotalMinor: number;
  taxMinor: number;
  totalMinor: number;
};

export function normalizeDocumentDiscount(type: unknown, value: unknown): DocumentDiscount {
  const kind = type === "percentage" || type === "fixed" ? type : "none";
  const text = String(value ?? "").trim();
  if (kind === "none" || text === "") return NO_DOCUMENT_DISCOUNT;
  return { type: kind, value: text };
}

/**
 * Why a fixed discount on the total cannot be used: it is more than the lines
 * it comes off (their amounts after line discounts). Null when it fits. A
 * larger amount is refused, never capped: capping silently zeroes the total.
 */
export function documentDiscountTooLargeMessage(baseTotalMinor: number, discount: DocumentDiscount, minorUnit: number): string | null {
  if (discount.type !== "fixed") return null;
  let requestedMinor: number;
  try {
    // Uncapped: the amount typed, in minor units (calculateDiscount caps at the amount it is given).
    requestedMinor = calculateDiscount(Number.MAX_SAFE_INTEGER, "fixed", discount.value, minorUnit);
  } catch {
    return null;
  }
  const availableMinor = Math.max(baseTotalMinor, 0);
  if (requestedMinor <= availableMinor) return null;
  const available = (availableMinor / 10 ** minorUnit).toFixed(minorUnit);
  return `The discount on the total can't be more than the lines it comes off (${available}).`;
}

/** The document discount amount for the summed line bases (same parsing as line discounts). */
function resolveDocumentDiscountMinor(baseTotalMinor: number, discount: DocumentDiscount, minorUnit: number) {
  const tooLarge = documentDiscountTooLargeMessage(baseTotalMinor, discount, minorUnit);
  if (tooLarge) throw new FieldInputError("documentDiscountValue", tooLarge);
  if (discount.type === "none" || baseTotalMinor <= 0) return 0;
  return calculateDiscount(baseTotalMinor, discount.type, discount.value, minorUnit);
}

/** Splits the discount over the bases pro rata (largest remainder); the shares add up to `discountMinor`. */
export function allocateDocumentDiscount(bases: number[], discountMinor: number): number[] {
  const total = addMinor(bases);
  if (discountMinor <= 0 || total <= 0) return bases.map(() => 0);
  if (discountMinor > total) throw new Error("The discount cannot be more than the document amount.");
  return allocateByLargestRemainder(discountMinor, bases.map((base) => BigInt(base) * BigInt(discountMinor)), BigInt(total));
}

function priceBases(lines: PricingLine[], bases: number[], amountsIncludeTax: boolean, calculationVersion: number) {
  const priced = lines.map((line, index) => {
    const base = bases[index];
    let net: number;
    let tax: number;
    let gross: number;
    if (amountsIncludeTax && !line.selfAssessed) {
      const split = splitTaxInclusive(base, line.rateBasisPoints);
      gross = base;
      net = split.netMinor;
      tax = split.taxMinor;
    } else {
      // Exclusive prices, or a self-assessed line (the supplier charges no VAT, so its price is the net).
      net = base;
      tax = calculateTax(net, line.rateBasisPoints);
      gross = line.selfAssessed ? net : addMinor([net, tax]);
    }
    return { netAmountMinor: net, taxAmountMinor: tax, grossAmountMinor: gross };
  });
  if (calculationVersion >= 2) {
    const info = lines.map((line): VatGroupInfo => ({ key: line.groupKey, rate: line.rateBasisPoints, inclusive: amountsIncludeTax, selfAssessed: line.selfAssessed }));
    const indexOf = new Map(priced.map((row, index) => [row, index]));
    allocateCategoryVat(priced, (row) => info[indexOf.get(row)!]);
  }
  return priced;
}

/**
 * What the document discount took off each line (calculation version 2).
 * VAT is allocated per category before and after the discount independently,
 * so subtracting line by line can give a line −1 fil of VAT and the next +1.
 * Instead each category's VAT drop (always ≥ 0: the category VAT only falls
 * when its amounts fall) is split over its lines by their discount shares
 * (largest remainder): no line goes negative and the lines add up exactly.
 * The line's own net, VAT and gross after the discount are unchanged.
 */
function categoryDiscountDrops(
  lines: PricingLine[],
  shares: number[],
  before: { netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number }[],
  after: { netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number }[],
  amountsIncludeTax: boolean,
) {
  const groups = new Map<string, number[]>();
  lines.forEach((line, index) => groups.set(line.groupKey, [...(groups.get(line.groupKey) ?? []), index]));
  const drops = lines.map(() => ({ net: 0, tax: 0, gross: 0 }));
  for (const indexes of groups.values()) {
    const taxDrop = addMinor(indexes.map((i) => before[i].taxAmountMinor)) - addMinor(indexes.map((i) => after[i].taxAmountMinor));
    const shareTotal = addMinor(indexes.map((i) => shares[i]));
    const taxShares = taxDrop > 0 && shareTotal > 0
      ? allocateByLargestRemainder(taxDrop, indexes.map((i) => BigInt(shares[i]) * BigInt(taxDrop)), BigInt(shareTotal))
      : indexes.map(() => 0);
    indexes.forEach((i, position) => {
      const tax = taxShares[position];
      const line = lines[i];
      if (amountsIncludeTax && !line.selfAssessed) {
        // The share came off the gross; the VAT drop is part of it.
        drops[i] = { net: shares[i] - tax, tax, gross: shares[i] };
      } else {
        drops[i] = { net: shares[i], tax, gross: line.selfAssessed ? shares[i] : shares[i] + tax };
      }
    });
  }
  return drops;
}

export function priceDocumentLines(
  lines: PricingLine[],
  options: { amountsIncludeTax: boolean; calculationVersion: number; discount: DocumentDiscount; minorUnit: number },
): PricedDocument {
  const bases = lines.map((line) => line.baseMinor);
  const documentDiscountMinor = resolveDocumentDiscountMinor(addMinor(bases), options.discount, options.minorUnit);
  const shares = allocateDocumentDiscount(bases, documentDiscountMinor);
  const after = priceBases(lines, bases.map((base, index) => base - shares[index]), options.amountsIncludeTax, options.calculationVersion);
  const before = documentDiscountMinor > 0 ? priceBases(lines, bases, options.amountsIncludeTax, options.calculationVersion) : after;
  const drops = documentDiscountMinor > 0 && options.calculationVersion >= 2
    ? categoryDiscountDrops(lines, shares, before, after, options.amountsIncludeTax)
    : after.map((row, index) => ({
      net: before[index].netAmountMinor - row.netAmountMinor,
      tax: before[index].taxAmountMinor - row.taxAmountMinor,
      gross: before[index].grossAmountMinor - row.grossAmountMinor,
    }));
  const priced = after.map((row, index) => ({
    ...row,
    documentDiscountShareMinor: shares[index],
    documentDiscountNetMinor: drops[index].net,
    documentDiscountTaxMinor: drops[index].tax,
    documentDiscountGrossMinor: drops[index].gross,
  }));
  return {
    lines: priced,
    documentDiscountMinor,
    documentDiscountNetMinor: addMinor(priced.map((row) => row.documentDiscountNetMinor)),
    documentDiscountTaxMinor: addMinor(priced.map((row) => row.documentDiscountTaxMinor)),
    documentDiscountGrossMinor: addMinor(priced.map((row) => row.documentDiscountGrossMinor)),
    subtotalMinor: addMinor(priced.map((row) => row.netAmountMinor)),
    taxMinor: addMinor(priced.map((row) => row.taxAmountMinor)),
    totalMinor: addMinor(priced.map((row) => row.grossAmountMinor)),
  };
}

/** Form values for a document's discount, copied from a stored document (edit, duplicate, convert). */
export function documentDiscountInputOf(header?: { documentDiscountType?: unknown; documentDiscountValue?: unknown } | null) {
  const discount = normalizeDocumentDiscount(header?.documentDiscountType, header?.documentDiscountValue);
  return { documentDiscountType: discount.type, documentDiscountValue: discount.type === "none" ? "" : discount.value };
}

/** Totals label: "Discount (10%)" for a percentage, "Discount" for an amount. */
export function documentDiscountLabel(type: unknown, value: unknown) {
  const discount = normalizeDocumentDiscount(type, value);
  if (discount.type !== "percentage") return "Discount";
  return `Discount (${Number(discount.value).toString()}%)`;
}

type StoredDiscountLine = { documentDiscountNetMinor?: number | null; documentDiscountTaxMinor?: number | null; documentDiscountGrossMinor?: number | null };

/** What the discount on the total took off a stored line's gross and VAT (0 when there is none). */
export function lineDocumentDiscountGross(line: unknown) {
  return Number((line as StoredDiscountLine).documentDiscountGrossMinor ?? 0);
}
export function lineDocumentDiscountTax(line: unknown) {
  return Number((line as StoredDiscountLine).documentDiscountTaxMinor ?? 0);
}

/** A stored document's discount on the total at its net value, with its label; null when there is none. */
export function documentDiscountSummary(header: { documentDiscountType?: unknown; documentDiscountValue?: unknown }, lines: readonly unknown[]) {
  const netMinor = lines.reduce<number>((sum, line) => sum + Number((line as StoredDiscountLine).documentDiscountNetMinor ?? 0), 0);
  return netMinor ? { netMinor, label: documentDiscountLabel(header.documentDiscountType, header.documentDiscountValue) } : null;
}
