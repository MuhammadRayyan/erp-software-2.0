import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { inForceSql, quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { notFullyCredited, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE, type OrderSide } from "@/modules/documents/engine/order-invoicing";

type Sqlite = Database.Database;
/** `path`: the document's page inside the business. */
export type MadeDocument = { quoteId: string; number: string; path: string };

const SIDES = {
  sales: { order: SALES_ORDER_SIDE, base: "sales", proformas: "sales_proformas", deliveries: ["delivery_notes", "delivery_number", "delivery-notes", "sales_invoice_id"] },
  purchases: { order: PURCHASE_ORDER_SIDE, base: "purchases", proformas: "purchase_proformas", deliveries: ["goods_receipts", "receipt_number", "goods-receipts", "purchase_invoice_id"] },
} as const satisfies Record<string, { order: OrderSide; base: string; proformas: string; deliveries: readonly string[] }>;
export type QuoteSide = keyof typeof SIDES;

/**
 * What was made straight from quotes and is on no order: live invoices, pro
 * formas and delivery notes (goods receipts). An order made from the quote
 * afterwards doesn't count them, so its form and its page name them, or the job
 * could be billed or delivered twice. `quoteId` is the quote each one names.
 */
export function madeWithoutOrder(sqlite: Sqlite, side: QuoteSide, quoteId?: string): MadeDocument[] {
  const { order: o, base, proformas, deliveries: [deliveries, deliveryNumber, deliveryPath, deliveryInvoice] } = SIDES[side];
  const link = o.quote.column;
  const ofQuote = (column: string) => (quoteId ? `${column} IN (${quoteFamilySql(o.quote.table, "@quote")})` : `${column} IS NOT NULL`);
  return sqlite.prepare(`SELECT quoteId, number, path || id AS path FROM (
      ${o.quoteColumn ? `SELECT 1 AS kind, si.created_at, si.${o.quoteColumn} AS quoteId, si.id, si.${o.invoiceNumber} AS number, '/${base}/invoices/' AS path FROM ${o.invoices} si
        WHERE ${ofQuote(`si.${o.quoteColumn}`)} AND si.${o.invoiceOrder} IS NULL AND si.document_status <> 'void' AND ${notFullyCredited(o)}
      UNION ALL` : ""}
      SELECT 2 AS kind, p.created_at, p.${link} AS quoteId, p.id, p.proforma_number AS number, '/${base}/proformas/' AS path FROM ${proformas} p
        WHERE ${ofQuote(`p.${link}`)} AND p.${o.invoiceOrder} IS NULL AND p.document_status <> 'cancelled'
      UNION ALL
      SELECT 3, d.created_at, d.${link}, d.id, d.${deliveryNumber}, '/${base}/${deliveryPath}/' FROM ${deliveries} d
        WHERE ${ofQuote(`d.${link}`)} AND d.${o.invoiceOrder} IS NULL AND d.document_status <> 'void'
          AND NOT EXISTS (SELECT 1 FROM ${o.invoices} i WHERE i.id = d.${deliveryInvoice} AND i.${o.invoiceOrder} IS NOT NULL)
    ) ORDER BY kind, created_at`).all(quoteId ? { quote: quoteId } : {}) as MadeDocument[];
}

/** The orders in force of quotes, drafts too, oldest first: of one quote (any revision), or of all of them. */
export function ordersOfQuotes(sqlite: Sqlite, side: QuoteSide, quoteId?: string): (MadeDocument & { id: string })[] {
  const { order: o, base } = SIDES[side];
  return sqlite.prepare(`SELECT o.id, o.${o.quote.column} AS quoteId, o.order_number AS number, '/${base}/orders/' || o.id AS path FROM ${o.orders} o
    WHERE ${quoteId ? `o.${o.quote.column} IN (${quoteFamilySql(o.quote.table)})` : `o.${o.quote.column} IS NOT NULL`} AND ${inForceSql("o", o.orderStatus)}
    ORDER BY o.created_at, o.rowid`).all(...(quoteId ? [quoteId] : [])) as (MadeDocument & { id: string })[];
}

/** For the quote field of an order's form: what each quote has already, by quote id. One read for all of them. */
export function quoteUses(businessId: string, userId: string, side: QuoteSide): (quoteId: string) => { orders: { id: string; number: string; href: string }[]; withoutOrder: { number: string; href: string }[] } {
  const { sqlite } = getBusinessDb(businessId, userId);
  const orders = Map.groupBy(ordersOfQuotes(sqlite, side), (row) => row.quoteId);
  const loose = Map.groupBy(madeWithoutOrder(sqlite, side), (row) => row.quoteId);
  const href = (path: string) => `/b/${businessId}${path}`;
  return (quoteId) => ({
    orders: (orders.get(quoteId) ?? []).map(({ id, number, path }) => ({ id, number, href: href(path) })),
    withoutOrder: (loose.get(quoteId) ?? []).map(({ number, path }) => ({ number, href: href(path) })),
  });
}
