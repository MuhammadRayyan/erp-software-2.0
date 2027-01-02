import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { ordersOfQuotes } from "@/modules/documents/engine/made-from-quote";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { documentInvoiceLinesInput, getQuoteInvoicing, SALES_ORDER_SIDE, type OrderInvoiceChoice } from "@/modules/documents/engine/order-invoicing";
import { createDraftInvoiceFromPart } from "@/modules/sales-orders/sales-order-service";
import { getSalesQuote } from "./quote-service";

/**
 * Invoicing a quote straight, without an order: all of it, a percentage or an
 * amount, counted over the quote's own invoices. A quote with an order is
 * invoiced through that order.
 */
export function quoteInvoicePart(businessId: string, userId: string, quoteId: string, choice: OrderInvoiceChoice) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const record = getSalesQuote(businessId, userId, quoteId);
  if (!record) throw new Error("Quote not found.");
  const { quote } = record;
  if (quote.documentStatus !== "sent" && quote.documentStatus !== "accepted") throw new Error("Only an issued or accepted quote can be invoiced.");
  const [order] = ordersOfQuotes(sqlite, "sales", quoteId);
  if (order) throw new Error(`${order.number} was already made from this quote. Invoice that order.`);
  return { quote, part: documentInvoiceLinesInput(sqlite, SALES_ORDER_SIDE, SALES_FULFILMENT.quote, { order: { id: quoteId, currencyCode: quote.currencyCode }, lines: record.lines }, choice, getQuoteInvoicing(sqlite, SALES_ORDER_SIDE, quoteId)) };
}

/** Makes the draft invoice; the quote is accepted by it. Returns the invoice's id. */
export function createInvoiceFromSalesQuote(businessId: string, userId: string, quoteId: string, choice: OrderInvoiceChoice) {
  assertMutationPermission(businessId, userId, "sales", "create");
  const { quote, part } = quoteInvoicePart(businessId, userId, quoteId, choice);
  // On a quote the reference is the customer's enquiry number, not their PO.
  return createDraftInvoiceFromPart(businessId, userId, { ...quote, reference: "" }, part, { salesOrderId: "", quoteId });
}
