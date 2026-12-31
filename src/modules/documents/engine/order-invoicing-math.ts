/**
 * How much of a sales order its invoices cover, and the lines of the next
 * invoice. Pure (no database), so the server, the form and the tests
 * share one set of figures.
 *
 * An order is invoiced in parts by ordinary invoices (UAE e-invoicing
 * guidelines, appendix 5: each stage is a normal tax invoice and the last one
 * covers only the balance). The order tracks amounts, not lines: what counts
 * is each linked invoice's total, so its lines can be changed freely (one
 * line of 20,000, two of 10,000, other items…).
 *
 *  - Invoiced: the posted invoices, net of VAT. Only they complete the order.
 *  - In draft: invoices not posted yet (drafts, awaiting approval).
 *  - Remaining: the order less both, so a draft is never invoiced twice.
 *  - Extra work on a linked invoice counts towards the order like any line.
 */
import { addMinor, calculateDiscount, minorToInput, multiplyMoneyByQuantity, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { allocateByLargestRemainder } from "@/modules/accounting/calculations/category-vat";
import { ungroupNumber } from "@/lib/number-text";
import { priceDocumentLines, type DiscountType } from "@/modules/accounting/calculations/document-pricing";

export type InvoicingStatus = "not_invoiced" | "partly_invoiced" | "invoiced";

export const INVOICING_STATUSES: readonly InvoicingStatus[] = ["not_invoiced", "partly_invoiced", "invoiced"];

/**
 * Whether lists show an order's invoicing: only for orders in force (sales:
 * active, completed; purchases: issued, closed). Drafts, orders awaiting
 * approval, cancelled and superseded ones show "—".
 */
export function showsOrderInvoicing(orderStatus: string) {
  return orderStatus === "active" || orderStatus === "completed" || orderStatus === "issued" || orderStatus === "closed";
}

/** Quantities are stored to 4 decimals: 10,000 = one unit. */
const QUANTITY_UNIT = 10_000;
/** VAT rounding of new documents (per category), as the line calculator uses. */
const CALCULATION_VERSION = 2;

export type InvoiceForOrder = {
  id: string;
  /** Net of VAT, in the order's currency. */
  subtotalMinor: number;
  /** VAT, in the order's currency. */
  taxMinor: number;
  posted: boolean;
};

/** An amount split into its net, VAT and total (minor units). */
export type AmountBreakdown = { net: number; vat: number; total: number };

export type OrderInvoicing = {
  status: InvoicingStatus;
  /** The order net of VAT. */
  orderedMinor: number;
  /** Posted invoices, net of VAT. */
  invoicedMinor: number;
  /** Invoices not posted yet, net of VAT. */
  inDraftMinor: number;
  /** Left to invoice: the order less posted and draft invoices. */
  remainingMinor: number;
  /** Invoiced (posted and draft) beyond the order's amount. */
  aboveOrderMinor: number;
  invoiceCount: number;
  /** The same figures with VAT and totals, for the overview (status is decided on the net). */
  amounts: { ordered: AmountBreakdown; invoiced: AmountBreakdown; inDraft: AmountBreakdown; remaining: AmountBreakdown };
};

const breakdown = (net: number, vat: number): AmountBreakdown => ({ net, vat, total: net + vat });

/**
 * The order is covered when its posted invoices' net amounts reach the
 * order's net: VAT follows each invoice's lines (charged on top, or included
 * in the price), so invoices that cover the net also carry the order's VAT.
 * When prices include VAT the total is what was agreed: reaching it covers the
 * order too (each invoice rounds its own net), and what is left is the rest of it.
 */
export function computeOrderInvoicing(order: { subtotalMinor: number; taxMinor?: number; amountsIncludeTax?: boolean }, invoices: readonly InvoiceForOrder[]): OrderInvoicing {
  const posted = invoices.filter((invoice) => invoice.posted);
  const invoicedMinor = posted.reduce((sum, invoice) => sum + invoice.subtotalMinor, 0);
  const inDraftMinor = invoices.filter((invoice) => !invoice.posted).reduce((sum, invoice) => sum + invoice.subtotalMinor, 0);
  const orderTax = order.taxMinor ?? 0;
  const sumTax = (list: readonly InvoiceForOrder[]) => list.reduce((sum, invoice) => sum + invoice.taxMinor, 0);
  const orderTotal = order.subtotalMinor + orderTax;
  const covers = (net: number, tax: number) => net >= order.subtotalMinor || (Boolean(order.amountsIncludeTax) && net + tax >= orderTotal);
  const status: InvoicingStatus = posted.length === 0
    ? "not_invoiced"
    : covers(invoicedMinor, sumTax(posted)) ? "invoiced" : "partly_invoiced";
  const remainingMinor = covers(invoicedMinor + inDraftMinor, sumTax(invoices)) ? 0 : order.subtotalMinor - invoicedMinor - inDraftMinor;
  // VAT on what is left: the rest of the total when prices include it, else the order's VAT in proportion
  // (0 once nothing is left, whatever the invoices' VAT rounding).
  const remainingTax = remainingMinor <= 0 ? 0
    : order.amountsIncludeTax ? orderTotal - invoicedMinor - inDraftMinor - sumTax(invoices) - remainingMinor
    : order.subtotalMinor > 0 ? Math.round((orderTax * remainingMinor) / order.subtotalMinor) : 0;
  return {
    status,
    orderedMinor: order.subtotalMinor,
    invoicedMinor,
    inDraftMinor,
    remainingMinor,
    aboveOrderMinor: Math.max(0, invoicedMinor + inDraftMinor - order.subtotalMinor),
    invoiceCount: invoices.length,
    amounts: {
      ordered: breakdown(order.subtotalMinor, orderTax),
      invoiced: breakdown(invoicedMinor, sumTax(posted)),
      inDraft: breakdown(inDraftMinor, sumTax(invoices.filter((invoice) => !invoice.posted))),
      remaining: breakdown(remainingMinor, remainingTax),
    },
  };
}

/** Nothing is invoiced yet, or something is left: a quote can still be turned into an order or invoice. */
export const leavesSomethingToInvoice = ({ invoiceCount, amounts }: Pick<OrderInvoicing, "invoiceCount"> & { amounts: Pick<OrderInvoicing["amounts"], "remaining"> }) =>
  invoiceCount === 0 || amounts.remaining.net > 0;

export type OrderLineForInvoicing = {
  id: string;
  quantityMicros: number;
  unitPriceMinor: number;
  discountType: DiscountType;
  /** The line discount as entered ("10" for 10% or an amount). */
  discountValue: string;
  rateBasisPoints: number;
  /** Reverse charge on a purchase: the VAT is accounted by the buyer, not added to the total. */
  selfAssessed?: boolean;
  /** VAT category and rate: lines of one group share their VAT rounding. */
  vatGroupKey: string;
  /** What finds the line on other documents (`lineMatchKey`): lines with one key share what is left. */
  matchKey?: string;
};

export type OrderInvoiceMode = "remaining" | "percentage" | "amount";

export type PlannedInvoiceLine = {
  orderLineId: string;
  quantityMicros: number;
  unitPriceMinor: number;
  /** The line discount for this part, as entered: a percentage unchanged, a fixed amount scaled. */
  discountValue: string;
  /** It is a part of the ordered line, and says so (line-part.ts): what was ordered, at which price. */
  part?: AgreedPart;
};
type AgreedPart = { quantityMicros: number; unitPriceMinor: number };

export type OrderInvoicePlan = {
  lines: PlannedInvoiceLine[];
  /** The discount on the total for this part: a percentage unchanged, a fixed amount scaled. */
  documentDiscount: { type: DiscountType; value: string };
  /** What the invoice comes to (net and with VAT). */
  subtotalMinor: number;
  totalMinor: number;
};

/** Parses "40" / "12.5" (percent) or "5,000.00" (amount) as a positive number; null when it is not one. */
export function parsePositiveNumber(value: string): number | null {
  const text = ungroupNumber(value);
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function parseMinor(value: string, minorUnit: number) {
  const number = Number(String(value ?? "").trim());
  return Number.isFinite(number) && number > 0 ? Math.round(number * 10 ** minorUnit) : 0;
}

/** A line's amount before the discount on the total: price × quantity less its own discount (as the line calculator does). */
export function lineBaseMinor(quantityMicros: number, unitPriceMinor: number, discountType: DiscountType, discountValue: string, minorUnit: number) {
  const amount = multiplyMoneyByQuantity(unitPriceMinor, quantityMicros);
  return amount - calculateDiscount(amount, discountType, discountType === "none" ? "0" : discountValue || "0", minorUnit);
}

/** A line reduced to what matches it across documents: the item, else its description; and its amount before the discount on the total. */
export type MatchedLine = { key: string; baseMinor: number };

/** The key that matches an invoice line to an order line: the item when there is one, else the description (case and spacing ignored). */
export function lineMatchKey(itemId: string | null | undefined, description: string | null | undefined) {
  return itemId ? `item:${itemId}` : `text:${String(description ?? "").trim().toLowerCase().replace(/\s+/g, " ")}`;
}

/**
 * What is left on each order line once the invoices' lines are matched to it
 * (by item, else description; several order lines with one key are filled in
 * order). Null when the invoices cannot be read line by line: a line that is
 * on no order line (renamed, another item, extra work) or more of a line than
 * was ordered. The caller then shares an invoice over all lines evenly.
 */
export function orderLinesLeft(orderLines: readonly MatchedLine[], invoiceLines: readonly MatchedLine[]): number[] | null {
  const invoiced = new Map<string, number>();
  for (const line of invoiceLines) invoiced.set(line.key, (invoiced.get(line.key) ?? 0) + line.baseMinor);
  const orderKeys = new Set(orderLines.map((line) => line.key));
  for (const [key, amount] of invoiced) if (amount !== 0 && !orderKeys.has(key)) return null;
  const left = orderLines.map((line) => {
    const available = invoiced.get(line.key) ?? 0;
    const used = Math.min(Math.max(0, line.baseMinor), Math.max(0, available));
    invoiced.set(line.key, available - used);
    return Math.max(0, line.baseMinor) - used;
  });
  for (const amount of invoiced.values()) if (amount > 0) return null;
  return left;
}

type PricedChoice = { quantityMicros: number; unitPriceMinor: number; discountValue: string; part?: AgreedPart };

type PlanOptions = {
  minorUnit: number;
  amountsIncludeTax: boolean;
  documentDiscount: { type: DiscountType; value: string };
  /** What is left on each order line (from `orderLinesLeft`), when the invoices so far can be read line by line. */
  leftPerLine?: readonly number[] | null;
  /** An invoice so far says that its lines are parts: then the last one does too. */
  inParts?: boolean;
};

const baseOfLine = (line: OrderLineForInvoicing, minorUnit: number) => lineBaseMinor(line.quantityMicros, line.unitPriceMinor, line.discountType, line.discountValue, minorUnit);
const baseOfChoice = (line: Pick<OrderLineForInvoicing, "discountType">, choice: PricedChoice & { discountType?: DiscountType }, minorUnit: number) =>
  lineBaseMinor(choice.quantityMicros, choice.unitPriceMinor, choice.discountType ?? line.discountType, choice.discountValue, minorUnit);

/** What an invoice of these lines comes to; null when the discount on the total doesn't fit them. */
function plannedTotals(planned: readonly { line: OrderLineForInvoicing; choice: PricedChoice & { discountType?: DiscountType } }[], discount: PlanOptions["documentDiscount"], options: PlanOptions) {
  const pricing = planned.map(({ line, choice }) => ({
    baseMinor: baseOfChoice(line, choice, options.minorUnit),
    rateBasisPoints: line.rateBasisPoints,
    selfAssessed: Boolean(line.selfAssessed),
    groupKey: line.vatGroupKey,
  }));
  try {
    return priceDocumentLines(pricing, { amountsIncludeTax: options.amountsIncludeTax, calculationVersion: CALCULATION_VERSION, discount, minorUnit: options.minorUnit });
  } catch {
    return null;
  }
}

/**
 * An ordered line for `targetMinor` of its amount. All of it: as it was
 * ordered. A whole number of units at the ordered price: those. Any other
 * part: one unit at its amount, so nobody reads a price or a quantity that was
 * never agreed; the line says which part it is ("30% of 5 at AED 2,750.00").
 * Null for no amount.
 */
function priceLine(line: OrderLineForInvoicing, targetMinor: number, minorUnit: number, inParts: boolean): PricedChoice | null {
  const baseMinor = baseOfLine(line, minorUnit);
  if (targetMinor === baseMinor) return { quantityMicros: line.quantityMicros, unitPriceMinor: line.unitPriceMinor, discountValue: line.discountValue };
  if (targetMinor <= 0) return null;
  const part = { quantityMicros: line.quantityMicros, unitPriceMinor: line.unitPriceMinor };
  const fixedMinor = line.discountType === "fixed" ? parseMinor(line.discountValue, minorUnit) : 0;
  const discountMinor = baseMinor > 0 ? roundMinorRatio(BigInt(fixedMinor) * BigInt(targetMinor), BigInt(baseMinor)) : fixedMinor;
  const discountValue = line.discountType === "fixed" ? minorToInput(discountMinor, minorUnit) : line.discountValue;

  const units = baseMinor > 0 ? roundMinorRatio(BigInt(line.quantityMicros) * BigInt(targetMinor), BigInt(baseMinor)) : 0;
  const inUnits = { quantityMicros: units, unitPriceMinor: line.unitPriceMinor, discountValue };
  if (units >= QUANTITY_UNIT && units % QUANTITY_UNIT === 0 && baseOfChoice(line, inUnits, minorUnit) === targetMinor) return inParts ? { ...inUnits, part } : inUnits;

  // One unit reaches every amount: a percentage discount only moves the price a few fils from the quotient.
  const keptBasisPoints = line.discountType === "percentage" ? 10_000 - Math.round(Number(line.discountValue || "0") * 100) : 10_000;
  const guess = line.discountType === "fixed" ? targetMinor + discountMinor : keptBasisPoints > 0 ? roundMinorRatio(BigInt(targetMinor) * 10_000n, BigInt(keptBasisPoints)) : targetMinor;
  for (const delta of [0, -1, 1, -2, 2, -3, 3]) {
    const choice = { quantityMicros: QUANTITY_UNIT, unitPriceMinor: guess + delta, discountValue, part };
    if (choice.unitPriceMinor >= 0 && baseOfChoice(line, choice, minorUnit) === targetMinor) return choice;
  }
  return { quantityMicros: QUANTITY_UNIT, unitPriceMinor: guess, discountValue, part };
}

/**
 * The lines of the next invoice for an order, worked out so the invoice
 * comes to the target exactly (to the fil) whenever its lines can: net of
 * VAT, or with VAT when `amountIncludesVat`. The amount is shared over what
 * is left on each line when that is known (`leftPerLine`: after a variation,
 * the rest is the new line), else every line takes the same share.
 *  - remaining: what is left of the order (net; with VAT when its prices include it, so the parts add up to its total);
 *  - percentage: that share of the whole order (net);
 *  - amount: the amount, net or with VAT.
 * How a part of a line looks: `priceLine`.
 * Percentage discounts and tax codes stay as ordered; fixed discounts scale.
 */
export function planOrderInvoice(
  orderLines: readonly OrderLineForInvoicing[],
  order: { subtotalMinor: number; totalMinor: number },
  invoicing: OrderInvoicing,
  choice: { mode: OrderInvoiceMode; percentage?: number; amountMinor?: number; amountIncludesVat?: boolean },
  options: PlanOptions,
): OrderInvoicePlan {
  let targetMinor: number;
  let withVat = false;
  if (choice.mode === "remaining") {
    if (!(invoicing.remainingMinor > 0)) throw new OrderInvoicingError("Nothing is left to invoice.");
    withVat = options.amountsIncludeTax;
    targetMinor = withVat ? invoicing.amounts.remaining.total : invoicing.remainingMinor;
  } else if (choice.mode === "percentage") {
    const percentage = choice.percentage ?? 0;
    if (!(percentage > 0 && percentage <= 100)) throw new OrderInvoicingError("Enter a percentage between 0 and 100.");
    targetMinor = Math.round((order.subtotalMinor * percentage) / 100);
    // 50% and then 50%: the last part is the rest, whatever the first one rounded.
    if (invoicing.invoiceCount > 0 && invoicing.remainingMinor > 0 && Math.abs(targetMinor - invoicing.remainingMinor) <= invoicing.invoiceCount) {
      withVat = options.amountsIncludeTax;
      targetMinor = withVat ? invoicing.amounts.remaining.total : invoicing.remainingMinor;
    }
  } else {
    const amount = choice.amountMinor ?? 0;
    if (!(amount > 0)) throw new OrderInvoicingError("Enter an amount above zero.");
    targetMinor = amount;
    withVat = Boolean(choice.amountIncludesVat);
  }
  const measureOfOrder = withVat ? order.totalMinor : order.subtotalMinor;
  if (!(measureOfOrder > 0)) {
    if (choice.mode !== "percentage") throw new OrderInvoicingError("This order has no amount to take a part of.");
  }
  const share = measureOfOrder > 0 ? targetMinor / measureOfOrder : (choice.percentage ?? 0) / 100;

  const { minorUnit } = options;
  const bases = orderLines.map((line) => baseOfLine(line, minorUnit));
  const baseTotal = bases.reduce((sum, base) => sum + base, 0);
  const documentDiscount = options.documentDiscount.type === "fixed"
    ? { type: "fixed" as const, value: minorToInput(Math.round(parseMinor(options.documentDiscount.value, minorUnit) * share), minorUnit) }
    : options.documentDiscount;

  // Shared over what is left on each line when that is known and covers the invoice
  // (extra work added to an order is invoiced on its own line); else over the whole lines.
  const left = options.leftPerLine && options.leftPerLine.length === orderLines.length ? options.leftPerLine : null;
  const leftTotal = left ? left.reduce((sum, amount) => sum + amount, 0) : 0;

  const build = (baseTarget: number) => {
    const byLeft = left !== null && leftTotal > 0 && baseTarget <= leftTotal;
    const weights = byLeft ? left : bases;
    const weightTotal = byLeft ? leftTotal : baseTotal;
    const targets = weightTotal > 0
      ? allocateByLargestRemainder(baseTarget, weights.map((weight) => BigInt(Math.max(0, weight)) * BigInt(Math.max(0, baseTarget))), BigInt(weightTotal)).map(Number)
      : bases.map(() => 0);
    const planned: { line: OrderLineForInvoicing; choice: PricedChoice }[] = [];
    orderLines.forEach((line, index) => {
      // A line already invoiced in full is left off.
      if (byLeft && !(weights[index] > 0) && bases[index] > 0) return;
      const priced = priceLine(line, targets[index], minorUnit, choice.mode !== "remaining" || Boolean(options.inParts));
      if (priced) planned.push({ line, choice: priced });
    });
    if (planned.length === 0) return null;
    const totals = plannedTotals(planned, documentDiscount, options);
    if (!totals) return null;
    return { lines: planned.map(({ line, choice }) => ({ orderLineId: line.id, ...choice })), documentDiscount, subtotalMinor: totals.subtotalMinor, totalMinor: totals.totalMinor };
  };

  // The lines' total before the discount on the total that gives the target:
  // start from the share and look a few fils either side for an exact match.
  const first = Math.round(baseTotal * share);
  let closest: OrderInvoicePlan | null = null;
  for (const delta of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5]) {
    const candidate = first + delta;
    if (candidate < 0) continue;
    const plan = build(candidate);
    if (!plan) continue;
    const reached = withVat ? plan.totalMinor : plan.subtotalMinor;
    if (reached === targetMinor) return plan;
    if (!closest || Math.abs(reached - targetMinor) < Math.abs((withVat ? closest.totalMinor : closest.subtotalMinor) - targetMinor)) closest = plan;
  }
  if (!closest) throw new OrderInvoicingError(choice.mode === "remaining" ? "Nothing is left to invoice." : "The amount is too small to invoice.");
  return closest;
}

/** Goods received against an order line. */
export type ReceivedPart = { orderLineId: string; quantityMicros: number };

/** An invoice line for received goods; `part` is its place in the parts. */
export type PlannedReceivedLine = Omit<PlannedInvoiceLine, "part"> & { discountType: DiscountType; part: number; /** Of its discount in money: what an earlier invoice asked for already. */ alreadyInvoicedMinor?: number };

/**
 * One of the order's goods on an earlier invoice (`key`: the `lineMatchKey` of
 * its lines there): the quantity and amount of each line, in the order's price
 * terms, and how much of it the deliveries (receipts) on that same invoice
 * brought. `worthMinor` is what everything they brought comes to at the order's
 * prices, also goods that are not on the invoice because an advance covers them.
 */
export type EarlierGoods = {
  key: string;
  lines: readonly { quantityMicros: number; amountMinor: number; receivedMicros: number }[];
  worthMinor: number;
};

/** The part of an amount that belongs to `part` of `whole`. */
export function shareMinor(minor: number, part: number, whole: number) {
  return part > 0 && whole > 0 ? roundMinorRatio(BigInt(minor) * BigInt(part), BigInt(whole)) : 0;
}

/** How much of an invoiced line no delivery on its invoice brought: invoiced in advance. */
export const aheadMicros = (line: { quantityMicros: number; receivedMicros: number }) => Math.max(0, line.quantityMicros - line.receivedMicros);

type GoodsInvoiced = {
  invoicedMinor: number;
  /** Goods that came and are on an invoice, at the order's price. */
  receivedMinor: number;
  /** Invoiced before the goods came (an advance), less what later invoices already took off for it. */
  aheadMinor: number;
};

/**
 * What earlier invoices say about each of the order's lines. Goods received and
 * invoiced count at the order's price, so a price that changed on their invoice
 * is not an advance. Lines that are not on the order (freight) say nothing.
 */
export function goodsInvoiced(orderLines: readonly { key: string; quantityMicros: number; baseMinor: number }[], earlier: readonly EarlierGoods[]): Map<string, GoodsInvoiced> {
  const result = new Map<string, GoodsInvoiced>();
  for (const goods of earlier) {
    const same = orderLines.filter((line) => line.key === goods.key);
    if (!same.length) continue;
    const entry = result.get(goods.key) ?? { invoicedMinor: 0, receivedMinor: 0, aheadMinor: 0 };
    let billedMinor = 0;
    for (const line of goods.lines) {
      const ahead = aheadMicros(line);
      const aheadMinor = shareMinor(line.amountMinor, ahead, line.quantityMicros);
      // Goods invoiced ahead at a higher price cover no more than those goods. One unit at any price is
      // how a part of an order is invoiced that is no whole number of units (`priceLine`): all of it counts.
      // An item can be on the order at two prices, and the invoice doesn't say which: the higher one.
      const mostMinor = Math.max(...same.map((candidate) => shareMinor(candidate.baseMinor, ahead, candidate.quantityMicros)));
      entry.invoicedMinor += line.amountMinor;
      entry.aheadMinor += line.quantityMicros === QUANTITY_UNIT ? aheadMinor : Math.min(aheadMinor, mostMinor);
      billedMinor += shareMinor(line.amountMinor, line.quantityMicros - ahead, line.quantityMicros);
    }
    // Received goods invoiced below the order's price: an advance came off them.
    entry.aheadMinor -= Math.max(0, goods.worthMinor - billedMinor);
    entry.receivedMinor += goods.worthMinor;
    result.set(goods.key, entry);
  }
  for (const entry of result.values()) entry.aheadMinor = Math.max(0, entry.aheadMinor);
  return result;
}

/** A received line's quantity, price and discount; only a line's last invoice, or one after an advance, may have another kind of discount than the order. */
type ReceivedChoice = PricedChoice & { discountType: DiscountType };

/** The same quantity and price, and a discount in money that leaves the amount (a price too low for it is raised). */
function discountTo(choice: ReceivedChoice, targetMinor: number, minorUnit: number): ReceivedChoice {
  const unitPriceMinor = Math.max(choice.unitPriceMinor, Math.ceil((targetMinor * QUANTITY_UNIT) / choice.quantityMicros));
  const discountMinor = multiplyMoneyByQuantity(unitPriceMinor, choice.quantityMicros) - targetMinor;
  return { ...choice, unitPriceMinor, discountType: discountMinor > 0 ? "fixed" : "none", discountValue: minorToInput(discountMinor, minorUnit) };
}

/** The same quantity at the price nearest to `choice` that makes the amount; what the price can't make goes on a discount in money. */
function landLine(line: Pick<OrderLineForInvoicing, "discountType" | "discountValue">, choice: ReceivedChoice, targetMinor: number, minorUnit: number): ReceivedChoice {
  if (line.discountType !== "fixed") {
    for (const delta of [0, -1, 1, -2, 2, -3, 3]) {
      const priced = { ...choice, discountType: line.discountType, discountValue: line.discountValue, unitPriceMinor: choice.unitPriceMinor + delta };
      if (priced.unitPriceMinor >= 0 && baseOfChoice(line, priced, minorUnit) === targetMinor) return priced;
    }
  }
  return discountTo(choice, targetMinor, minorUnit);
}

/**
 * A price that already has its discounts, on a document with a percentage
 * discount on the total: the price before that one, so the line still comes to
 * the same amount. `addVat`: the rate to add, when only the document's prices
 * include VAT.
 */
export function priceBeforeDiscount(quantityMicros: number, unitPriceMinor: number, percentage: string, minorUnit: number, addVat = 0): ReceivedChoice {
  const none = { discountType: "none" as const, discountValue: "0" };
  const keptMillionths = 1_000_000 - Math.round(Number(percentage || "0") * 10_000);
  const kept = keptMillionths > 0 ? keptMillionths : 1_000_000;
  if ((kept === 1_000_000 && !addVat) || quantityMicros < 1) return { ...none, quantityMicros, unitPriceMinor };
  const amountMinor = roundMinorRatio(BigInt(multiplyMoneyByQuantity(unitPriceMinor, quantityMicros)) * BigInt(100 * (10_000 + addVat)), BigInt(kept));
  return landLine(none, { ...none, quantityMicros, unitPriceMinor: roundMinorRatio(BigInt(amountMinor) * BigInt(QUANTITY_UNIT), BigInt(quantityMicros)) }, amountMinor, minorUnit);
}

/**
 * The lines of an invoice for goods received on an order: always the received
 * quantity, at the ordered price, a percentage discount and the VAT unchanged,
 * fixed discounts scaled to the received share.
 *  - Goods invoiced in advance keep their price too: what is still open of that
 *    advance comes off the last goods of the order, in their discount, and the
 *    line knows how much it is (`alreadyInvoicedMinor`). `advanceMinor` is all
 *    of it (before the discount on the total). Goods that were received
 *    and invoiced at another price lower nothing.
 *  - The invoice that takes the last of the order lands on its amount to the
 *    fil, whatever the earlier ones rounded.
 */
export function planInvoiceForQuantities(
  orderLines: readonly OrderLineForInvoicing[],
  order: { subtotalMinor: number; totalMinor: number },
  invoicing: OrderInvoicing,
  parts: readonly ReceivedPart[],
  options: PlanOptions & { earlier: readonly EarlierGoods[] },
): { lines: PlannedReceivedLine[]; documentDiscount: PlanOptions["documentDiscount"]; advanceMinor: number; subtotalMinor: number } {
  const { minorUnit } = options;
  // Rounding can differ by a fil per invoice.
  const tolerance = invoicing.invoiceCount;
  const bases = orderLines.map((line) => baseOfLine(line, minorUnit));
  const baseTotal = addMinor(bases);
  const indexOf = new Map(orderLines.map((line, index) => [line.id, index]));
  // Lines with one key (an item at two prices) can't be told apart on the invoices: they share what is left.
  const keyOf = (line: OrderLineForInvoicing) => line.matchKey ?? line.id;
  const invoiced = goodsInvoiced(orderLines.map((line, index) => ({ key: keyOf(line), quantityMicros: line.quantityMicros, baseMinor: bases[index] })), options.earlier);
  const open = new Map<string, { started: boolean; leftMinor: number; toComeMinor: number; aheadMinor: number }>();
  orderLines.forEach((line, index) => {
    const before = invoiced.get(keyOf(line));
    const entry = open.get(keyOf(line)) ?? { started: Boolean(before), leftMinor: -(before?.invoicedMinor ?? 0), toComeMinor: -(before?.receivedMinor ?? 0), aheadMinor: before?.aheadMinor ?? 0 };
    open.set(keyOf(line), { ...entry, leftMinor: entry.leftMinor + bases[index], toComeMinor: entry.toComeMinor + bases[index] });
  });
  let advanceMinor = 0;

  const planned = parts.flatMap((part, index): { line: OrderLineForInvoicing; choice: ReceivedChoice; part: number; /** After an advance: what the goods come to without it. */ fullMinor?: number }[] => {
    const line = orderLines[indexOf.get(part.orderLineId)!];
    const goods = open.get(keyOf(line))!;
    const fixedMinor = line.discountType === "fixed" ? parseMinor(line.discountValue, minorUnit) : 0;
    const received: ReceivedChoice = {
      discountType: line.discountType,
      quantityMicros: part.quantityMicros,
      unitPriceMinor: line.unitPriceMinor,
      discountValue: fixedMinor && line.quantityMicros > 0 ? minorToInput(roundMinorRatio(BigInt(fixedMinor) * BigInt(part.quantityMicros), BigInt(line.quantityMicros)), minorUnit) : line.discountValue,
    };
    const fullMinor = baseOfChoice(line, received, minorUnit);
    // The advance comes off once the goods still to come are worth less than it, and never by more than itself.
    let targetMinor = Math.min(fullMinor, Math.max(0, fullMinor - goods.aheadMinor, goods.toComeMinor - goods.aheadMinor));
    const takenMinor = fullMinor - targetMinor;
    const roundingMinor = goods.leftMinor - targetMinor;
    // After an advance, fils that nothing on the order is left for are rounding.
    if (takenMinor > 0 && targetMinor <= tolerance && (goods.leftMinor <= 0 || invoicing.remainingMinor === 0)) targetMinor = 0;
    else if (goods.started && targetMinor > 0 && goods.leftMinor > 0 && Math.abs(roundingMinor) <= tolerance && roundingMinor < line.unitPriceMinor) targetMinor = goods.leftMinor;
    goods.toComeMinor -= fullMinor;
    goods.aheadMinor -= takenMinor;
    goods.leftMinor -= targetMinor;
    if (takenMinor > tolerance) advanceMinor += takenMinor;
    if (targetMinor === fullMinor) return [{ line, choice: received, part: index }];
    if (targetMinor === 0) return [];
    if (takenMinor > tolerance) return [{ line, choice: discountTo(received, targetMinor, minorUnit), part: index, fullMinor }];
    // Few fils: the ordered price as near as it goes.
    return [{ line, choice: landLine(line, received, targetMinor, minorUnit), part: index }];
  });
  const toLines = (list: typeof planned) => list.map(({ line, choice, part, fullMinor }): PlannedReceivedLine => ({
    orderLineId: line.id, quantityMicros: choice.quantityMicros, unitPriceMinor: choice.unitPriceMinor, discountType: choice.discountType, discountValue: choice.discountValue, part,
    ...(fullMinor === undefined ? {} : { alreadyInvoicedMinor: fullMinor - baseOfChoice(line, choice, minorUnit) }),
  }));
  if (parts.length && !planned.length) throw new OrderInvoicingError("These goods are already invoiced.");

  const discountMinor = options.documentDiscount.type === "fixed" ? parseMinor(options.documentDiscount.value, minorUnit) : 0;
  const plannedBase = addMinor(planned.map(({ line, choice }) => baseOfChoice(line, choice, minorUnit)));
  const scaledDiscountMinor = discountMinor && baseTotal > 0 ? roundMinorRatio(BigInt(discountMinor) * BigInt(plannedBase), BigInt(baseTotal)) : 0;
  const discountOf = (minor: number) => (discountMinor ? { type: "fixed" as const, value: minorToInput(minor, minorUnit) } : options.documentDiscount);
  const documentDiscount = discountOf(scaledDiscountMinor);

  // The rest of the order is reached before VAT, or with it when its prices include VAT.
  const rest = options.amountsIncludeTax ? invoicing.amounts.remaining.total : invoicing.remainingMinor;
  const measureOf = (totals: { subtotalMinor: number; totalMinor: number } | null) => (options.amountsIncludeTax ? totals?.totalMinor : totals?.subtotalMinor) ?? 0;
  const totals = plannedTotals(planned, documentDiscount, options);
  const subtotalMinor = totals?.subtotalMinor ?? 0;
  // Only fils apart: extra work on the earlier invoices is no reason to lower the goods.
  const nearlyRest = Math.abs(measureOf(totals) - rest) <= tolerance + 5;
  if (invoicing.invoiceCount > 0 && invoicing.remainingMinor > 0 && nearlyRest && [...open.values()].every((goods) => goods.leftMinor === 0)) {
    // The order's own "what is left" plan is exact; it is used when it bills the same quantities.
    const restPlan = planOrderInvoice(orderLines, order, invoicing, { mode: "remaining" }, options);
    const byLine = new Map(restPlan.lines.map((line) => [line.orderLineId, line]));
    const received = new Set(planned.map(({ line }) => line.id));
    const same = measureOf(restPlan) === rest
      && received.size === planned.length
      && restPlan.lines.every((line) => received.has(line.orderLineId) || line.unitPriceMinor === 0)
      && planned.every(({ line, choice, fullMinor }) => fullMinor === undefined && byLine.get(line.id)?.quantityMicros === choice.quantityMicros);
    if (same) return { lines: planned.map(({ line, part }) => ({ ...byLine.get(line.id)!, discountType: line.discountType, part })), documentDiscount: restPlan.documentDiscount, advanceMinor, subtotalMinor: restPlan.subtotalMinor };
    // Else the last fils go on the discount on the total, or on one line.
    const lands = (list: typeof planned, discount: PlanOptions["documentDiscount"]) => measureOf(plannedTotals(list, discount, options)) === rest;
    const at = planned.findIndex(({ line, choice }) => baseOfChoice(line, choice, minorUnit) > 5);
    for (const delta of [0, -1, 1, -2, 2, -3, 3, -4, 4, -5, 5]) {
      if (discountMinor && scaledDiscountMinor + delta >= 0 && lands(planned, discountOf(scaledDiscountMinor + delta))) return { lines: toLines(planned), documentDiscount: discountOf(scaledDiscountMinor + delta), advanceMinor, subtotalMinor: invoicing.remainingMinor };
      if (discountMinor || at < 0) continue;
      const list = delta === 0 ? planned : planned.map((entry, index) => (index === at ? { ...entry, choice: (entry.fullMinor === undefined ? landLine(entry.line, entry.choice, baseOfChoice(entry.line, entry.choice, minorUnit) + delta, minorUnit) : discountTo(entry.choice, baseOfChoice(entry.line, entry.choice, minorUnit) + delta, minorUnit)) } : entry));
      if (lands(list, documentDiscount)) return { lines: toLines(list), documentDiscount, advanceMinor, subtotalMinor: invoicing.remainingMinor };
    }
  }
  return { lines: toLines(planned), documentDiscount, advanceMinor, subtotalMinor };
}

/** A message the person can act on (shown as is, not as "could not convert"). */
export class OrderInvoicingError extends Error {}
