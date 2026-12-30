import "server-only";

import type Database from "better-sqlite3";
import { logger } from "@/core/logger";
import { shortList } from "@/lib/and-list";
import { LinkedError, type DocumentLink } from "@/lib/document-links";
import { agreementsOf, invoicesOfAgreements } from "@/modules/documents/engine/invoice-agreement";
import { quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { SALES_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { OrderInvoicingError } from "@/modules/documents/engine/order-invoicing-math";
import { countedInvoiceWhere, PROFORMA_COLUMNS, unorderedInvoices } from "@/modules/documents/engine/order-invoicing";
import type { KnownDocuments, MadeMeanwhile } from "@/modules/documents/made-meanwhile";

type Sqlite = Database.Database;

/** What a new invoice or delivery is made from, as its form links it. */
export type JobLinks = { orderId?: string | null; quoteId?: string | null; proformaId?: string | null; deliveryId?: string | null; invoiceId?: string | null };
type Id = string | null;
export const salesInvoiceLinks = (data: { salesOrderId?: Id; quoteId?: Id; salesProformaId?: Id; deliveryNoteId?: Id }): JobLinks => ({ orderId: data.salesOrderId, quoteId: data.quoteId, proformaId: data.salesProformaId, deliveryId: data.deliveryNoteId });
export const purchaseInvoiceLinks = (data: { purchaseOrderId?: Id; purchaseProformaId?: Id; goodsReceiptId?: Id }): JobLinks => ({ orderId: data.purchaseOrderId, proformaId: data.purchaseProformaId, deliveryId: data.goodsReceiptId });
export const deliveryNoteLinks = (data: { salesOrderId?: Id; salesQuoteId?: Id; salesInvoiceId?: Id }): JobLinks => ({ orderId: data.salesOrderId, quoteId: data.salesQuoteId, invoiceId: data.salesInvoiceId });
export const goodsReceiptLinks = (data: { purchaseOrderId?: Id; purchaseQuoteId?: Id; purchaseInvoiceId?: Id }): JobLinks => ({ orderId: data.purchaseOrderId, quoteId: data.purchaseQuoteId, invoiceId: data.purchaseInvoiceId });
type JobDocument = DocumentLink & { id: string; size: number; isOrder?: boolean };

const pathOf = (side: FulfilmentSide, kind: "orders" | "invoices" | "deliveries") =>
  side === SALES_FULFILMENT ? `sales/${kind === "deliveries" ? "delivery-notes" : kind}` : `purchases/${kind === "deliveries" ? "goods-receipts" : kind}`;

function ordersAndQuote(sqlite: Sqlite, side: FulfilmentSide, links: JobLinks, size: string) {
  const o = side.order;
  const proformas = PROFORMA_COLUMNS[o.party];
  const quoteOf = (table: string, column: string, id: string | null | undefined) => (id ? (sqlite.prepare(`SELECT ${column} FROM ${table} WHERE id = ?`).pluck().get(id) as string | null | undefined) : null);
  const quoteId = links.quoteId || quoteOf(o.orders, o.quote.column, links.orderId) || quoteOf(proformas.table, proformas.quoteColumn, links.proformaId) || quoteOf(side.documents, side.documentQuote, links.deliveryId) || null;
  const where = links.orderId ? "o.id = @order"
    : `o.${o.quote.column} IN (${quoteFamilySql(o.quote.table, "@quote")}) AND o.${o.orderStatus} IN ('${o.open}', '${o.done}')`;
  const orders = (sqlite.prepare(`SELECT o.id, o.order_number AS number, '${pathOf(side, "orders")}/' || o.id AS path, ${size} AS size FROM ${o.orders} o WHERE ${where} ORDER BY o.created_at, o.rowid`)
    .all({ order: links.orderId || null, quote: quoteId }) as JobDocument[]).map((order) => ({ ...order, isOrder: true }));
  return { orders, quoteId, orderIds: JSON.stringify(orders.map((order) => order.id)) };
}

/** What a new invoice has to know of: the order, or the orders of its quote, and every invoice that counts on them, the quote or the pro forma. */
export function invoiceJob(sqlite: Sqlite, side: FulfilmentSide, links: JobLinks): JobDocument[] {
  if (!links.orderId && !links.quoteId && !links.proformaId && !links.deliveryId) return [];
  const o = side.order;
  const { orders, quoteId, orderIds } = ordersAndQuote(sqlite, side, links, "o.subtotal_minor");
  const onOrders = sqlite.prepare(`SELECT si.id, si.${o.invoiceNumber} AS number, si.subtotal_minor AS size FROM ${o.invoices} si WHERE ${countedInvoiceWhere(o, "IN (SELECT value FROM json_each(?))")} ORDER BY si.created_at, si.rowid`).all(orderIds) as Omit<JobDocument, "path">[];
  const loose = unorderedInvoices(sqlite, o, { quoteIds: quoteId ? [quoteId] : [], proformaId: links.proformaId || undefined }).map(({ id, number, subtotal_minor }) => ({ id, number, size: subtotal_minor }));
  const invoices = new Map([...onOrders, ...loose].map((invoice) => [invoice.id, { ...invoice, path: `${pathOf(side, "invoices")}/${invoice.id}` }]));
  return [...orders, ...invoices.values()];
}

/** What a new delivery note (goods receipt) has to know of: the order, or the orders of its quote, and every one there is of them, the quote or the invoice; drafts too. */
export function deliveryJob(sqlite: Sqlite, side: FulfilmentSide, links: JobLinks): JobDocument[] {
  if (!links.orderId && !links.quoteId && !links.invoiceId) return [];
  const o = side.order;
  const { orders, quoteId, orderIds } = ordersAndQuote(sqlite, side, links, `(SELECT COALESCE(SUM(l.quantity_micros), 0) FROM ${o.orderLines} l WHERE l.${o.orderLineOrder} = o.id)`);
  // The parts of one quote or pro forma share their goods.
  const invoices = links.invoiceId ? [links.invoiceId, ...invoicesOfAgreements(sqlite, side, agreementsOf(sqlite, side, [links.invoiceId]).values()).keys()] : [];
  const deliveries = sqlite.prepare(`SELECT d.id, d.${side.documentNumber} AS number, '${pathOf(side, "deliveries")}/' || d.id AS path,
        (SELECT COALESCE(SUM(l.quantity_micros), 0) FROM ${side.documentLines} l WHERE l.${side.documentLineParent} = d.id) AS size
      FROM ${side.documents} d LEFT JOIN ${o.invoices} inv ON inv.id = d.${side.documentInvoice} AND inv.document_status <> 'void'
      WHERE d.document_status <> 'void' AND (COALESCE(d.${side.documentOrder}, inv.${o.invoiceOrder}) IN (SELECT value FROM json_each(@orders)) OR inv.id IN (SELECT value FROM json_each(@invoices))
        OR (COALESCE(d.${side.documentOrder}, inv.${o.invoiceOrder}) IS NULL AND d.${side.documentQuote} IN (${quoteFamilySql(o.quote.table, "@quote")})))
      ORDER BY d.created_at, d.rowid`).all({ orders: orderIds, invoices: JSON.stringify(invoices), quote: quoteId }) as JobDocument[];
  return [...orders, ...deliveries];
}

/** For a form that opens now. */
export const knownOf = (job: readonly JobDocument[]): KnownDocuments => Object.fromEntries(job.map(({ id, size }) => [id, size]));

/** Something was made or changed since the form opened. */
export class MadeMeanwhileError extends LinkedError {
  constructor(message: string, links: readonly DocumentLink[], readonly known: KnownDocuments) {
    super(message, links);
    this.name = "MadeMeanwhileError";
  }
}

/**
 * Stops a save that doesn't know what was made meanwhile, or that an order got
 * smaller or an invoice bigger: the same work would be billed or delivered
 * twice. Call it inside the save's transaction. Billing more than was agreed
 * stays possible: the next save knows. `known` undefined: not made from anything.
 */
export function assertKnowsJob(job: readonly JobDocument[], known: KnownDocuments | undefined, links: JobLinks) {
  if (!known) return;
  const knows = (document: JobDocument) => Object.hasOwn(known, document.id);
  const made = job.filter((document) => !knows(document) && document.id !== links.orderId);
  const changed = job.filter((document) => knows(document) && (document.isOrder ? document.size < known[document.id] : document.size > known[document.id]));
  if (!made.length && !changed.length) return;
  const says = (documents: readonly JobDocument[], what: string) => (documents.length ? [`${shortList(documents.map((document) => document.number))} ${documents.length > 1 ? "were" : "was"} ${what}`] : []);
  const source = links.orderId ? "order" : links.quoteId ? "quote" : links.proformaId ? "pro forma" : links.invoiceId ? "invoice" : "quote";
  throw new MadeMeanwhileError(
    `${[...says(made, `made from this ${source}`), ...says(changed, "changed")].join(", and ")} after you opened this form.`,
    [...made, ...changed].map(({ number, path }) => ({ number, path })),
    knownOf(job),
  );
}

/**
 * What the form is told when its save was stopped: the message with the way on,
 * what it knows from now on, and what `fill` finds left. Null for any other error.
 */
export function madeMeanwhile<Line, PartOf>(error: unknown, nothingLeft: string, fill: () => Omit<MadeMeanwhile<Line, PartOf>, "known">): { error: string; links: DocumentLink[]; meanwhile: MadeMeanwhile<Line, PartOf> } | null {
  if (!(error instanceof MadeMeanwhileError)) return null;
  let found: Omit<MadeMeanwhile<Line, PartOf>, "known"> = { fill: null };
  let way = "Save again to keep your lines.";
  try {
    found = fill();
    way = found.fill ? "Fill in what is left, or save again to keep your lines." : `${nothingLeft} Save again if you want this one all the same.`;
  } catch (reason) {
    // It can't be filled in from there any more; what was typed can still be saved.
    if (!(reason instanceof NothingToFillFrom)) logger.warn("What is left could not be filled in", { error: reason });
  }
  return { error: `${error.message} ${found.order ? `This one goes on ${found.order.number}. ` : ""}${way}`, links: [...error.links], meanwhile: { ...found, known: error.known } };
}

/** An open form that can't be filled in anew: its source was closed, or it is in another currency by now. */
export class NothingToFillFrom extends Error {}

/** What is left by now of what an open invoice form was made from, for `madeMeanwhile`. */
export function fillFromStart<Line, PartOf extends { start: unknown; amountsIncludeTax: boolean }>(start: { partOf: PartOf | null; notice: string } | null, remaining: () => NonNullable<MadeMeanwhile<Line>["fill"]>): Pick<MadeMeanwhile<Line, PartOf>, "fill" | "partOf"> {
  if (!start?.partOf) throw new NothingToFillFrom(start?.notice);
  const partOf = { ...start.partOf, start: { mode: "remaining", value: "", amountIncludesVat: false } };
  try {
    const { lines, documentDiscountType, documentDiscountValue } = remaining();
    return { partOf, fill: { lines, documentDiscountType, documentDiscountValue, amountsIncludeTax: partOf.amountsIncludeTax } };
  } catch (error) {
    if (error instanceof OrderInvoicingError) return { partOf, fill: null };
    throw error;
  }
}

/** The order of the quote that the form didn't have, when there is exactly one it can go on. */
export function orderSince(sqlite: Sqlite, side: FulfilmentSide, orderId: string | null | undefined, had: string | null | undefined) {
  if (!orderId || had) return undefined;
  const o = side.order;
  return sqlite.prepare(`SELECT id, order_number AS number, ${o.party} AS partyId FROM ${o.orders} WHERE id = ?`).get(orderId) as MadeMeanwhile<never>["order"];
}
