import { addMinor, calculateDiscount, multiplyMoneyByQuantity } from "./money";
import { NO_DOCUMENT_DISCOUNT, priceDocumentLines, type DiscountType, type DocumentDiscount } from "./document-pricing";

/**
 * What a credit or debit note takes off when it takes everything that is left.
 *
 * Two halves of an invoice, each rounded for itself, can come to a fil more or
 * less than the whole: INV-00061 over 1,110.01 is 555.02 and 554.99. So the
 * last note is not calculated from its lines alone: for each VAT rate it gets
 * the invoice less its earlier notes, and invoice and notes end at zero. No
 * note takes more VAT than is left at a rate, so there always is a rest.
 *
 * Pure, so the server and the totals in the form come to the same figures.
 */

/** Lines as the form and the database agree on them, in any order. */
export type AmountLine = { quantityMicros: number; unitPriceMinor: number; discountType?: string | null; discountValue?: string | null; taxCodeId: string | null };

export const amountLineKey = (line: AmountLine) =>
  [line.taxCodeId ?? "", line.quantityMicros, line.unitPriceMinor, ...((line.discountType || "none") === "none" ? ["none"] : [line.discountType, line.discountValue || "0"])].join("|");

/** What decides the amounts of a note: the same key means the same lines at the same prices. */
export function amountsKey(lines: readonly AmountLine[], options: { amountsIncludeTax: boolean; discount: DocumentDiscount }) {
  return JSON.stringify([options.amountsIncludeTax, options.discount.type, options.discount.type === "none" ? "0" : options.discount.value, lines.map(amountLineKey).sort()]);
}

export type VatAmounts = { netMinor: number; taxMinor: number };

/** Amounts per VAT rate (`PricingLine.groupKey`) that are known already: `key` says for which lines. */
export type KnownAmounts = {
  key: string;
  rates: Record<string, VatAmounts>;
  /** What is left of an invoice, and how many lines rounded on the way there. */
  rest?: { lineCount: number };
};

type Amounts = {
  netAmountMinor: number; taxAmountMinor: number; grossAmountMinor: number;
  documentDiscountNetMinor: number; documentDiscountTaxMinor: number; documentDiscountGrossMinor: number;
};
type LineRate = { groupKey: string; selfAssessed: boolean };

function sumByRate(lines: readonly Amounts[], rateOf: (index: number) => LineRate) {
  const sums: Record<string, VatAmounts> = {};
  lines.forEach((line, index) => {
    const sum = (sums[rateOf(index).groupKey] ??= { netMinor: 0, taxMinor: 0 });
    sum.netMinor += line.netAmountMinor;
    sum.taxMinor += line.taxAmountMinor;
  });
  return sums;
}

const NOTHING: VatAmounts = { netMinor: 0, taxMinor: 0 };
const pricedWithTax = (key: string, inclusive: boolean) => inclusive && !key.endsWith("|self");
/** What the lines themselves add up to: including VAT when their prices do. */
const ownAmount = (key: string, rate: VatAmounts, inclusive: boolean) => rate.netMinor + (pricedWithTax(key, inclusive) ? rate.taxMinor : 0);
/** How many fils rounding can take those from what is left; without a discount on the total they add up exactly. */
const ownSlack = (lineCount: number, discounted: boolean) => (discounted ? lineCount + 2 : 0);

/** Whether nothing but rounding lies between the lines and what is left. The VAT carries what every earlier note rounded. */
function onlyRounding(sums: Record<string, VatAmounts>, rates: Record<string, VatAmounts>, lineCount: number, earlierLines: number, inclusive: boolean, discounted: boolean) {
  return [...new Set([...Object.keys(sums), ...Object.keys(rates)])].every((key) => {
    const [sum, left] = [sums[key] ?? NOTHING, rates[key] ?? NOTHING];
    return Math.abs(ownAmount(key, sum, inclusive) - ownAmount(key, left, inclusive)) <= ownSlack(lineCount, discounted)
      && Math.abs(sum.taxMinor - left.taxMinor) <= lineCount + earlierLines + 2;
  });
}

/** What a note takes at one VAT rate: all of it when its own amounts say so, otherwise never more VAT than is left. */
function withinRest(key: string, sum: VatAmounts, left: VatAmounts, inclusive: boolean, slack: number): VatAmounts {
  const own = ownAmount(key, sum, inclusive);
  const over = own - ownAmount(key, left, inclusive);
  if (over > slack) return sum;
  if (over >= 0) return left;
  const taxMinor = Math.min(sum.taxMinor, left.taxMinor);
  if (!pricedWithTax(key, inclusive)) return { netMinor: sum.netMinor, taxMinor };
  const netMinor = Math.min(own - taxMinor, left.netMinor);
  return { netMinor, taxMinor: own - netMinor };
}

const owed = (rates: Record<string, VatAmounts>) => Object.entries(rates).reduce((sum, [key, rate]) => sum + rate.netMinor + (key.endsWith("|self") ? 0 : rate.taxMinor), 0);

/** Puts a difference on the largest lines first; none goes below zero. */
function spread(lines: { amounts: Amounts; rate: LineRate }[], difference: number, field: "Net" | "Tax", discounted: boolean) {
  let left = difference;
  for (const { amounts, rate } of lines) {
    if (left === 0) return;
    const amount = field === "Net" ? "netAmountMinor" : "taxAmountMinor";
    const change = Math.max(left, -amounts[amount]);
    amounts[amount] += change;
    // The line itself stays as typed: what changes is what the discount on the total took off it.
    if (discounted) amounts[`documentDiscount${field}Minor`] -= change;
    if (field === "Net" || !rate.selfAssessed) {
      amounts.grossAmountMinor += change;
      if (discounted) amounts.documentDiscountGrossMinor -= change;
    }
    left -= change;
  }
}

/**
 * Gives priced lines the amounts per VAT rate that are known for them. Changes
 * the lines, and returns whether it did; a note for the rest that is no such
 * note (`known.key`, but more than rounding apart) stays as it is.
 */
export function applyKnownAmounts(
  lines: Amounts[],
  rateOf: (index: number) => LineRate,
  note: { key: string; amountsIncludeTax: boolean; discounted: boolean },
  known: KnownAmounts,
): boolean {
  const sums = sumByRate(lines, rateOf);
  const give = (key: string, target: VatAmounts) => {
    // The same line takes up both differences, so its own amount stays.
    const own = lines.flatMap((amounts, index) => (rateOf(index).groupKey === key ? [{ amounts, rate: rateOf(index) }] : []))
      .sort((a, b) => b.amounts.grossAmountMinor - a.amounts.grossAmountMinor);
    const sum = sums[key] ?? NOTHING;
    spread(own, target.netMinor - sum.netMinor, "Net", note.discounted);
    spread(own, target.taxMinor - sum.taxMinor, "Tax", note.discounted);
  };
  const all = () => {
    for (const [key, rate] of Object.entries(known.rates)) give(key, rate);
    return true;
  };
  const same = note.key === known.key;
  // A posted note keeps the amounts it was posted with.
  if (!known.rest) return same && all();
  const { amountsIncludeTax: inclusive, discounted } = note;
  const rounding = onlyRounding(sums, known.rates, lines.length, known.rest.lineCount, inclusive, discounted);
  if (rounding && (same || owed(sums) > owed(known.rates))) return all();
  if (same) return false;
  // Another note: at each rate it can take everything, or a part.
  let changed = false;
  for (const [key, sum] of Object.entries(sums)) {
    const left = known.rates[key];
    if (!left) continue;
    const target = withinRest(key, sum, left, inclusive, ownSlack(lines.length, discounted));
    if (target.netMinor === sum.netMinor && target.taxMinor === sum.taxMinor) continue;
    give(key, target);
    changed = true;
  }
  return changed;
}

export type RestSourceLine = AmountLine & LineRate & {
  /** The invoice line it comes from. */
  id?: string;
  itemId: string | null;
  description: string;
  descriptionRich?: string | null;
  accountId: string;
  taxCodeId: string;
  projectId: string | null;
  rateBasisPoints: number;
  netAmountMinor: number;
  taxAmountMinor: number;
  grossAmountMinor: number;
};
export type RestSource = {
  amountsIncludeTax: boolean;
  discount: DocumentDiscount;
  /** The discount on the total, in the document's own terms (before or including VAT). */
  discountMinor: number;
  lines: RestSourceLine[];
};
export type NoteRest = { lines: RestSourceLine[]; discount: DocumentDiscount; known: KnownAmounts };

const baseOf = (line: RestSourceLine, minorUnit: number) => {
  const total = multiplyMoneyByQuantity(line.unitPriceMinor, line.quantityMicros);
  return total - calculateDiscount(total, (line.discountType || "none") as DiscountType, line.discountValue || "0", minorUnit);
};
const words = (text: string) => text.trim().replace(/\s+/g, " ").toLowerCase();
const sameGoods = (a: RestSourceLine, b: RestSourceLine) => a.taxCodeId === b.taxCodeId && ((a.itemId !== null && a.itemId === b.itemId) || words(a.description) === words(b.description));
const samePrice = (a: RestSourceLine, b: RestSourceLine) =>
  a.unitPriceMinor === b.unitPriceMinor && (a.discountType || "none") === (b.discountType || "none") && ((a.discountType || "none") === "none" || Number(a.discountValue) === Number(b.discountValue));
const ONE = 10_000;
const asAmount = (line: RestSourceLine, amountMinor: number): RestSourceLine => ({ ...line, quantityMicros: ONE, unitPriceMinor: amountMinor, discountType: "none", discountValue: "0" });

/** Each invoice line less what earlier notes took off it, or null when that can't be told. */
function linesLeft(invoice: RestSource, notes: readonly RestSource[], discounted: boolean, minorUnit: number): RestSourceLine[] | null {
  const left = invoice.lines.map((line) => ({ line, quantityMicros: line.quantityMicros, baseMinor: baseOf(line, minorUnit), byAmount: false }));
  for (const note of notes) {
    if (note.amountsIncludeTax !== invoice.amountsIncludeTax) return null;
    for (const line of note.lines) {
      const baseMinor = baseOf(line, minorUnit);
      const same = left.filter((entry) => sameGoods(entry.line, line));
      const entry = same.find((candidate) => !candidate.byAmount && samePrice(candidate.line, line) && candidate.quantityMicros >= line.quantityMicros)
        ?? same.find((candidate) => candidate.baseMinor >= baseMinor && candidate.baseMinor > 0);
      if (!entry) {
        if (baseMinor === 0) continue;
        return null;
      }
      const inPieces = !entry.byAmount && samePrice(entry.line, line) && entry.quantityMicros >= line.quantityMicros;
      if (inPieces) entry.quantityMicros -= line.quantityMicros;
      // Part of a line with a discount in money, or another price: only the amount can be told.
      if (!inPieces || (entry.line.discountType === "fixed" && entry.quantityMicros > 0)) entry.byAmount = true;
      entry.baseMinor -= baseMinor;
    }
  }
  return left.flatMap(({ line, quantityMicros, baseMinor, byAmount }) => {
    if (!byAmount && quantityMicros === 0) return [];
    if (byAmount) return baseMinor > 0 ? [asAmount(line, baseMinor)] : [];
    const rest = { ...line, quantityMicros };
    // Half a piece can round up twice; a discount on the total takes that up, otherwise the amount is what counts.
    return discounted || baseOf(rest, minorUnit) === baseMinor ? [rest] : baseMinor > 0 ? [asAmount(line, baseMinor)] : [];
  });
}

/** The discount on the total that is left: the same percentage, or the amount earlier notes left of it. Null when they took more. */
function discountLeft(invoice: RestSource, notes: readonly RestSource[], minorUnit: number): DocumentDiscount | null {
  const { type, value } = invoice.discount;
  if (type === "percentage" && notes.every((note) => note.discount.type === type && Number(note.discount.value) === Number(value))) return invoice.discount;
  const leftMinor = invoice.discountMinor - notes.reduce((sum, note) => sum + note.discountMinor, 0);
  if (leftMinor < 0) return null;
  return leftMinor === 0 ? NO_DOCUMENT_DISCOUNT : { type: "fixed", value: (leftMinor / 10 ** minorUnit).toFixed(minorUnit) };
}

/** One line for each of `keyOf`, over what is left there; null when notes took more than there was. */
function linesByRate(invoice: RestSource, notes: readonly RestSource[], keyOf: (line: RestSourceLine) => string, name: string): RestSourceLine[] | null {
  const sums = new Map<string, { line: RestSourceLine; largest: number; amountMinor: number }>();
  const amountOf = (line: RestSourceLine) => (invoice.amountsIncludeTax && !line.selfAssessed ? line.grossAmountMinor : line.netAmountMinor);
  for (const line of invoice.lines) {
    const amount = amountOf(line);
    const sum = sums.get(keyOf(line)) ?? { line, largest: amount, amountMinor: 0 };
    sum.amountMinor += amount;
    if (amount > sum.largest) Object.assign(sum, { line, largest: amount });
    sums.set(keyOf(line), sum);
  }
  for (const line of notes.flatMap((note) => note.lines)) {
    if (amountOf(line) === 0) continue;
    const sum = sums.get(keyOf(line));
    if (!sum) return null;
    sum.amountMinor -= amountOf(line);
  }
  if ([...sums.values()].some((sum) => sum.amountMinor < 0)) return null;
  return [...sums.values()].filter((sum) => sum.amountMinor > 0).map(({ line, amountMinor }) => ({ ...asAmount(line, amountMinor), itemId: null, description: name, descriptionRich: null }));
}

/**
 * What is left of an invoice after its notes: the lines a note for the rest
 * starts with, and its amounts per VAT rate. Null when nothing is left, or when
 * notes took more off a VAT rate than the invoice has there.
 */
export function restOfInvoice(invoice: RestSource, notes: readonly RestSource[], options: { calculationVersion: number; minorUnit: number; name: string }): NoteRest | null {
  const { minorUnit } = options;
  const rates: Record<string, VatAmounts> = {};
  const add = (line: RestSourceLine, sign: 1 | -1) => {
    const rate = (rates[line.groupKey] ??= { netMinor: 0, taxMinor: 0 });
    rate.netMinor += sign * line.netAmountMinor;
    rate.taxMinor += sign * line.taxAmountMinor;
  };
  invoice.lines.forEach((line) => add(line, 1));
  notes.forEach((note) => note.lines.forEach((line) => add(line, -1)));
  const left = Object.values(rates);
  if (left.some((rate) => rate.netMinor < 0 || rate.taxMinor < 0) || left.every((rate) => rate.netMinor === 0 && rate.taxMinor === 0)) return null;

  const discount = discountLeft(invoice, notes, minorUnit);
  const attempts: (() => { lines: RestSourceLine[] | null; discount: DocumentDiscount })[] = [
    ...(discount ? [() => ({ lines: linesLeft(invoice, notes, discount.type !== "none", minorUnit), discount })] : []),
    ...[
      (line: RestSourceLine) => [line.taxCodeId, line.accountId, line.projectId ?? ""].join("|"),
      (line: RestSourceLine) => line.taxCodeId,
      (line: RestSourceLine) => line.groupKey,
    ].map((keyOf) => () => ({ lines: linesByRate(invoice, notes, keyOf, options.name), discount: NO_DOCUMENT_DISCOUNT })),
  ];
  for (const attempt of attempts) {
    const { lines, discount: taken } = attempt();
    if (!lines) continue;
    // A fil of VAT alone can be left at a rate (the invoice was changed since): a line without a price carries it.
    const bare = Object.entries(rates).filter(([key, rate]) => (rate.netMinor || rate.taxMinor) && !lines.some((line) => line.groupKey === key));
    if (bare.some(([, rate]) => rate.netMinor !== 0)) continue;
    for (const [key] of bare) lines.push({ ...asAmount(invoice.lines.find((line) => line.groupKey === key)!, 0), itemId: null, description: options.name, descriptionRich: null });
    const priced = pricedLines(lines, { amountsIncludeTax: invoice.amountsIncludeTax, calculationVersion: options.calculationVersion, discount: taken, minorUnit });
    if (!priced) continue;
    const key = amountsKey(lines, { amountsIncludeTax: invoice.amountsIncludeTax, discount: taken });
    const known: KnownAmounts = { key, rates, rest: { lineCount: [invoice, ...notes].reduce((sum, source) => sum + source.lines.length, 0) } };
    if (applyKnownAmounts(priced, (index) => lines[index], { key, amountsIncludeTax: invoice.amountsIncludeTax, discounted: taken.type !== "none" }, known)) return { lines, discount: taken, known };
  }
  return null;
}

function pricedLines(lines: RestSourceLine[], options: Parameters<typeof priceDocumentLines>[1]): Amounts[] | null {
  const pricing = lines.map((line) => ({ baseMinor: baseOf(line, options.minorUnit), rateBasisPoints: line.rateBasisPoints, selfAssessed: line.selfAssessed, groupKey: line.groupKey }));
  // A fixed discount that is left can be more than the lines that are left.
  if (options.discount.type === "fixed" && Math.round(Number(options.discount.value) * 10 ** options.minorUnit) > addMinor(pricing.map((line) => line.baseMinor))) return null;
  return priceDocumentLines(pricing, options).lines;
}
