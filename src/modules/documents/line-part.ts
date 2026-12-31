import { z } from "zod";
import { minorToInput, multiplyMoneyByQuantity, parseQuantityToMicros, quantityMicrosToInput, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { parseCurrencyAmountToMinor } from "@/modules/currency/conversion";

/**
 * What a line of a part invoice says about the agreement, on invoices and
 * purchase invoices. One place for the form, the paper, the e-invoice and
 * Sales by item.
 *
 *  - The line is a part of what was agreed: "30% of 5 at AED 2,750.00". The
 *    agreed quantity and price are stored; the percentage follows from the
 *    line's own amount, so it stays true when that is changed by hand. A part
 *    that is no whole number of units is one unit at its amount.
 *  - Some of its goods were invoiced before (an advance): `alreadyInvoicedMinor`
 *    says how much of its discount in money that is. The price stays as agreed.
 */
export type LinePart = { partQuantityMicros: number | null; partUnitPriceMinor: number | null; alreadyInvoicedMinor: number };

/** Spread into an invoice line's input. */
export const linePartShape = {
  partQuantity: z.string().trim().max(40).optional().default(""),
  partUnitPrice: z.string().trim().max(40).optional().default(""),
  alreadyInvoiced: z.string().trim().max(40).optional().default(""),
};
export type LinePartInput = { partQuantity?: string; partUnitPrice?: string; alreadyInvoiced?: string };
export const NO_LINE_PART = { partQuantity: "", partUnitPrice: "", alreadyInvoiced: "" } as const;

const parsed = (parse: () => number) => {
  try {
    return parse();
  } catch {
    return 0;
  }
};

/** What a line stores of it; what can't be true (more invoiced before than its discount) is left out or cut. */
export function linePartOf(line: LinePartInput & { discountType?: string | null; discountValue?: string | null }, minorUnit: number): LinePart {
  const quantity = line.partQuantity ? parsed(() => parseQuantityToMicros(line.partQuantity!)) : 0;
  const price = line.partUnitPrice ? parsed(() => parseCurrencyAmountToMinor(line.partUnitPrice!, minorUnit)) : 0;
  const whole = quantity > 0 && price > 0;
  const already = line.alreadyInvoiced && line.discountType === "fixed" ? parsed(() => parseCurrencyAmountToMinor(line.alreadyInvoiced!, minorUnit)) : 0;
  return {
    partQuantityMicros: whole ? quantity : null,
    partUnitPriceMinor: whole ? price : null,
    alreadyInvoicedMinor: already ? Math.min(already, parsed(() => parseCurrencyAmountToMinor(line.discountValue || "0", minorUnit))) : 0,
  };
}

/** A stored line's part as form input. */
export function linePartInput(line: Partial<LinePart>, minorUnit: number): LinePartInput {
  return {
    ...(line.partQuantityMicros && line.partUnitPriceMinor ? { partQuantity: quantityMicrosToInput(line.partQuantityMicros), partUnitPrice: minorToInput(line.partUnitPriceMinor, minorUnit) } : {}),
    ...(line.alreadyInvoicedMinor ? { alreadyInvoiced: minorToInput(line.alreadyInvoicedMinor, minorUnit) } : {}),
  };
}

/** Amounts are rounded, on a discounted line twice: this far apart they are still the same percentage. */
const ROUNDING_MINOR = 2n;

/** What `partMinor` is of `agreedMinor`, in per cent, with as few decimals as say it: "30", "12.5", "36.36". */
function percentOf(partMinor: number, agreedMinor: number): string {
  for (const scale of [1, 10, 100]) {
    const units = roundMinorRatio(BigInt(partMinor) * BigInt(100 * scale), BigInt(agreedMinor));
    const difference = BigInt(units) * BigInt(agreedMinor) - BigInt(partMinor) * BigInt(100 * scale);
    if (units && (scale === 100 || (difference < 0n ? -difference : difference) <= ROUNDING_MINOR * BigInt(100 * scale))) return String(units / scale);
  }
  return "";
}

/** "30% of 5 at AED 2,750.00", "30% of AED 1,600.00"; "" for a line that is no part. */
export function linePartText(line: { quantityMicros: number; unitPriceMinor: number } & Partial<LinePart>, money: (minor: number) => string): string {
  const { partQuantityMicros: quantity, partUnitPriceMinor: price } = line;
  if (!quantity || !price || line.quantityMicros <= 0) return "";
  const agreedMinor = multiplyMoneyByQuantity(price, quantity);
  if (agreedMinor <= 0) return "";
  const percent = percentOf(multiplyMoneyByQuantity(line.unitPriceMinor, line.quantityMicros), agreedMinor);
  return `${percent ? `${percent}%` : "Part"} of ${quantity === 10_000 ? "" : `${quantityMicrosToInput(quantity)} at `}${money(price)}`;
}

/** What the form says under a line that is still being typed: which part it is, and what of its discount was invoiced before. */
export function typedLinePartText(line: LinePartInput & { quantity?: string; unitPrice?: string; discountType?: string; discountValue?: string } | undefined, minorUnit: number, money: (minor: number) => string): string {
  if (!line?.partQuantity && !line?.alreadyInvoiced) return "";
  const part = linePartOf(line, minorUnit);
  const typed = { quantityMicros: parsed(() => parseQuantityToMicros(line.quantity ?? "")), unitPriceMinor: parsed(() => parseCurrencyAmountToMinor(line.unitPrice ?? "", minorUnit)) };
  return [linePartText({ ...typed, ...part }, money), part.alreadyInvoicedMinor ? `${money(part.alreadyInvoicedMinor)} already invoiced` : ""].filter(Boolean).join(", ");
}

/**
 * SQL: how many goods an invoice line is about, for deliveries and stock. A
 * part at one unit is about all whole pieces that were agreed (they come once,
 * whatever each invoice asks for), and of metres or hours about its share.
 */
export const goodsMicrosSql = (line: string) =>
  `CASE WHEN ${line}.part_quantity_micros IS NULL OR ${line}.unit_price_minor = ${line}.part_unit_price_minor THEN ${line}.quantity_micros
    WHEN ${line}.part_quantity_micros % 10000 = 0 THEN ${line}.part_quantity_micros
    ELSE MAX(1, CAST(ROUND(1.0 * ${line}.quantity_micros * ${line}.unit_price_minor / ${line}.part_unit_price_minor) AS INTEGER)) END`;

/** SQL: whether an invoice line is a part that names all its whole pieces (the middle case above): each part of them does. */
export const namesAllPiecesSql = (line: string) =>
  `COALESCE(${line}.unit_price_minor <> ${line}.part_unit_price_minor AND ${line}.part_quantity_micros % 10000 = 0, 0)`;

/** The columns `goodsWorth` reads of an invoice line (`line`) of the document `head`. */
export const goodsWorthSql = (line: string, head: string) => `${namesAllPiecesSql(line)} AS all_pieces, ${line}.quantity_micros AS line_micros, ${line}.unit_price_minor AS line_price, ${line}.part_quantity_micros AS part_micros, ${line}.part_unit_price_minor AS part_price, ${line}.already_invoiced_minor AS already_minor,
  CASE WHEN ${head}.amounts_include_tax THEN ${line}.gross_amount_minor + ${line}.document_discount_gross_minor ELSE ${line}.net_amount_minor + ${line}.document_discount_net_minor END AS line_base`;
export type GoodsWorthRow = { all_pieces: number; line_micros: number; line_price: number; part_micros: number | null; part_price: number | null; already_minor: number; line_base: number };

/**
 * What a line's goods cost in all, of which the line asks `minor`: 30% of 5
 * pieces is still about 5 whole ones, and so is what is left after an advance.
 * Stock takes that; the other invoices bring the rest.
 */
export function goodsWorth(minor: number, line: GoodsWorthRow): number {
  const [whole, asked] = line.all_pieces ? [BigInt(line.part_micros!) * BigInt(line.part_price!), BigInt(line.line_micros) * BigInt(line.line_price)]
    : [BigInt(line.line_base) + BigInt(line.already_minor), BigInt(line.line_base)];
  if (whole === asked) return minor;
  return asked > 0n ? roundMinorRatio(BigInt(minor) * whole, asked) : line.already_minor;
}

/**
 * How many of the same goods the invoices of one order, quote or pro forma are
 * about together: the parts of the same pieces count once. `micros`:
 * `goodsMicrosSql`; `allPieces`: `namesAllPiecesSql`; `agreedMicros`: what the
 * agreement has of them. Beyond that only pieces invoiced as such count.
 */
export function goodsTogether(lines: readonly { invoiceId: string; micros: number; allPieces: number | boolean }[], agreedMicros: number): number {
  const sum = (rows: typeof lines) => rows.reduce((total, row) => total + row.micros, 0);
  const pieces = sum(lines.filter((line) => !line.allPieces));
  const parts = Math.max(0, ...[...Map.groupBy(lines.filter((line) => line.allPieces), (line) => line.invoiceId).values()].map(sum));
  return Math.max(pieces, parts, Math.min(pieces + parts, agreedMicros));
}
