import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { locksSource, type EInvoiceStatus } from "@/modules/einvoicing/domain/status";
import { inForceSql, quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { notFullyCredited, PURCHASE_ORDER_SIDE, SALES_ORDER_SIDE, type OrderSide } from "@/modules/documents/engine/order-invoicing";

type Sqlite = Database.Database;
/** `path`: the document's page inside the business. */
export type MadeDocument = { quoteId: string; number: string; path: string };
/** `sent`: its invoice went out as an e-invoice and can't change any more. */
export type LooseDocument = MadeDocument & { id: string; kind: "invoice" | "proforma" | "delivery"; status: string; partyId: string; currencyCode: string | null; sent: boolean };

/** What an invoice's e-invoice says, when it has one. */
export type EInvoiceFacts = { eStatus: EInvoiceStatus | null; eStage: string | null };
/** Its e-invoice went out (or is on its way), so an order neither takes the invoice nor gives it back. One the provider refused never went out. */
export const wentOut = ({ eStatus, eStage }: EInvoiceFacts) => Boolean(eStatus && locksSource({ status: eStatus, rejectionStage: eStage }));

export const QUOTE_SIDES = {
  sales: { order: SALES_ORDER_SIDE, fulfilment: SALES_FULFILMENT, base: "sales", proformas: "sales_proformas", proformaInvoice: "sales_invoice_id", deliveryPath: "delivery-notes" },
  purchases: { order: PURCHASE_ORDER_SIDE, fulfilment: PURCHASE_FULFILMENT, base: "purchases", proformas: "purchase_proformas", proformaInvoice: "purchase_invoice_id", deliveryPath: "goods-receipts" },
} as const satisfies Record<string, { order: OrderSide; fulfilment: FulfilmentSide; base: string; proformas: string; proformaInvoice: string; deliveryPath: string }>;
export type QuoteSide = keyof typeof QUOTE_SIDES;

/**
 * The invoices made from quotes, as `made(id, quoteId)` for a WITH clause: a
 * sales invoice names its quote; a purchase invoice has no such link, so it is
 * found through the pro forma or goods receipt it was made from, and a
 * corrected copy through the invoice it replaces.
 */
export function invoicesOfQuotesSql(side: QuoteSide, ofQuote: (column: string) => string) {
  const { order: o, fulfilment: f, proformas, proformaInvoice } = QUOTE_SIDES[side];
  const link = o.quote.column;
  if (o.quoteColumn) return `made(id, quoteId) AS (SELECT i.id, i.${o.quoteColumn} FROM ${o.invoices} i WHERE ${ofQuote(`i.${o.quoteColumn}`)})`;
  return `RECURSIVE made(id, quoteId) AS (
      SELECT p.${proformaInvoice}, p.${link} FROM ${proformas} p WHERE ${ofQuote(`p.${link}`)} AND p.${proformaInvoice} IS NOT NULL
      UNION SELECT i.id, p.${link} FROM ${proformas} p INNER JOIN ${o.invoices} i ON i.${o.invoiceProforma} = p.id AND i.${o.party} = p.${o.party} WHERE ${ofQuote(`p.${link}`)}
      UNION SELECT d.${f.documentInvoice}, d.${link} FROM ${f.documents} d WHERE ${ofQuote(`d.${link}`)} AND d.${f.documentInvoice} IS NOT NULL AND d.document_status <> 'void'
      UNION SELECT r.id, made.quoteId FROM ${o.invoices} r INNER JOIN made ON r.${o.replaces} = made.id)`;
}

/**
 * What was made straight from quotes and is on no order: live invoices, pro
 * formas and delivery notes (goods receipts). An order made from the quote
 * afterwards takes them along (`order-takes-quote.ts`), except what was sent
 * as an e-invoice (`sent`). `quoteId` is the quote each one names.
 */
export function madeWithoutOrder(sqlite: Sqlite, side: QuoteSide, quoteId?: string): LooseDocument[] {
  const { order: o, fulfilment: f, base, proformas, proformaInvoice, deliveryPath } = QUOTE_SIDES[side];
  const link = o.quote.column;
  const ofQuote = (column: string) => (quoteId ? `${column} IN (${quoteFamilySql(o.quote.table, "@quote")})` : `${column} IS NOT NULL`);
  const rows = sqlite.prepare(`WITH ${invoicesOfQuotesSql(side, ofQuote)}
    SELECT x.*, x.path || x.id AS path, e.status AS eStatus, e.rejection_stage AS eStage FROM (
      SELECT 1 AS position, 'invoice' AS kind, si.created_at, made.quoteId, si.id, si.${o.invoiceNumber} AS number, '/${base}/invoices/' AS path, si.document_status AS status, si.${o.party} AS partyId, si.currency_code AS currencyCode, si.id AS invoiceId
        FROM made INNER JOIN ${o.invoices} si ON si.id = made.id
        WHERE si.${o.invoiceOrder} IS NULL AND si.document_status <> 'void' AND ${notFullyCredited(o)}
      UNION ALL
      SELECT 2, 'proforma', p.created_at, p.${link}, p.id, p.proforma_number, '/${base}/proformas/', p.document_status, p.${o.party}, p.currency_code, p.${proformaInvoice} FROM ${proformas} p
        WHERE ${ofQuote(`p.${link}`)} AND p.${o.invoiceOrder} IS NULL AND p.document_status <> 'cancelled'
      UNION ALL
      SELECT 3, 'delivery', d.created_at, d.${link}, d.id, d.${f.documentNumber}, '/${base}/${deliveryPath}/', d.document_status, d.${o.party}, NULL, d.${f.documentInvoice} FROM ${f.documents} d
        WHERE ${ofQuote(`d.${link}`)} AND d.${o.invoiceOrder} IS NULL AND d.document_status <> 'void'
          AND NOT EXISTS (SELECT 1 FROM ${o.invoices} i WHERE i.id = d.${f.documentInvoice} AND i.${o.invoiceOrder} IS NOT NULL)
    ) x LEFT JOIN einvoice_documents e ON e.source_type = '${side === "sales" ? "sales_invoice" : ""}' AND e.source_id = x.invoiceId
    ORDER BY x.position, x.created_at`).all(quoteId ? { quote: quoteId } : {}) as (Omit<LooseDocument, "sent"> & EInvoiceFacts)[];
  return rows.map(({ quoteId: ofId, id, number, path, kind, status, partyId, currencyCode, eStatus, eStage }) => ({
    quoteId: ofId, id, number, path, kind, status, partyId, currencyCode, sent: wentOut({ eStatus, eStage }),
  }));
}

/** The orders in force of quotes, drafts too, oldest first: of one quote (any revision), or of all of them. */
export function ordersOfQuotes(sqlite: Sqlite, side: QuoteSide, quoteId?: string): (MadeDocument & { id: string })[] {
  const { order: o, base } = QUOTE_SIDES[side];
  return sqlite.prepare(`SELECT o.id, o.${o.quote.column} AS quoteId, o.order_number AS number, '/${base}/orders/' || o.id AS path FROM ${o.orders} o
    WHERE ${quoteId ? `o.${o.quote.column} IN (${quoteFamilySql(o.quote.table)})` : `o.${o.quote.column} IS NOT NULL`} AND ${inForceSql("o", o.orderStatus)}
    ORDER BY o.created_at, o.rowid`).all(...(quoteId ? [quoteId] : [])) as (MadeDocument & { id: string })[];
}

/** For the quote field of an order's form: what each quote has already, by quote id. One read for all of them. */
export function quoteUses(businessId: string, userId: string, side: QuoteSide): (quoteId: string) => { orders: { id: string; number: string; href: string }[]; withoutOrder: { number: string; href: string; goesAlong: boolean }[] } {
  const { sqlite } = getBusinessDb(businessId, userId);
  const orders = Map.groupBy(ordersOfQuotes(sqlite, side), (row) => row.quoteId);
  const loose = Map.groupBy(madeWithoutOrder(sqlite, side), (row) => row.quoteId);
  const href = (path: string) => `/b/${businessId}${path}`;
  return (quoteId) => ({
    orders: (orders.get(quoteId) ?? []).map(({ id, number, path }) => ({ id, number, href: href(path) })),
    withoutOrder: (loose.get(quoteId) ?? []).map(({ number, path, sent }) => ({ number, href: href(path), goesAlong: !sent })),
  });
}
