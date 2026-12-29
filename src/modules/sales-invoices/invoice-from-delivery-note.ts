import { carryLineFields } from "@/modules/custom-fields/carry-custom-fields";
import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBaseCurrency } from "@/modules/currency/currency";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { newRateInput } from "@/modules/documents/engine/document-input-helpers";
import { assertQuoteLinkable } from "@/modules/documents/engine/document-sql";
import { assertCanBeInvoiced } from "@/modules/documents/engine/invoice-deliveries";
import { invoiceLinesFromDelivery } from "@/modules/documents/engine/invoice-from-delivery";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { firstLiveInvoice, liveOrderOfQuote, SALES_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";
import { getDeliveryNote } from "@/modules/inventory/delivery-note-service";
import { getSalesOrder } from "@/modules/sales-orders/sales-order-service";
import { getSalesQuote } from "@/modules/sales-quotes/quote-service";
import type { InvoiceInput } from "./invoice-input";

type DeliveryLine = {
  item_id: string | null;
  item_name: string | null;
  description: string;
  description_rich: string | null;
  quantity_micros: number;
  unit_price_minor: number | null;
  project_id: string | null;
  customFields?: Record<string, string>;
};

/** The quote when a new invoice can still be linked to it. */
function linkableQuote(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], quoteId: string, customerId: string) {
  try {
    assertQuoteLinkable(sqlite, { table: "sales_quotes", id: quoteId, partyColumn: "customer_id", partyId: customerId });
    return quoteId;
  } catch {
    return "";
  }
}

/**
 * A new sales invoice for goods already delivered, as invoice form input. A
 * line that is on neither the note's order nor its quote takes the price on
 * the note, which is before VAT and after discounts (VAT is added at the rate
 * of the form's default tax code when prices include it); without one, the item's
 * sales price, and in another currency 0.00. What `initial` leaves out (terms
 * without an order or quote, whether prices include VAT) is the form's default.
 */
export function deliveryNoteInvoiceInput(businessId: string, userId: string, deliveryId: string, defaultTaxCode: { rateBasisPoints: number } | undefined) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { number, partyId: customerId } = assertCanBeInvoiced(sqlite, SALES_FULFILMENT, deliveryId);
  const record = getDeliveryNote(businessId, userId, deliveryId)!;
  const note = record.delivery;
  const noteLines = record.lines as DeliveryLine[];
  const customer = sqlite.prepare("SELECT default_currency_code AS currencyCode FROM customers WHERE id = ?").get(customerId) as { currencyCode: string | null };

  const quoteId = String(note.sales_quote_id ?? "");
  // Made from the quote, and the order came later: the invoice is that order's.
  const ofQuote = note.sales_order_id ? null : liveOrderOfQuote(sqlite, SALES_ORDER_SIDE, quoteId, customerId);
  const orderId = note.sales_order_id ?? ofQuote?.orderId;
  const order = orderId ? getSalesOrder(businessId, userId, String(orderId)) : null;
  const quote = !note.sales_order_id && quoteId ? getSalesQuote(businessId, userId, quoteId) : null;
  const header = order?.order ?? quote?.quote ?? null;
  const base = getBaseCurrency(sqlite);
  // A note always names a currency, but only its prices say that it was chosen.
  const noteCurrency = noteLines.some((line) => line.unit_price_minor != null) ? String(note.currency_code ?? base.code) : null;
  const currencyCode = header?.currencyCode ?? noteCurrency ?? customer.currencyCode ?? base.code;
  const projectId = String(note.project_id ?? "");

  const itemPrice = sqlite.prepare("SELECT sales_price_minor FROM inventory_items WHERE id = ?").pluck();
  const priceOf = (line: DeliveryLine) => {
    if (noteCurrency === currencyCode && line.unit_price_minor != null) return { minor: line.unit_price_minor, discounted: true, addVat: header?.amountsIncludeTax ? defaultTaxCode?.rateBasisPoints ?? 0 : 0 };
    return { minor: currencyCode === base.code && line.item_id ? (itemPrice.get(line.item_id) as number | null) ?? 0 : 0, discounted: false };
  };
  const { notice, lines, ...discount } = invoiceLinesFromDelivery(sqlite, SALES_FULFILMENT, {
    id: deliveryId,
    projectId,
    lines: noteLines.map((line) => ({
      itemId: line.item_id, description: line.description, descriptionRich: line.description_rich, quantityMicros: line.quantity_micros, projectId: line.project_id, customFields: line.customFields, price: priceOf(line),
    })),
  }, { order, quote: quote && { order: quote.quote, lines: quote.lines }, orderQuoteId: ofQuote?.orderId ? quoteId : undefined }, currencyCode, { nameInvoices: true });

  // Through an order made from it as much as straight from the quote; the order itself knows its own.
  const quoteInvoice = quote && firstLiveInvoice(sqlite, SALES_ORDER_SIDE, "quote_id", quote.quote.id, { onlyDirect: Boolean(order) });
  const linkedOrder = order && (order.order.documentStatus === "active" || order.order.documentStatus === "completed") ? order.order : null;
  const { termsSections, ...sections } = documentSectionsInputOf(order?.order ?? { subject: note.subject as string | null, contentSections: note.content_sections, termsSections: quote?.quote.termsSections });
  const itemNames = new Map(noteLines.map((line) => [line.item_id, line.item_name ?? ""]));
  return {
    number,
    notice: ofQuote?.notice || (quoteInvoice ? `${quote.quote.quoteNumber} is already on sales invoice ${quoteInvoice}.` : notice),
    /** In the note's order. An invoice line needs a text; a note's line can have an item alone. */
    lines: carryLineFields(businessId, userId, "sales_invoice_line", lines).map((line) => ({ ...line, description: line.description || itemNames.get(line.itemId) || "" })),
    initial: {
      customerId,
      projectId,
      // Never the order's rate: a VAT invoice needs the rate of its own date.
      ...newRateInput(currencyCode, base.code),
      reference: String(note.reference || order?.order.reference || ""),
      salesOrderId: linkedOrder?.id ?? "",
      quoteId: linkedOrder ? linkedOrder.salesQuoteId ?? "" : quoteId && linkableQuote(sqlite, quoteId, customerId),
      ...(header || noteCurrency ? { amountsIncludeTax: Boolean(header?.amountsIncludeTax) } : {}),
      ...discount,
      ...sections,
      ...(header ? { termsSections } : {}),
      deliveryNoteId: deliveryId,
    } satisfies Partial<InvoiceInput>,
  };
}
