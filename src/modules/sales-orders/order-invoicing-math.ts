/**
 * How much of a sales order its invoices cover, and the lines of the next
 * invoice. Pure (no database), so the server, the convert dialog and the tests
 * share one set of figures.
 *
 * An order is invoiced in parts by ordinary invoices (UAE e-invoicing
 * guidelines, appendix 5: each stage is a normal tax invoice and the last one
 * covers only the balance). Each invoice line made from the order points at
 * the order line it invoices, so the order knows, line by line, the share
 * already invoiced.
 *
 *  - A line's invoiced share is the value of its linked invoice lines over the
 *    order line's value (net of VAT, before the discount on the total). A line
 *    with no value (a free item) is measured by quantity instead.
 *  - An invoice linked to the order with no line links (picked by hand on the
 *    invoice form, or made before v75) covers every line in proportion to its
 *    amount over the order's.
 *  - Invoice lines with no order line (extra or variation work) count towards
 *    the invoiced amount but never cover an order line.
 *  - The order is fully invoiced when no line has anything left (less than
 *    half a fil, or for a free line one ten-thousandth of its quantity).
 */
import { calculateDiscount, multiplyMoneyByQuantity } from "@/modules/accounting/calculations/money";
import { allocateByLargestRemainder } from "@/modules/accounting/calculations/category-vat";

export type InvoicingStatus = "not_invoiced" | "partly_invoiced" | "invoiced";

/** Quantities are stored to 4 decimals: 10,000 = one unit. */
const QUANTITY_UNIT = 10_000;

export type OrderLineForInvoicing = {
  id: string;
  quantityMicros: number;
  unitPriceMinor: number;
  discountType: "none" | "percentage" | "fixed";
  /** The line discount as entered ("10" for 10% or an amount). */
  discountValue: string;
  /** Net of VAT before the discount on the total: the line's value for tracking. */
  valueMinor: number;
  /** Net of VAT after the discount on the total. */
  netAmountMinor: number;
};

export type InvoiceForOrder = {
  id: string;
  /** Net of VAT, converted to the order's currency when the invoice is in another one. */
  subtotalMinor: number;
  /** `valueMinor`: net of VAT before the discount on the total. */
  lines: { orderLineId: string | null; quantityMicros: number; valueMinor: number }[];
};

export type OrderLineInvoicing = {
  lineId: string;
  /** Share of the line invoiced so far (1 = all of it; more when invoiced above the order). */
  invoicedShare: number;
  /** Share still to invoice (0–1). */
  remainingShare: number;
  remainingNetMinor: number;
};

export type OrderInvoicing = {
  status: InvoicingStatus;
  orderedMinor: number;
  invoicedMinor: number;
  remainingMinor: number;
  /** Invoiced beyond the order's amount (extra or variation work). */
  aboveOrderMinor: number;
  invoiceCount: number;
  lines: OrderLineInvoicing[];
};

export function computeOrderInvoicing(
  order: { subtotalMinor: number },
  orderLines: readonly OrderLineForInvoicing[],
  invoices: readonly InvoiceForOrder[],
): OrderInvoicing {
  const lineIds = new Set(orderLines.map((line) => line.id));
  const linkedValue = new Map<string, number>();
  const linkedQuantity = new Map<string, number>();
  let headerOnlyMinor = 0;
  let headerOnlyCount = 0;
  for (const invoice of invoices) {
    const linked = invoice.lines.filter((line) => line.orderLineId && lineIds.has(line.orderLineId));
    if (linked.length === 0) {
      headerOnlyMinor += invoice.subtotalMinor;
      headerOnlyCount += 1;
      continue;
    }
    for (const line of linked) {
      const id = line.orderLineId!;
      linkedValue.set(id, (linkedValue.get(id) ?? 0) + line.valueMinor);
      linkedQuantity.set(id, (linkedQuantity.get(id) ?? 0) + line.quantityMicros);
    }
  }
  // An order with no amount is covered by any invoice linked to it.
  const headerShare = headerOnlyCount === 0 ? 0 : order.subtotalMinor > 0 ? Math.max(0, headerOnlyMinor) / order.subtotalMinor : 1;

  const lines = orderLines.map((line): OrderLineInvoicing => {
    const byValue = line.valueMinor > 0;
    const own = byValue
      ? (linkedValue.get(line.id) ?? 0) / line.valueMinor
      : line.quantityMicros > 0 ? (linkedQuantity.get(line.id) ?? 0) / line.quantityMicros : 1;
    const invoicedShare = headerShare + own;
    let remainingShare = Math.max(0, 1 - invoicedShare);
    const left = byValue ? remainingShare * line.valueMinor : remainingShare * line.quantityMicros;
    if (left < (byValue ? 0.5 : 1)) remainingShare = 0;
    return { lineId: line.id, invoicedShare, remainingShare, remainingNetMinor: Math.round(remainingShare * line.netAmountMinor) };
  });

  const invoicedMinor = invoices.reduce((sum, invoice) => sum + invoice.subtotalMinor, 0);
  const remainingMinor = lines.reduce((sum, line) => sum + line.remainingNetMinor, 0);
  const status: InvoicingStatus = invoices.length === 0
    ? "not_invoiced"
    : lines.every((line) => line.remainingShare === 0) ? "invoiced" : "partly_invoiced";
  return {
    status,
    orderedMinor: order.subtotalMinor,
    invoicedMinor,
    remainingMinor,
    aboveOrderMinor: Math.max(0, invoicedMinor - order.subtotalMinor),
    invoiceCount: invoices.length,
    lines,
  };
}

export type OrderInvoiceMode = "remaining" | "percentage" | "amount";

export type PlannedInvoiceLine = {
  orderLineId: string;
  quantityMicros: number;
  unitPriceMinor: number;
  /** The line discount for this part, as entered: a percentage unchanged, a fixed amount scaled. */
  discountValue: string;
};

export type OrderInvoicePlan = {
  lines: PlannedInvoiceLine[];
  /** The order's fixed discount on the total, scaled to this part (minor units); null when it has none. */
  fixedDocumentDiscountMinor: number | null;
};

/** Parses "40" / "12.5" (percent) or "5,000.00" (amount) as a positive number; null when it is not one. */
export function parsePositiveNumber(value: string): number | null {
  const text = value.trim().replace(/,/g, "");
  if (!/^\d+(\.\d+)?$/.test(text)) return null;
  const number = Number(text);
  return Number.isFinite(number) && number > 0 ? number : null;
}

function formatMinor(minor: number, minorUnit: number) {
  if (minorUnit === 0) return String(minor);
  const scale = 10 ** minorUnit;
  return `${Math.floor(minor / scale)}.${String(minor % scale).padStart(minorUnit, "0")}`;
}

/** A line's amount before the discount on the total: price × quantity less its own discount (as the line calculator does). */
export function lineBaseMinor(quantityMicros: number, unitPriceMinor: number, discountType: OrderLineForInvoicing["discountType"], discountValue: string, minorUnit: number) {
  const amount = multiplyMoneyByQuantity(unitPriceMinor, quantityMicros);
  return amount - calculateDiscount(amount, discountType, discountType === "none" ? "0" : discountValue || "0", minorUnit);
}

type PricedChoice = { quantityMicros: number; unitPriceMinor: number; discountValue: string };

/**
 * Quantity and unit price that make `targetMinor` exactly: the quantity scaled
 * by `share` at the ordered price when that is exact, else the ordered
 * quantity at a scaled price, else one unit at that price; the nearest scaled
 * quantity when nothing is exact.
 */
function priceLine(line: OrderLineForInvoicing, share: number, targetMinor: number, minorUnit: number): PricedChoice | null {
  const fixedDiscountMinor = line.discountType === "fixed" ? Math.round(Number(line.discountValue || "0") * 10 ** minorUnit) : 0;
  const discountFor = (scale: number) => line.discountType === "fixed" ? formatMinor(Math.round(fixedDiscountMinor * scale), minorUnit) : line.discountValue;
  const baseOf = (choice: PricedChoice) => lineBaseMinor(choice.quantityMicros, choice.unitPriceMinor, line.discountType, choice.discountValue, minorUnit);

  const scaledQuantity = Math.round(line.quantityMicros * share);
  const byQuantity = { quantityMicros: scaledQuantity, unitPriceMinor: line.unitPriceMinor, discountValue: discountFor(share) };
  if (scaledQuantity >= 1 && baseOf(byQuantity) === targetMinor) return byQuantity;

  // Keep a quantity, find the unit price (a few candidates around the exact quotient cover rounding and percentage discounts).
  for (const quantityMicros of [line.quantityMicros, QUANTITY_UNIT]) {
    if (quantityMicros < 1) continue;
    const discountValue = discountFor(share);
    const discount = line.discountType === "percentage" ? Number(line.discountValue || "0") / 100 : 0;
    const amountTarget = line.discountType === "fixed" ? targetMinor + Math.round(fixedDiscountMinor * share) : discount < 1 ? targetMinor / (1 - discount) : targetMinor;
    const guess = Math.round((amountTarget * QUANTITY_UNIT) / quantityMicros);
    for (const delta of [0, -1, 1, -2, 2, -3, 3]) {
      const unitPriceMinor = guess + delta;
      if (unitPriceMinor < 0) continue;
      const choice = { quantityMicros, unitPriceMinor, discountValue };
      if (baseOf(choice) === targetMinor) return choice;
    }
  }
  return scaledQuantity >= 1 ? byQuantity : null;
}

/**
 * The lines of the next invoice for an order:
 *  - remaining: what is left of each line;
 *  - percentage: that share of every line (of the whole order, not of what is left);
 *  - amount: the share of every line that makes up the amount, net of VAT.
 * The amounts come out exact to the fil: each line's quantity is scaled when
 * that gives its exact share, else its unit price is. Percentage discounts and
 * tax codes stay as ordered; a fixed discount (line or total) is scaled.
 */
export function planOrderInvoice(
  orderLines: readonly OrderLineForInvoicing[],
  invoicing: OrderInvoicing,
  choice: { mode: OrderInvoiceMode; percentage?: number; amountMinor?: number },
  options: { minorUnit: number; documentDiscount: { type: "none" | "percentage" | "fixed"; minor: number }; amountsIncludeTax: boolean },
): OrderInvoicePlan {
  const bases = orderLines.map((line) => lineBaseMinor(line.quantityMicros, line.unitPriceMinor, line.discountType, line.discountValue, options.minorUnit));
  const baseTotal = bases.reduce((sum, base) => sum + base, 0);
  let shares: number[];
  let targets: number[];
  let documentShare: number;

  if (choice.mode === "remaining") {
    shares = orderLines.map((_line, index) => invoicing.lines[index]?.remainingShare ?? 0);
    targets = bases.map((base, index) => Math.round(base * shares[index]));
    const targetTotal = targets.reduce((sum, target) => sum + target, 0);
    documentShare = baseTotal > 0 ? targetTotal / baseTotal : 0;
  } else {
    let share: number;
    if (choice.mode === "percentage") {
      const percentage = choice.percentage ?? 0;
      if (!(percentage > 0 && percentage <= 100)) throw new OrderInvoicingError("Enter a percentage between 0 and 100.");
      share = percentage / 100;
    } else {
      const amount = choice.amountMinor ?? 0;
      if (!(amount > 0)) throw new OrderInvoicingError("Enter an amount above zero.");
      if (!(invoicing.orderedMinor > 0)) throw new OrderInvoicingError("This order has no amount to take a part of.");
      share = amount / invoicing.orderedMinor;
    }
    documentShare = share;
    // The part's total before the discount on the total; with prices net of VAT
    // and a fixed (or no) discount, an amount comes out exact.
    const fixedDocument = options.documentDiscount.type === "fixed" ? Math.round(options.documentDiscount.minor * share) : 0;
    const exactAmount = choice.mode === "amount" && !options.amountsIncludeTax && options.documentDiscount.type !== "percentage";
    const totalTarget = exactAmount ? (choice.amountMinor ?? 0) + fixedDocument : Math.round(baseTotal * share);
    targets = baseTotal > 0
      ? allocateByLargestRemainder(totalTarget, bases.map((base) => BigInt(Math.max(0, base)) * BigInt(totalTarget)), BigInt(baseTotal)).map(Number)
      : bases.map(() => 0);
    shares = orderLines.map(() => share);
  }

  const lines: PlannedInvoiceLine[] = [];
  orderLines.forEach((line, index) => {
    const share = shares[index];
    if (!(share > 0)) return;
    const priced = priceLine(line, bases[index] > 0 ? targets[index] / bases[index] : share, targets[index], options.minorUnit);
    if (!priced) return;
    lines.push({ orderLineId: line.id, ...priced });
  });
  if (lines.length === 0) {
    throw new OrderInvoicingError(choice.mode === "remaining" ? "Nothing is left to invoice on this order." : "The amount is too small to invoice.");
  }
  return {
    lines,
    fixedDocumentDiscountMinor: options.documentDiscount.type === "fixed" ? Math.round(options.documentDiscount.minor * documentShare) : null,
  };
}

/** A message the person can act on (shown as is, not as "could not convert"). */
export class OrderInvoicingError extends Error {}
