import "server-only";

import type Database from "better-sqlite3";
import { formatMoney } from "@/core/format";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { pricedLinesToInput, type PricedLineInput } from "@/modules/documents/engine/document-prefill";
import { postedDeliveries, shareSourceLines, type DeliveredGoods } from "@/modules/documents/engine/delivery-shares";
import { earlierGoodsOnOrder } from "@/modules/documents/engine/invoice-deliveries";
import type { FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { documentReceivedLinesInput, orderInvoiceNumbers, receivedInvoiceLinesInput, type OrderForInvoice } from "@/modules/documents/engine/order-invoicing";
import { aheadMicros, lineMatchKey, OrderInvoicingError, priceBeforeDiscount, type OrderInvoicing } from "@/modules/documents/engine/order-invoicing-math";

/**
 * The lines of a new invoice made from a posted delivery note, or of a new
 * bill made from a goods receipt: the delivered quantities at the prices of
 * the order, else of the quote.
 */

type Sqlite = Database.Database;

export type DeliveredLine = DeliveredGoods & {
  descriptionRich: string | null;
  projectId: string | null;
  /**
   * Per unit, for a line that is on neither the order nor the quote;
   * `discounted`: it already has every discount; `addVat`: it is before VAT and
   * the invoice's prices include it (the rate in basis points).
   */
  price: { minor: number; discounted: boolean; addVat?: number };
};

/** What the goods were delivered on: the order, else the quote. */
export type DeliverySource = {
  order: (OrderForInvoice & { order: { orderNumber: string }; invoicing: OrderInvoicing }) | null;
  quote: OrderForInvoice | null;
  /** The delivery names only this quote and `order` was found through it (`liveOrderOfQuote`): the quote's other deliveries took goods of the order too. */
  orderQuoteId?: string;
};

/** Refuses an item or a project the invoice could not be saved with, by its name. */
function assertStillInUse(sqlite: Sqlite, lines: readonly PricedLineInput[], projectId: string) {
  const first = (sql: string, ids: string[]) => sqlite.prepare(`${sql} AND id IN (SELECT value FROM json_each(?)) ORDER BY name LIMIT 1`).pluck().get(JSON.stringify(ids)) as string | undefined;
  const item = first("SELECT name FROM inventory_items WHERE is_active = 0", lines.map((line) => line.itemId));
  if (item) throw new Error(`Item ${item} is inactive. Activate it first.`);
  const project = first("SELECT name FROM projects WHERE (is_active = 0 OR status = 'cancelled')", [projectId, ...lines.map((line) => line.projectId)]);
  if (project) throw new Error(`Project ${project} is cancelled. Change its status first.`);
}

/**
 * The lines in the delivery's order, the discount on the total that belongs
 * with them, and `notice`: why there is less than was delivered, or that the
 * invoice goes above the order (`nameInvoices`: with the numbers of the
 * invoices that have it). A line without a tax code, or whose code is no longer
 * active, takes the form's default, and so does every account.
 */
export function invoiceLinesFromDelivery(
  sqlite: Sqlite,
  side: FulfilmentSide,
  delivery: { id: string; projectId: string | null; lines: readonly DeliveredLine[] },
  { order, quote, orderQuoteId }: DeliverySource,
  currencyCode: string,
  options: { nameInvoices?: boolean } = {},
) {
  const minorUnit = documentCurrencyMinorUnit(sqlite, currencyCode);
  const source = order ?? quote;
  const before = source ? postedDeliveries(sqlite, side, order ? { orderId: order.order.id, quoteId: orderQuoteId } : { quoteId: source.order.id }, delivery.id) : [];
  const shared = shareSourceLines(source?.lines ?? [], [...before.map(({ lines }) => lines), delivery.lines]).at(-1)!;
  const parts = shared.flatMap((taken, index) => taken.map((part) => ({ index, orderLineId: part.source.id, quantityMicros: part.quantityMicros })));

  let priced: ReturnType<typeof receivedInvoiceLinesInput> = { lines: [], documentDiscountType: "none", documentDiscountValue: "", advanceMinor: 0, subtotalMinor: 0 };
  let notice = "";
  if (parts.length) {
    const on = (only?: ReadonlySet<string>) => {
      const invoices = order && options.nameInvoices ? orderInvoiceNumbers(sqlite, side.order, order.order.id, only) : "";
      return invoices && ` on ${invoices}`;
    };
    const earlier = order ? earlierGoodsOnOrder(sqlite, side, order.order.id) : [];
    // The invoices that have these goods without a delivery of their own.
    const keys = new Set(shared.flat().map((part) => lineMatchKey(part.source.itemId, part.source.description)));
    const inAdvance = new Set(earlier.filter((goods) => keys.has(goods.key) && goods.lines.some((line) => aheadMicros(line) > 0)).map((goods) => goods.invoiceId));
    try {
      priced = order
        ? receivedInvoiceLinesInput(sqlite, side.order, order, parts, earlier)
        : documentReceivedLinesInput(sqlite, side.quote, quote!, parts);
    } catch (error) {
      if (!(error instanceof OrderInvoicingError)) throw error;
      notice = `these goods are already invoiced${on(inAdvance)}.`;
    }
    if (priced.advanceMinor) notice = `${formatMoney(priced.advanceMinor, currencyCode, minorUnit)} of these goods is already invoiced${on(inAdvance)}.`;
    const { invoiceCount, remainingMinor } = order?.invoicing ?? { invoiceCount: 0, remainingMinor: 0 };
    // A few fils are the rounding of the invoices so far.
    if (invoiceCount && priced.subtotalMinor > remainingMinor + invoiceCount) notice = `${formatMoney(remainingMinor, currencyCode, minorUnit)} is left to invoice, so this invoice is above the order.`;
    if (invoiceCount && !remainingMinor) notice = `fully invoiced${on()}, so this invoice is above the order.`;
  }

  const onSource = priced.lines.map(({ part, input }) => {
    const { index } = parts[part];
    return { index, input: { ...input, projectId: delivery.lines[index].projectId || input.projectId } };
  });
  const percentage = priced.documentDiscountType === "percentage" ? priced.documentDiscountValue : "0";
  const extra = delivery.lines.flatMap(({ price, ...line }, index) => {
    if (shared[index].length) return [];
    const choice = priceBeforeDiscount(line.quantityMicros, price.minor, price.discounted ? percentage : "0", minorUnit, price.addVat);
    return [{ index, input: pricedLinesToInput([{ ...line, ...choice, taxCodeId: null }], currencyCode, { minorUnit })[0] }];
  });
  const lines = [...onSource, ...extra].sort((a, b) => a.index - b.index).map(({ input }) => input);
  assertStillInUse(sqlite, lines, delivery.projectId ?? "");
  const activeTaxCodes = new Set(sqlite.prepare("SELECT id FROM tax_codes WHERE is_active = 1").pluck().all());
  return {
    lines: lines.map((line): PricedLineInput => (activeTaxCodes.has(line.taxCodeId) ? line : { ...line, taxCodeId: "" })),
    documentDiscountType: priced.documentDiscountType,
    documentDiscountValue: priced.documentDiscountValue,
    notice: notice && `${order?.order.orderNumber}: ${notice}`,
  };
}
