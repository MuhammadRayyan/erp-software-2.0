import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { shortList } from "@/lib/and-list";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { invoicesOfQuotesSql, madeWithoutOrder, QUOTE_SIDES, type LooseDocument, type QuoteSide } from "@/modules/documents/engine/made-from-quote";
import { syncOrderInvoicing } from "@/modules/documents/engine/order-invoicing";
import { assertSourceMutable } from "@/modules/documents/source-mutability";
import { rebuildInvoicesMovedToOrder } from "@/modules/einvoicing/outbox/document-service";
import { keepVersion } from "@/modules/history/history-service";

/**
 * A quote that was invoiced or delivered before it got its order: the order
 * takes that along, or the job would be billed and delivered a second time.
 * Only the link changes, no amount. It happens when the order is issued (or
 * comes back in force) and is the quote's only issued one; a draft binds
 * nobody. What went out as an e-invoice can't change and stays where it is.
 * Cancelling the order gives everything back to the quote.
 */

type Sqlite = Database.Database;
type Actor = { businessId: string; userId: string };
type Order = { id: string; number: string; status: string; quoteId: string | null; partyId: string; currencyCode: string; rootId: string };

const TABLES = (side: QuoteSide) => {
  const { order, fulfilment, proformas } = QUOTE_SIDES[side];
  return {
    invoice: { table: order.invoices, type: side === "sales" ? "sales_invoice" : "purchase_invoice" },
    proforma: { table: proformas, type: side === "sales" ? "sales_proforma" : "purchase_proforma" },
    delivery: { table: fulfilment.documents, type: side === "sales" ? "delivery_note" : "goods_receipt" },
  } as const;
};

function loadOrder(sqlite: Sqlite, side: QuoteSide, orderId: string) {
  const { order: o } = QUOTE_SIDES[side];
  return sqlite.prepare(`SELECT id, order_number AS number, ${o.orderStatus} AS status, ${o.quote.column} AS quoteId, ${o.party} AS partyId, currency_code AS currencyCode, COALESCE(root_order_id, id) AS rootId
    FROM ${o.orders} WHERE id = ?`).get(orderId) as Order | undefined;
}

/** Another issued order of the same quote, any revision. */
function hasOtherOrder(sqlite: Sqlite, side: QuoteSide, order: Order) {
  const { order: o } = QUOTE_SIDES[side];
  return Boolean(sqlite.prepare(`SELECT 1 FROM ${o.orders} WHERE ${o.quote.column} IN (${quoteFamilySql(o.quote.table)}) AND ${o.orderStatus} IN ('${o.open}', '${o.done}') AND COALESCE(root_order_id, id) <> ? LIMIT 1`)
    .get(order.quoteId, order.rootId));
}

/** What the quote has without an order: what this one takes (or will take, a draft) and what stays off it. */
export function quoteDocumentsBeside(sqlite: Sqlite, side: QuoteSide, orderId: string): { takes: LooseDocument[]; stays: LooseDocument[] } {
  const order = loadOrder(sqlite, side, orderId);
  if (!order?.quoteId || ["cancelled", "superseded"].includes(order.status)) return { takes: [], stays: [] };
  const { fulfilment: f } = QUOTE_SIDES[side];
  const loose = madeWithoutOrder(sqlite, side, order.quoteId);
  if (!loose.length || hasOtherOrder(sqlite, side, order)) return { takes: [], stays: loose };
  // Its goods went out on another order: the invoice would count there too.
  const ofAnother = sqlite.prepare(`SELECT 1 FROM ${f.documents} WHERE ${f.documentInvoice} = ? AND ${f.documentOrder} <> ? AND document_status <> 'void'`);
  const goes = (document: LooseDocument) => !document.sent && document.partyId === order.partyId && (!document.currencyCode || document.currencyCode === order.currencyCode)
    && !(document.kind === "invoice" && ofAnother.get(document.id, orderId));
  return { takes: loose.filter(goes), stays: loose.filter((document) => !goes(document)) };
}

/** Sets or clears the order of one document: a version is kept, and its activity says so. */
function link(sqlite: Sqlite, side: QuoteSide, actor: Actor, order: Order, document: Pick<LooseDocument, "id" | "kind" | "number">, orderId: string | null) {
  const { table, type } = TABLES(side)[document.kind];
  if (type === "sales_invoice") assertSourceMutable(sqlite, "sales_invoice", document.id, "fiscal", actor);
  if (type !== "sales_proforma" && type !== "purchase_proforma") {
    keepVersion(sqlite, { type, id: document.id, action: "edited", userId: actor.userId, reason: orderId ? `Order ${order.number} was made from its quote` : `Order ${order.number} was cancelled` });
  }
  sqlite.prepare(`UPDATE ${table} SET ${QUOTE_SIDES[side].order.invoiceOrder} = ?, updated_at = ? WHERE id = ?`).run(orderId, new Date().toISOString(), document.id);
  recordActivity(actor.businessId, {
    userId: actor.userId, action: "updated", entityType: type, entityId: document.id, entityNumber: document.number,
    summary: orderId ? `Put ${document.number} on order ${order.number}, made from its quote` : `Took ${document.number} off order ${order.number}: the order was cancelled`,
    details: { orderId: order.id }, sqlite,
  });
}

function rebuildEInvoices(sqlite: Sqlite, side: QuoteSide, actor: Actor, documents: readonly Pick<LooseDocument, "id" | "kind">[], orderId: string | null) {
  const invoiceIds = documents.filter((document) => document.kind === "invoice").map((document) => document.id);
  if (side === "sales" && invoiceIds.length) rebuildInvoicesMovedToOrder(sqlite, actor, invoiceIds, orderId);
}

/** The order comes in force: gives the numbers it took. Inside the transaction that issues it, before its invoicing is worked out. */
export function takeQuoteDocuments(sqlite: Sqlite, side: QuoteSide, orderId: string, actor: Actor): string[] {
  const { order: o } = QUOTE_SIDES[side];
  const order = loadOrder(sqlite, side, orderId);
  if (!order?.quoteId || (order.status !== o.open && order.status !== o.done)) return [];
  const { takes } = quoteDocumentsBeside(sqlite, side, orderId);
  for (const document of takes) link(sqlite, side, actor, order, document, orderId);
  rebuildEInvoices(sqlite, side, actor, takes, orderId);
  return takes.map((document) => document.number);
}

/** Runs what saves, issues or reopens an order (it gives the order's id), and says what the order took: "INV-0004 and DEL-0002 are on this order now", or "". */
export function sayingWhatItTook(businessId: string, userId: string, side: QuoteSide, orderId: string | null | undefined, run: () => string): { id: string; taken: string } {
  const { sqlite } = getBusinessDb(businessId, userId);
  const before = new Set(orderId ? takenFromQuote(sqlite, side, orderId).map((document) => document.id) : []);
  const id = run();
  const numbers = takenFromQuote(sqlite, side, id).filter((document) => !before.has(document.id)).map((document) => document.number);
  return { id, taken: numbers.length ? `${shortList(numbers)} ${numbers.length > 1 ? "are" : "is"} on this order now` : "" };
}

/**
 * What an order took from its quote, by document: it is older than the order,
 * or a kept version shows it without one. Not what went out as an e-invoice
 * since: that can't change.
 */
export function takenFromQuote(sqlite: Sqlite, side: QuoteSide, orderId: string): Pick<LooseDocument, "id" | "kind" | "number">[] {
  const order = loadOrder(sqlite, side, orderId);
  if (!order?.quoteId) return [];
  const { order: o, fulfilment: f, proformas } = QUOTE_SIDES[side];
  const types = TABLES(side);
  const link = o.quote.column;
  const ofQuote = (column: string) => `${column} IN (${quoteFamilySql(o.quote.table, "@quote")})`;
  const before = (row: string, type: string) => `(${row}.created_at < (SELECT MIN(created_at) FROM ${o.orders} WHERE COALESCE(root_order_id, id) = @root)
    OR EXISTS (SELECT 1 FROM document_history h WHERE h.document_type = '${type}' AND h.document_id = ${row}.id AND json_type(h.snapshot_json, '$.header') = 'object' AND json_extract(h.snapshot_json, '$.header.${o.invoiceOrder}') IS NULL))`;
  const notSent = (invoiceId: string) => (side === "sales" ? `AND NOT EXISTS (SELECT 1 FROM einvoice_documents e WHERE e.source_type = 'sales_invoice' AND e.source_id = ${invoiceId} AND e.status IN ('Queued', 'Submitting', 'Submitted', 'Accepted', 'Rejected', 'Failed', 'Held'))` : "");
  return sqlite.prepare(`WITH ${invoicesOfQuotesSql(side, ofQuote)}
    SELECT 'invoice' AS kind, si.id, si.${o.invoiceNumber} AS number FROM ${o.invoices} si WHERE si.${o.invoiceOrder} = @order AND si.id IN (SELECT id FROM made) AND ${before("si", types.invoice.type)} ${notSent("si.id")}
    UNION ALL SELECT 'proforma', p.id, p.proforma_number FROM ${proformas} p WHERE p.${o.invoiceOrder} = @order AND ${ofQuote(`p.${link}`)} AND ${before("p", types.proforma.type)}
    UNION ALL SELECT 'delivery', d.id, d.${f.documentNumber} FROM ${f.documents} d WHERE d.${f.documentOrder} = @order AND ${ofQuote(`d.${link}`)} AND ${before("d", types.delivery.type)} ${notSent(`d.${f.documentInvoice}`)}`)
    .all({ order: orderId, quote: order.quoteId, root: order.rootId }) as Pick<LooseDocument, "id" | "kind" | "number">[];
}

/** The order is being cancelled: what it took belongs to the quote again. Inside that transaction, before what still holds the order is looked at. */
export function giveBackQuoteDocuments(sqlite: Sqlite, side: QuoteSide, orderId: string, actor: Actor): string[] {
  const order = loadOrder(sqlite, side, orderId);
  const documents = takenFromQuote(sqlite, side, orderId);
  if (!order || !documents.length) return [];
  for (const document of documents) link(sqlite, side, actor, order, document, null);
  rebuildEInvoices(sqlite, side, actor, documents, null);
  // Completed because of them, it is open again and can be cancelled.
  syncOrderInvoicing(sqlite, QUOTE_SIDES[side].order, orderId);
  return documents.map((document) => document.number);
}
