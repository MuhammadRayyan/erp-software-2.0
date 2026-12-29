import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";

export type QuoteDelivery = { id: string; number: string; date: string; status: string };

/** The delivery notes (goods receipts) of a quote, any version of it: made from it, or from one of its orders. Void ones too, newest first. */
export function listQuoteDeliveries(businessId: string, userId: string, side: "sales" | "purchases", quoteId: string): QuoteDelivery[] {
  const { documents, documentNumber, documentOrder, documentQuote, quote, order } = side === "sales" ? SALES_FULFILMENT : PURCHASE_FULFILMENT;
  const family = quoteFamilySql(quote.table, "@quoteId");
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT id, ${documentNumber} AS number, date, document_status AS status FROM ${documents}
    WHERE ${documentQuote} IN (${family}) OR ${documentOrder} IN (SELECT id FROM ${order.orders} WHERE ${order.quote.column} IN (${family}))
    ORDER BY date DESC, created_at DESC, rowid DESC
  `).all({ quoteId }) as QuoteDelivery[];
}
