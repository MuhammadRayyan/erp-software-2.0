import "server-only";

import type Database from "better-sqlite3";
import { logger } from "@/core/logger";
import { shortList } from "@/lib/and-list";
import { LinkedError, type DocumentLink } from "@/lib/document-links";
import { agreementsOf, invoicesOfAgreements } from "@/modules/documents/engine/invoice-agreement";
import { quoteFamilySql } from "@/modules/documents/engine/document-sql";
import { SALES_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { goodsMicrosSql } from "@/modules/documents/line-part";
import { lineMatchKey, OrderInvoicingError } from "@/modules/documents/engine/order-invoicing-math";
import { countedInvoiceWhere, getOrderInvoicing, getProformaInvoicing, getQuoteInvoicing, PROFORMA_COLUMNS, unorderedInvoices } from "@/modules/documents/engine/order-invoicing";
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
  return { error: `${error.message} ${found.order ? "This one goes on that order. " : ""}${way}`, links: [...error.links], meanwhile: { ...found, known: error.known } };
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

/** What an edit form starts with: it was told of nothing yet. */
export const TOLD_NOTHING: KnownDocuments = {};

/** Refuses an edit once, naming the documents beside it; the next save knows them. */
function tellOnce(others: readonly JobDocument[], known: KnownDocuments, what: string, above: string) {
  const news = others.filter((document) => !(Object.hasOwn(known, document.id) && document.size <= known[document.id]));
  if (!news.length) return;
  const { length } = news;
  throw new MadeMeanwhileError(
    `${shortList(news.map((document) => document.number))} ${length > 1 ? "are" : "is"} for this ${what} too, and together that is more than ${above}.`,
    news.map(({ number, path }) => ({ number, path })), knownOf(others),
  );
}

const sourceName = (links: JobLinks) => (links.orderId ? "order" : links.quoteId ? "quote" : "pro forma");
const currentQuote = (sqlite: Sqlite, side: FulfilmentSide, id: string) =>
  sqlite.prepare(`SELECT id FROM ${side.quote.table} WHERE id = @id OR root_quote_id = @id ORDER BY is_latest_revision DESC LIMIT 1`).pluck().get({ id }) as string | undefined;

type InvoiceBefore = { net: number; orderId: string | null };

/**
 * An invoice that was edited bills more than before, and with the others there
 * are now that is more than was agreed: the same work would be billed twice,
 * whenever they were made. Said once. An edit that bills no more, or fits
 * beside the others, is never stopped. Call it at the end of the save's transaction.
 */
export function assertEditBillsOnce(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, known: KnownDocuments | undefined, before: InvoiceBefore) {
  if (!known) return;
  const o = side.order;
  const { net, orderId } = sqlite.prepare(`SELECT subtotal_minor AS net, ${o.invoiceOrder} AS orderId FROM ${o.invoices} WHERE id = ?`).get(invoiceId) as InvoiceBefore;
  if (net <= before.net && (orderId === before.orderId || !orderId)) return;
  const agreement = orderId ? undefined : agreementsOf(sqlite, side, [invoiceId]).get(invoiceId);
  if (!orderId && !agreement) return;
  const quoteId = agreement && currentQuote(sqlite, side, agreement);
  const links: JobLinks = orderId ? { orderId } : quoteId ? { quoteId } : { proformaId: agreement };
  const invoicing = orderId ? getOrderInvoicing(sqlite, o, orderId) : (quoteId ? getQuoteInvoicing(sqlite, o, quoteId) : getProformaInvoicing(sqlite, o, agreement!)).invoicing;
  // Each invoice rounds its own VAT out of its prices: a fils apiece is not more than was agreed.
  if (!invoicing || invoicing.aboveOrderMinor <= invoicing.invoiceCount) return;
  tellOnce(invoiceJob(sqlite, side, links).filter((document) => !document.isOrder && document.id !== invoiceId), known, sourceName(links), "was agreed");
}

type Goods = { itemId: string | null; description: string; micros: number };
const byGoods = (rows: readonly Goods[]) => {
  const totals = new Map<string, number>();
  for (const row of rows) totals.set(lineMatchKey(row.itemId, row.description), (totals.get(lineMatchKey(row.itemId, row.description)) ?? 0) + row.micros);
  return totals;
};
/** The goods on these delivery notes (goods receipts). */
export const goodsOn = (sqlite: Sqlite, side: FulfilmentSide, ids: readonly string[]) =>
  byGoods(sqlite.prepare(`SELECT item_id AS itemId, description, quantity_micros AS micros FROM ${side.documentLines} WHERE ${side.documentLineParent} IN (SELECT value FROM json_each(?))`).all(JSON.stringify(ids)) as Goods[]);

/** The same for a delivery note or goods receipt: more of some goods than before, and with the others more than was ordered. `before`: its goods (`goodsOn`). */
export function assertEditDeliversOnce(sqlite: Sqlite, side: FulfilmentSide, deliveryId: string, known: KnownDocuments | undefined, before: ReadonlyMap<string, number>) {
  if (!known) return;
  const o = side.order;
  const raised = [...goodsOn(sqlite, side, [deliveryId])].filter(([goods, micros]) => micros > (before.get(goods) ?? 0));
  if (!raised.length) return;
  const links = sqlite.prepare(`SELECT COALESCE(d.${side.documentOrder}, inv.${o.invoiceOrder}) AS orderId, d.${side.documentQuote} AS quoteId, inv.id AS invoiceId
    FROM ${side.documents} d LEFT JOIN ${o.invoices} inv ON inv.id = d.${side.documentInvoice} AND inv.document_status <> 'void' WHERE d.id = ?`).get(deliveryId) as JobLinks;
  const quoteId = !links.orderId && !links.invoiceId && links.quoteId ? currentQuote(sqlite, side, links.quoteId) ?? links.quoteId : null;
  const [table, parent, quantity, id] = links.orderId ? [o.orderLines, o.orderLineOrder, "l.quantity_micros", links.orderId]
    : links.invoiceId ? [o.invoiceLines, o.invoiceLineInvoice, goodsMicrosSql("l"), links.invoiceId] : [side.quote.lineTable, side.quote.lineParent, "l.quantity_micros", quoteId];
  if (!id) return;
  const agreed = byGoods(sqlite.prepare(`SELECT l.item_id AS itemId, l.description, ${quantity} AS micros FROM ${table} l WHERE l.${parent} = ?`).all(id) as Goods[]);
  const others = deliveryJob(sqlite, side, links).filter((document) => !document.isOrder && document.id !== deliveryId);
  const elsewhere = goodsOn(sqlite, side, others.map((document) => document.id));
  if (!raised.some(([goods, micros]) => agreed.has(goods) && elsewhere.has(goods) && micros + elsewhere.get(goods)! > agreed.get(goods)!)) return;
  const source = links.orderId ? "order" : links.invoiceId ? "invoice" : "quote";
  tellOnce(others, known, source, links.invoiceId && !links.orderId ? "it has" : "was agreed");
}

/** The answer to an edit that was stopped: nothing is filled in anew, what was typed can be saved. Null for any other error. */
export const stoppedEdit = (error: unknown) => madeMeanwhile<never, never>(error, "", () => { throw new NothingToFillFrom(); });
