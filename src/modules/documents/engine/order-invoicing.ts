import "server-only";

import type Database from "better-sqlite3";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { minorToDecimalString } from "@/core/format";
import { normalizeDocumentDiscount } from "@/modules/accounting/calculations/document-pricing";
import { isSelfAssessedVatCategory } from "@/modules/tax/uae-vat-config";
import { linePartInput } from "@/modules/documents/line-part";
import { pricedLinesToInput, type PricedLineInput, type StoredPricedLine } from "@/modules/documents/engine/document-prefill";
import { documentCurrencyMinorUnit } from "@/modules/documents/engine/document-input-helpers";
import { inForceSql, quoteFamilySql } from "@/modules/documents/engine/document-sql";
import {
  computeOrderInvoicing,
  leavesSomethingToInvoice,
  lineBaseMinor,
  lineMatchKey,
  orderLinesLeft,
  parsePositiveNumber,
  planInvoiceForQuantities,
  planOrderInvoice,
  type EarlierGoods,
  type InvoiceForOrder,
  type OrderInvoiceMode,
  type OrderInvoicing,
  type OrderLineForInvoicing,
  type PlannedInvoiceLine,
  type ReceivedPart,
} from "@/modules/documents/engine/order-invoicing-math";

/**
 * How far an order (sales order or purchase order) is invoiced, kept in step
 * with its invoices, and the lines of its next invoice. One set of rules for
 * both sides; `OrderSide` names each side's tables and statuses. The figures
 * come from order-invoicing-math (pure).
 *
 *  - Counted invoices: linked to the order, not void, not replaced by a live
 *    corrected copy, not cancelled by credit (debit) notes for their full amount.
 *  - Only posted invoices complete (close) the order; an order closed that way
 *    reopens when they no longer cover it. One closed by hand stays closed.
 */

type Sqlite = Database.Database;

export type OrderSide = {
  orders: string;
  /** "document_status" (sales orders) or "status" (purchase orders). */
  orderStatus: string;
  open: string;
  done: string;
  /** Set when the order was completed (closed) because its invoices cover it, not by hand. */
  doneByInvoicing: string;
  orderLines: string;
  orderLineOrder: string;
  party: "customer_id" | "supplier_id";
  /** The quotes orders are made from; `column`: the order's link to its quote. */
  quote: { table: "sales_quotes" | "purchase_quotes"; column: "sales_quote_id" | "purchase_quote_id" };
  invoices: string;
  invoiceNumber: "invoice_number" | "internal_number";
  invoiceOrder: string;
  /** The pro forma an invoice was made from; those from before v99 are only named by the pro forma. */
  invoiceProforma: "sales_proforma_id" | "purchase_proforma_id";
  /** The invoice's direct link to a quote (sales), else null. */
  quoteColumn: "quote_id" | null;
  invoiceLines: string;
  invoiceLineInvoice: string;
  /** A corrected copy points at the invoice it replaces. */
  replaces: string;
  /** Credit notes (sales) or debit notes (purchases) issued against an invoice. */
  notes: string;
  noteInvoice: string;
  /** Purchases: reverse-charge lines are self-assessed (no VAT on the total). */
  selfAssessable: boolean;
};

export const SALES_ORDER_SIDE: OrderSide = {
  orders: "sales_orders", orderStatus: "document_status", open: "active", done: "completed", doneByInvoicing: "completed_by_invoicing",
  orderLines: "sales_order_lines", orderLineOrder: "order_id", party: "customer_id", quote: { table: "sales_quotes", column: "sales_quote_id" },
  invoices: "sales_invoices", invoiceNumber: "invoice_number", invoiceOrder: "sales_order_id", invoiceProforma: "sales_proforma_id", quoteColumn: "quote_id", invoiceLines: "sales_invoice_lines", invoiceLineInvoice: "invoice_id",
  replaces: "replaces_invoice_id", notes: "sales_credit_notes", noteInvoice: "source_invoice_id", selfAssessable: false,
};

export const PURCHASE_ORDER_SIDE: OrderSide = {
  orders: "purchase_orders", orderStatus: "status", open: "issued", done: "closed", doneByInvoicing: "closed_by_invoicing",
  orderLines: "purchase_order_lines", orderLineOrder: "purchase_order_id", party: "supplier_id", quote: { table: "purchase_quotes", column: "purchase_quote_id" },
  invoices: "purchase_invoices", invoiceNumber: "internal_number", invoiceOrder: "purchase_order_id", invoiceProforma: "purchase_proforma_id", quoteColumn: null, invoiceLines: "purchase_invoice_lines", invoiceLineInvoice: "purchase_invoice_id",
  replaces: "replaces_invoice_id", notes: "debit_notes", noteInvoice: "purchase_invoice_id", selfAssessable: true,
};

type OrderHeaderRow = {
  id: string;
  status: string;
  done_by_invoicing: number;
  currency_code: string;
  subtotal_minor: number;
  tax_minor: number;
  total_minor: number;
  base_subtotal_minor: number;
  base_tax_minor: number;
  amounts_include_tax: number;
  document_discount_type: string | null;
  document_discount_value: string | null;
};

function loadOrder(sqlite: Sqlite, side: OrderSide, orderId: string) {
  return sqlite.prepare(`SELECT id, ${side.orderStatus} AS status, ${side.doneByInvoicing} AS done_by_invoicing, currency_code, subtotal_minor, tax_minor, total_minor,
      base_subtotal_minor, base_tax_minor, amounts_include_tax, document_discount_type, document_discount_value
    FROM ${side.orders} WHERE id = ?`).get(orderId) as OrderHeaderRow | undefined;
}

/**
 * The order's invoices that count (`si`): not void; not replaced by a corrected
 * copy that is itself live (an original and its copy would count twice);
 * and not cancelled by credit (debit) notes issued against it for its full
 * amount, like a void. A partial note (a discount, a return) does not change
 * what is invoiced: the order shows it as credited.
 */
export function countedInvoiceWhere(side: OrderSide, ordersSql = "= ?") {
  return `si.${side.invoiceOrder} ${ordersSql} AND si.document_status <> 'void'
      AND NOT EXISTS (SELECT 1 FROM ${side.invoices} r WHERE r.${side.replaces} = si.id AND r.document_status <> 'void' AND r.${side.invoiceOrder} = si.${side.invoiceOrder})
      AND ${notFullyCredited(side)}`;
}

/** Not cancelled by posted credit (debit) notes for its full amount (SQL condition on the invoice alias `si`). */
export function notFullyCredited(side: OrderSide) {
  return `NOT (si.document_status = 'posted' AND si.total_minor > 0 AND si.total_minor <= COALESCE(
        (SELECT SUM(n.total_minor) FROM ${side.notes} n WHERE n.${side.noteInvoice} = si.id AND n.document_status = 'posted'), 0))`;
}

/** Which of these invoices have a corrected copy that counts: one question for a page of a list. */
export function withCorrectedCopy(sqlite: Sqlite, side: OrderSide, ids: readonly string[]): Set<string> {
  return new Set(sqlite.prepare(`SELECT DISTINCT r.${side.replaces} FROM ${side.invoices} r WHERE r.${side.replaces} IN (SELECT value FROM json_each(?)) AND r.document_status <> 'void'`).pluck().all(JSON.stringify(ids)) as string[]);
}

/** Which of these invoices posted notes cancel in full: one question for a page of a list. */
export function cancelledWithNotes(sqlite: Sqlite, side: OrderSide, ids: readonly string[]): Set<string> {
  return new Set(sqlite.prepare(`SELECT si.id FROM ${side.invoices} si WHERE si.id IN (SELECT value FROM json_each(?)) AND NOT ${notFullyCredited(side)}`).pluck().all(JSON.stringify(ids)) as string[]);
}

/**
 * A document that is no longer live (cancelled, or replaced by a revision)
 * can't have an invoice counting on it. Before this change only void ones
 * could stay; an invoice credited in full no longer holds its order, so
 * after the order is revised or cancelled the invoice must not come back
 * (voiding or reducing the note, or raising the invoice). Called inside the
 * transaction, after the change.
 */
function assertNothingCountsOnDeadDocument(sqlite: Sqlite, side: OrderSide, document: { number: string; status: string }, counted: readonly { id: string }[]) {
  if (counted.length === 0 || (document.status !== "cancelled" && document.status !== "superseded")) return;
  const number = (sqlite.prepare(`SELECT ${side.invoiceNumber} AS number FROM ${side.invoices} WHERE id = ?`).get(counted[0].id) as { number: string } | undefined)?.number ?? "";
  throw new Error(`${side.invoices === "purchase_invoices" ? "Purchase invoice" : "Invoice"} ${number} would count again on ${document.number}, which has been ${document.status === "cancelled" ? "cancelled" : "replaced by a revision"}.`);
}

/**
 * The first invoice (drafts too) still made from a document, by its number:
 * not void and not credited in full. It keeps the document from being
 * revised or cancelled. `column` is the invoice's link to the document;
 * `onlyDirect`: only invoices made straight from it (no order between);
 * `beyondDraft`: drafts left out.
 */
export function firstLiveInvoice(sqlite: Sqlite, side: OrderSide, column: string, documentId: string, { onlyDirect = false, beyondDraft = false } = {}): string | null {
  const row = sqlite.prepare(`SELECT si.${side.invoiceNumber} AS number FROM ${side.invoices} si
    WHERE si.${column} = ? AND si.document_status <> 'void' AND ${notFullyCredited(side)}
    ${onlyDirect ? `AND si.${side.invoiceOrder} IS NULL` : ""} ${beyondDraft ? "AND si.document_status <> 'draft'" : ""} LIMIT 1`).get(documentId) as { number: string } | undefined;
  return row?.number ?? null;
}

const upToThree = (numbers: readonly string[]) => [...numbers.slice(0, 3), ...(numbers.length > 3 ? [`${numbers.length - 3} more`] : [])].join(", ");

/**
 * The order that an invoice made from a quote's pro forma, delivery note or
 * goods receipt belongs to, or the job would be invoiced beside its order: the
 * one live order made from the quote, any revision, for the same customer
 * (supplier). With several it is not guessed, and in another currency
 * (`currencyCode`: the invoice's, when that is settled already) it can't take
 * the invoice; `notice` then says so.
 */
export function liveOrderOfQuote(sqlite: Sqlite, side: OrderSide, quoteId: string | null, partyId: string, currencyCode?: string): { orderId: string | null; notice: string } {
  const orders = quoteId
    ? (sqlite.prepare(`SELECT id, order_number AS number, currency_code AS currency FROM ${side.orders}
        WHERE ${side.quote.column} IN (${quoteFamilySql(side.quote.table)}) AND ${side.party} = ? AND ${side.orderStatus} IN ('${side.open}', '${side.done}') ORDER BY created_at, rowid`).all(quoteId, partyId) as { id: string; number: string; currency: string }[])
    : [];
  if (!orders.length) return { orderId: null, notice: "" };
  if (orders.length > 1) return { orderId: null, notice: `This quote has several orders: ${upToThree(orders.map((order) => order.number))}. Choose the one this invoice is for.` };
  const [order] = orders;
  if (currencyCode && order.currency !== currencyCode) return { orderId: null, notice: `Order ${order.number} of this quote is in ${order.currency}, so this invoice does not count on it.` };
  return { orderId: order.id, notice: "" };
}

/** The numbers of the order's invoices that count (or `only` some of them), oldest first: "INV-0004, INV-0007", at most three. */
export function orderInvoiceNumbers(sqlite: Sqlite, side: OrderSide, orderId: string, only?: ReadonlySet<string>): string {
  const rows = sqlite.prepare(`SELECT si.id, si.${side.invoiceNumber} AS number FROM ${side.invoices} si WHERE ${countedInvoiceWhere(side)} ORDER BY si.created_at, si.rowid`).all(orderId) as { id: string; number: string }[];
  return upToThree(rows.filter((row) => !only || only.has(row.id)).map((row) => row.number));
}

function orderInvoices(sqlite: Sqlite, side: OrderSide, order: OrderHeaderRow): InvoiceForOrder[] {
  const rows = sqlite.prepare(`SELECT ${invoiceColumns(side)} FROM ${side.invoices} si WHERE ${countedInvoiceWhere(side)}`).all(order.id) as CountedInvoiceRow[];
  return invoicesForOrder(order, rows);
}

type CountedInvoiceRow = { id: string; order_id: string; document_status: string; currency_code: string; subtotal_minor: number; tax_minor: number; base_subtotal_minor: number; base_tax_minor: number };
// VAT is what the invoice adds to its net (total - net): a bill's self-assessed reverse-charge VAT is not owed to the supplier.
const invoiceColumns = (side: OrderSide) => `si.id, si.${side.invoiceOrder} AS order_id, si.document_status, si.currency_code, si.subtotal_minor, si.total_minor - si.subtotal_minor AS tax_minor,
  si.base_subtotal_minor, si.base_total_minor - si.base_subtotal_minor AS base_tax_minor`;

function invoicesForOrder(order: Pick<OrderHeaderRow, "currency_code" | "subtotal_minor" | "base_subtotal_minor">, rows: readonly CountedInvoiceRow[]): InvoiceForOrder[] {
  const toOrderCurrency = (amount: number, baseAmount: number, currency: string) => currency === order.currency_code
    ? amount
    : order.base_subtotal_minor !== 0 ? Math.round((baseAmount * order.subtotal_minor) / order.base_subtotal_minor) : 0;
  // An invoice in another currency (made before the currency check) counts at its base value, at the order's rate.
  return rows.map((row) => ({
    id: row.id,
    posted: row.document_status === "posted",
    subtotalMinor: toOrderCurrency(row.subtotal_minor, row.base_subtotal_minor, row.currency_code),
    taxMinor: toOrderCurrency(row.tax_minor, row.base_tax_minor, row.currency_code),
  }));
}

const discountKind = (type: string | null) => (type === "percentage" || type === "fixed" ? type : "none");

type LinesLeft = Pick<InvoicingContext, "leftPerLine" | "inParts">;

/**
 * What is left on each order line, matching the counted invoices' lines to the
 * order's; null when they cannot be matched (another currency or VAT basis,
 * renamed lines, extra work), and an invoice is then shared over all lines.
 * `inParts`: those invoices say that their lines are parts.
 */
function linesLeftOnOrder(sqlite: Sqlite, side: OrderSide, order: OrderHeaderRow, orderLines: readonly (StoredPricedLine & { id: string })[], minorUnit: number, counted: readonly { id: string }[]): LinesLeft {
  const invoices = sqlite.prepare(`SELECT si.id, si.currency_code, si.amounts_include_tax FROM ${side.invoices} si WHERE si.id IN (SELECT value FROM json_each(?))`)
    .all(JSON.stringify(counted.map((invoice) => invoice.id))) as { id: string; currency_code: string; amounts_include_tax: number }[];
  if (invoices.some((invoice) => invoice.currency_code !== order.currency_code || Boolean(invoice.amounts_include_tax) !== Boolean(order.amounts_include_tax))) return { leftPerLine: null, inParts: true };
  const invoiceLines = invoices.length
    ? (sqlite.prepare(`SELECT item_id, description, quantity_micros, unit_price_minor, discount_type, discount_value, part_quantity_micros FROM ${side.invoiceLines}
        WHERE ${side.invoiceLineInvoice} IN (${invoices.map(() => "?").join(", ")})`).all(...invoices.map((invoice) => invoice.id)) as {
        item_id: string | null; description: string; quantity_micros: number; unit_price_minor: number; discount_type: string | null; discount_value: string | null; part_quantity_micros: number | null;
      }[])
    : [];
  const leftPerLine = orderLinesLeft(
    orderLines.map((line) => ({ key: lineMatchKey(line.itemId, line.description), baseMinor: lineBaseMinor(line.quantityMicros, line.unitPriceMinor, discountKind(line.discountType), line.discountValue ?? "0", minorUnit) })),
    invoiceLines.map((line) => ({ key: lineMatchKey(line.item_id, line.description), baseMinor: lineBaseMinor(line.quantity_micros, line.unit_price_minor, discountKind(line.discount_type), line.discount_value ?? "0", minorUnit) })),
  );
  return { leftPerLine, inParts: invoiceLines.some((line) => line.part_quantity_micros !== null) };
}

const amountsOf = (header: Pick<OrderHeaderRow, "subtotal_minor" | "total_minor" | "amounts_include_tax">) =>
  ({ subtotalMinor: header.subtotal_minor, taxMinor: header.total_minor - header.subtotal_minor, amountsIncludeTax: Boolean(header.amounts_include_tax) });

function invoicingOf(sqlite: Sqlite, side: OrderSide, order: OrderHeaderRow) {
  const invoices = orderInvoices(sqlite, side, order);
  return { invoices, invoicing: computeOrderInvoicing(amountsOf(order), invoices) };
}

/** How much of the order its invoices cover; null when the order does not exist. */
export function getOrderInvoicing(sqlite: Sqlite, side: OrderSide, orderId: string): OrderInvoicing | null {
  const order = loadOrder(sqlite, side, orderId);
  return order ? invoicingOf(sqlite, side, order).invoicing : null;
}

/** An order's invoicing in a list row or a linked-orders table. */
export type OrderInvoicingSummary = {
  status: OrderInvoicing["status"];
  /** Posted invoices with VAT, in the order's currency (the order page's "Invoiced" total). */
  invoicedTotalMinor: number;
};

/**
 * Invoicing of each listed order (orders left out, those without invoices, are
 * not invoiced: nothing invoiced). Reads all their invoices at once: the order
 * lists work this out for every order they total.
 */
export function listOrderInvoicing(sqlite: Sqlite, side: OrderSide, orderIds: readonly string[]) {
  const summaries = new Map<string, OrderInvoicingSummary>();
  if (!orderIds.length) return summaries;
  const ids = JSON.stringify(orderIds);
  const listed = "IN (SELECT value FROM json_each(?))";
  const invoices = Map.groupBy(
    sqlite.prepare(`SELECT ${invoiceColumns(side)} FROM ${side.invoices} si WHERE ${countedInvoiceWhere(side, listed)}`).all(ids) as CountedInvoiceRow[],
    (row) => row.order_id,
  );
  const orders = sqlite.prepare(`SELECT id, currency_code, subtotal_minor, total_minor, amounts_include_tax, base_subtotal_minor FROM ${side.orders} WHERE id ${listed}`)
    .all(ids) as Pick<OrderHeaderRow, "id" | "currency_code" | "subtotal_minor" | "total_minor" | "amounts_include_tax" | "base_subtotal_minor">[];
  for (const order of orders) {
    const invoicing = computeOrderInvoicing(amountsOf(order), invoicesForOrder(order, invoices.get(order.id) ?? []));
    summaries.set(order.id, { status: invoicing.status, invoicedTotalMinor: invoicing.amounts.invoiced.total });
  }
  return summaries;
}

/** What a list shows for an order the summaries leave out (no invoices). */
export const NOT_INVOICED: OrderInvoicingSummary = { status: "not_invoiced", invoicedTotalMinor: 0 };

/**
 * Keeps the order's status in step with its invoices (call inside the
 * transaction that changed them, after any posting):
 *  - an open order its posted invoices now cover is completed (closed);
 *  - an order completed that way reopens when they no longer cover it;
 *  - any completed order with no live invoice left reopens.
 * Drafts never complete an order. An order closed by hand stays closed.
 */
export function syncOrderInvoicing(sqlite: Sqlite, side: OrderSide, orderId: string | null | undefined) {
  if (!orderId) return;
  const order = loadOrder(sqlite, side, orderId);
  if (order && (order.status === "cancelled" || order.status === "superseded")) {
    const number = (sqlite.prepare(`SELECT order_number AS number FROM ${side.orders} WHERE id = ?`).get(orderId) as { number: string }).number;
    assertNothingCountsOnDeadDocument(sqlite, side, { number, status: order.status }, orderInvoices(sqlite, side, order));
  }
  if (!order || (order.status !== side.open && order.status !== side.done)) return;
  const { invoices, invoicing } = invoicingOf(sqlite, side, order);
  if (order.status === side.open && invoicing.status === "invoiced") {
    sqlite.prepare(`UPDATE ${side.orders} SET ${side.orderStatus} = ?, ${side.doneByInvoicing} = 1 WHERE id = ? AND ${side.orderStatus} = ?`).run(side.done, orderId, side.open);
  } else if (order.status === side.done && (invoices.length === 0 || (order.done_by_invoicing && invoicing.status !== "invoiced"))) {
    sqlite.prepare(`UPDATE ${side.orders} SET ${side.orderStatus} = ?, ${side.doneByInvoicing} = 0 WHERE id = ? AND ${side.orderStatus} = ?`).run(side.open, orderId, side.done);
  }
}

/** The same for the order of an invoice a credit (debit) note was issued against, when the note is posted or voided. */
export function syncOrderOfInvoice(sqlite: Sqlite, side: OrderSide, invoiceId: string | null | undefined) {
  if (!invoiceId) return;
  const row = sqlite.prepare(`SELECT ${side.invoiceOrder} AS order_id FROM ${side.invoices} WHERE id = ?`).get(invoiceId) as { order_id: string | null } | undefined;
  syncOrderInvoicing(sqlite, side, row?.order_id);
  // An invoice made straight from a quote: the same rule for the quote.
  if (row && !row.order_id && side.quoteColumn) {
    const quote = sqlite.prepare(`SELECT q.quote_number AS number, q.document_status AS status FROM ${side.invoices} si INNER JOIN sales_quotes q ON q.id = si.${side.quoteColumn} WHERE si.id = ?`).get(invoiceId) as { number: string; status: string } | undefined;
    const counted = sqlite.prepare(`SELECT si.id FROM ${side.invoices} si WHERE si.id = ? AND si.document_status <> 'void' AND ${notFullyCredited(side)}`).all(invoiceId) as { id: string }[];
    if (quote) assertNothingCountsOnDeadDocument(sqlite, side, quote, counted);
    const quoteId = quote ? (sqlite.prepare(`SELECT ${side.quoteColumn} AS id FROM ${side.invoices} WHERE id = ?`).get(invoiceId) as { id: string }).id : null;
    // Credited in full, it no longer keeps its quote accepted: open again when nothing else does.
    if (quoteId && counted.length === 0) releaseSalesQuoteIfUnused(sqlite, quoteId);
    // Live again (its credit note voided or reduced): the quote is accepted again.
    if (quoteId && counted.length > 0) sqlite.prepare("UPDATE sales_quotes SET document_status = 'accepted' WHERE id = ? AND document_status = 'sent'").run(quoteId);
  }
}

/**
 * An accepted sales quote is open again ("sent") when nothing live is made
 * from it any more: no live order, and no invoice made straight from it that
 * is still live (not void, not credited in full).
 */
export function releaseSalesQuoteIfUnused(sqlite: Sqlite, quoteId: string | null | undefined) {
  if (!quoteId) return;
  const liveOrder = sqlite.prepare(`SELECT 1 FROM sales_orders o WHERE o.sales_quote_id = ? AND ${inForceSql("o", "document_status")} LIMIT 1`).get(quoteId);
  if (liveOrder || firstLiveInvoice(sqlite, SALES_ORDER_SIDE, "quote_id", quoteId, { onlyDirect: true })) return;
  sqlite.prepare("UPDATE sales_quotes SET document_status = 'sent' WHERE id = ? AND document_status = 'accepted'").run(quoteId);
}

/**
 * After an order itself is edited (lines or amounts changed): an issued order
 * is completed exactly when its posted invoices cover the new amount, and open
 * otherwise, also when it had been closed by hand (the edit reopens it; it can
 * be closed again).
 */
export function resyncOrderAfterEdit(sqlite: Sqlite, side: OrderSide, orderId: string) {
  const order = loadOrder(sqlite, side, orderId);
  if (!order || (order.status !== side.open && order.status !== side.done)) return;
  const { invoicing } = invoicingOf(sqlite, side, order);
  if (invoicing.status === "invoiced") {
    sqlite.prepare(`UPDATE ${side.orders} SET ${side.orderStatus} = ?, ${side.doneByInvoicing} = 1 WHERE id = ?`).run(side.done, orderId);
  } else if (order.status === side.done) {
    sqlite.prepare(`UPDATE ${side.orders} SET ${side.orderStatus} = ?, ${side.doneByInvoicing} = 0 WHERE id = ?`).run(side.open, orderId);
  }
}

export type OrderInvoiceChoice = { mode: OrderInvoiceMode; value?: string; amountIncludesVat?: boolean };

export type OrderForInvoice = {
  order: { id: string; currencyCode: string };
  lines: readonly (StoredPricedLine & { id: string })[];
};

/**
 * The lines (and discount on the total) of the next invoice for an order, as
 * invoice form input. Only a starting point: the invoice's lines can be
 * changed freely, the order counts its total. Throws an `OrderInvoicingError`
 * the person can act on (nothing left, bad percentage…).
 */
export function orderInvoiceLinesInput(sqlite: Sqlite, side: OrderSide, source: OrderForInvoice, choice: OrderInvoiceChoice) {
  const order = loadOrder(sqlite, side, source.order.id);
  if (!order) throw new Error("Order not found.");
  const minorUnit = documentCurrencyMinorUnit(sqlite, order.currency_code);
  const { invoicing, invoices } = invoicingOf(sqlite, side, order);
  return plannedInvoiceLinesInput(sqlite, { lineTable: side.orderLines, lineParent: side.orderLineOrder, selfAssessable: side.selfAssessable }, order, source, choice, {
    invoicing,
    minorUnit,
    ...linesLeftOnOrder(sqlite, side, order, source.lines, minorUnit, invoices),
  });
}

/** A document that is not an order: its tables, and that its purchase lines can be self-assessed. */
type OtherDocument = { table: string; lineTable: string; lineParent: string; selfAssessable: boolean };
type InvoicingContext = { invoicing: OrderInvoicing; minorUnit: number; leftPerLine: readonly number[] | null; inParts?: boolean };

/** Its header, read as an order. */
function loadDocument(sqlite: Sqlite, document: Pick<OtherDocument, "table">, id: string): OrderHeaderRow {
  const header = sqlite.prepare(`SELECT id, document_status AS status, 0 AS done_by_invoicing, currency_code, subtotal_minor, tax_minor, total_minor,
      base_subtotal_minor, base_tax_minor, amounts_include_tax, document_discount_type, document_discount_value
    FROM ${document.table} WHERE id = ?`).get(id) as OrderHeaderRow | undefined;
  if (!header) throw new Error("Document not found.");
  return header;
}

/** An invoice that counts on a quote or pro forma, in that document's currency. */
export type DocumentInvoice = InvoiceForOrder & { number: string; /** Only a part of it falls on this document. */ part?: boolean };

/** How the pro formas of a side name their quote and the invoice they were copied to. */
type ProformaColumns = { table: string; quoteColumn: string; invoiceColumn: string };
export const PROFORMA_COLUMNS = {
  customer_id: { table: "sales_proformas", quoteColumn: "sales_quote_id", invoiceColumn: "sales_invoice_id" },
  supplier_id: { table: "purchase_proformas", quoteColumn: "purchase_quote_id", invoiceColumn: "purchase_invoice_id" },
} as const satisfies Record<OrderSide["party"], ProformaColumns>;

/**
 * What quotes without an order are invoiced: the invoices made straight from
 * each, any revision, and those its pro formas were copied to (the only link a
 * supplier's quote has), without an order. A pro forma (`proformaId`) also
 * counts the invoices it was copied to itself, whatever became of its quote.
 * Counted as on an order: not void, not replaced by a live corrected copy (the
 * copy counts), not credited in full. Oldest first, one read for all quotes;
 * `quote_root` says whose an invoice is. CROSS JOIN makes SQLite start at the
 * quotes: it would read every invoice first.
 */
export function unorderedInvoices(sqlite: Sqlite, side: OrderSide, source: { quoteIds: readonly string[]; proformaId?: string }): UnorderedInvoiceRow[] {
  const pf = PROFORMA_COLUMNS[side.party];
  const { table } = side.quote;
  return sqlite.prepare(`WITH RECURSIVE
      roots(id) AS (SELECT DISTINCT COALESCE(root_quote_id, id) FROM ${table} WHERE id IN (SELECT value FROM json_each(@quotes))),
      family(id, root) AS MATERIALIZED (SELECT q.id, roots.id FROM roots INNER JOIN ${table} q ON q.root_quote_id = roots.id UNION SELECT id, id FROM roots),
      own(id) AS (SELECT ${pf.invoiceColumn} FROM ${pf.table} WHERE id = @proforma AND ${pf.invoiceColumn} IS NOT NULL
        UNION SELECT i.id FROM ${pf.table} p INNER JOIN ${side.invoices} i ON i.${side.invoiceProforma} = p.id AND i.${side.party} = p.${side.party} WHERE p.id = @proforma
        UNION SELECT r.id FROM ${side.invoices} r INNER JOIN own ON r.${side.replaces} = own.id),
      copied(id, root) AS (SELECT p.${pf.invoiceColumn}, family.root FROM family CROSS JOIN ${pf.table} p ON p.${pf.quoteColumn} = family.id WHERE p.${pf.invoiceColumn} IS NOT NULL
        UNION SELECT i.id, family.root FROM family CROSS JOIN ${pf.table} p ON p.${pf.quoteColumn} = family.id CROSS JOIN ${side.invoices} i ON i.${side.invoiceProforma} = p.id AND i.${side.party} = p.${side.party}
        UNION SELECT r.id, copied.root FROM ${side.invoices} r INNER JOIN copied ON r.${side.replaces} = copied.id),
      made(id, root) AS (SELECT id, (SELECT root FROM family) FROM own
        UNION SELECT copied.id, copied.root FROM copied CROSS JOIN ${side.invoices} i ON i.id = copied.id WHERE i.${side.invoiceOrder} IS NULL
        ${side.quoteColumn ? `UNION SELECT i.id, family.root FROM family CROSS JOIN ${side.invoices} i ON i.${side.quoteColumn} = family.id WHERE i.${side.invoiceOrder} IS NULL` : ""})
    SELECT ${invoiceColumns(side)}, si.${side.invoiceNumber} AS number, made.root AS quote_root, si.id IN (SELECT id FROM own) AS own
    FROM made CROSS JOIN ${side.invoices} si ON si.id = made.id
    WHERE si.document_status <> 'void'
      AND NOT EXISTS (SELECT 1 FROM ${side.invoices} r WHERE r.${side.replaces} = si.id AND r.document_status <> 'void')
      AND ${notFullyCredited(side)}
    ORDER BY si.created_at, si.rowid`).all({ quotes: JSON.stringify(source.quoteIds), proforma: source.proformaId ?? null }) as UnorderedInvoiceRow[];
}
export type UnorderedInvoiceRow = CountedInvoiceRow & { number: string; quote_root: string | null; own: number };

const documentInvoices = (target: Pick<OrderHeaderRow, "currency_code" | "subtotal_minor" | "base_subtotal_minor">, rows: readonly UnorderedInvoiceRow[]) =>
  invoicesForOrder(target, rows).map((invoice, index) => ({ ...invoice, number: rows[index].number, own: Boolean(rows[index].own) }));

export type DocumentInvoicing = { invoicing: OrderInvoicing; invoices: DocumentInvoice[]; /** A pro forma: the invoice it was itself copied to counts. */ copied: boolean };

/** How much of each quote without an order is invoiced, and by which invoices, by quote id. */
function listQuoteInvoicing(sqlite: Sqlite, side: OrderSide, quoteIds: readonly string[]) {
  const quotes = sqlite.prepare(`SELECT id, COALESCE(root_quote_id, id) AS root, currency_code, subtotal_minor, total_minor, amounts_include_tax, base_subtotal_minor
    FROM ${side.quote.table} WHERE id IN (SELECT value FROM json_each(?))`).all(JSON.stringify(quoteIds)) as (OrderHeaderRow & { root: string })[];
  const rows = Map.groupBy(unorderedInvoices(sqlite, side, { quoteIds }), (row) => row.quote_root);
  return new Map(quotes.map((quote): [string, DocumentInvoicing] => {
    const invoices = documentInvoices(quote, rows.get(quote.root) ?? []);
    return [quote.id, { invoices, invoicing: computeOrderInvoicing(amountsOf(quote), invoices), copied: false }];
  }));
}

export function getQuoteInvoicing(sqlite: Sqlite, side: OrderSide, quoteId: string): DocumentInvoicing {
  const invoicing = listQuoteInvoicing(sqlite, side, [quoteId]).get(quoteId);
  if (!invoicing) throw new Error("Quote not found.");
  return invoicing;
}

/**
 * Which of these quotes (a page of a list) can be turned into an order or
 * invoice, as their own pages offer it: in force, without an order, and (sales)
 * not invoiced in full by invoices of their own. `ordered`: those that have an
 * order, and can take a further one. One read each for all of them.
 */
export function convertibleQuotes(sqlite: Sqlite, side: OrderSide, quotes: readonly { id: string; status: string }[]): { convertible: Set<string>; ordered: Set<string> } {
  const inForce = quotes.filter(({ status }) => status === "sent" || status === "accepted").map(({ id }) => id);
  if (!inForce.length) return { convertible: new Set(), ordered: new Set() };
  const ordered = new Set(sqlite.prepare(`SELECT o.${side.quote.column} FROM ${side.orders} o WHERE o.${side.quote.column} IN (SELECT value FROM json_each(?)) AND ${inForceSql("o", side.orderStatus)}`)
    .pluck().all(JSON.stringify(inForce)) as string[]);
  const free = inForce.filter((id) => !ordered.has(id));
  if (!side.quoteColumn) return { convertible: new Set(free), ordered };
  const invoicing = listQuoteInvoicing(sqlite, side, free);
  return { convertible: new Set(free.filter((id) => leavesSomethingToInvoice(invoicing.get(id)!.invoicing))), ordered };
}

/**
 * The same for a pro forma without an order: its own invoice, and the other
 * invoices of its quote. A pro forma for a part of its quote lets those fall on
 * the rest of the quote first. It only shows what is invoiced: a pro forma can
 * always be copied again (owner, 18 December 2026).
 */
export function getProformaInvoicing(sqlite: Sqlite, side: OrderSide, proformaId: string): DocumentInvoicing {
  const { table, quoteColumn } = PROFORMA_COLUMNS[side.party];
  const proforma = loadDocument(sqlite, { table }, proformaId);
  const quoteId = sqlite.prepare(`SELECT ${quoteColumn} FROM ${table} WHERE id = ?`).pluck().get(proformaId) as string | null;
  const quote = quoteId ? loadDocument(sqlite, side.quote, quoteId) : null;
  let elsewhere = quote?.currency_code === proforma.currency_code ? Math.max(0, quote.subtotal_minor - proforma.subtotal_minor) : 0;
  const all = documentInvoices(proforma, unorderedInvoices(sqlite, side, { quoteIds: quoteId ? [quoteId] : [], proformaId }));
  const invoices = all.flatMap(({ own, ...invoice }): DocumentInvoice[] => {
    const aside = own ? 0 : Math.min(elsewhere, Math.max(0, invoice.subtotalMinor));
    if (!aside) return [invoice];
    elsewhere -= aside;
    const subtotalMinor = invoice.subtotalMinor - aside;
    return subtotalMinor > 0 ? [{ ...invoice, part: true, subtotalMinor, taxMinor: Math.round((invoice.taxMinor * subtotalMinor) / invoice.subtotalMinor) }] : [];
  });
  return { invoices, invoicing: computeOrderInvoicing(amountsOf(proforma), invoices), copied: all.some((invoice) => invoice.own) };
}

/**
 * The lines of the next invoice for a document that is not an order (a quote,
 * or a pro forma without an order), after what `counted` says is invoiced.
 */
export function documentInvoiceLinesInput(sqlite: Sqlite, side: OrderSide, document: OtherDocument, source: OrderForInvoice, choice: OrderInvoiceChoice, counted: DocumentInvoicing) {
  const header = loadDocument(sqlite, document, source.order.id);
  const minorUnit = documentCurrencyMinorUnit(sqlite, header.currency_code);
  return plannedInvoiceLinesInput(sqlite, document, header, source, choice, {
    invoicing: counted.invoicing,
    minorUnit,
    ...(counted.invoices.some((invoice) => invoice.part) ? { leftPerLine: null, inParts: true } : linesLeftOnOrder(sqlite, side, header, source.lines, minorUnit, counted.invoices)),
  });
}

/**
 * The lines (and discount on the total) of an invoice for goods received on an
 * order: see `planInvoiceForQuantities`. `part` says which of the parts a line
 * is for.
 */
export function receivedInvoiceLinesInput(sqlite: Sqlite, side: OrderSide, source: OrderForInvoice, parts: readonly ReceivedPart[], earlier: readonly EarlierGoods[]) {
  const order = loadOrder(sqlite, side, source.order.id);
  if (!order) throw new Error("Order not found.");
  const minorUnit = documentCurrencyMinorUnit(sqlite, order.currency_code);
  const { invoicing, invoices } = invoicingOf(sqlite, side, order);
  return receivedLinesInput(sqlite, { lineTable: side.orderLines, lineParent: side.orderLineOrder, selfAssessable: side.selfAssessable }, order, source, parts, earlier, {
    invoicing,
    minorUnit,
    ...linesLeftOnOrder(sqlite, side, order, source.lines, minorUnit, invoices),
  });
}

/** The same for goods received on a quote: its lines are priced as if nothing were invoiced yet (the form names the invoices there are). */
export function documentReceivedLinesInput(sqlite: Sqlite, document: OtherDocument, source: OrderForInvoice, parts: readonly ReceivedPart[]) {
  const header = loadDocument(sqlite, document, source.order.id);
  return receivedLinesInput(sqlite, document, header, source, parts, [], { invoicing: computeOrderInvoicing(amountsOf(header), []), minorUnit: documentCurrencyMinorUnit(sqlite, header.currency_code), leftPerLine: null });
}

function receivedLinesInput(sqlite: Sqlite, document: { lineTable: string; lineParent: string; selfAssessable: boolean }, order: OrderHeaderRow, source: OrderForInvoice, parts: readonly ReceivedPart[], earlier: readonly EarlierGoods[], context: InvoicingContext) {
  const plan = planInvoiceForQuantities(linesForInvoicing(sqlite, document, order.id, source.lines), { subtotalMinor: order.subtotal_minor, totalMinor: order.total_minor }, context.invoicing, parts, {
    minorUnit: context.minorUnit,
    amountsIncludeTax: Boolean(order.amounts_include_tax),
    documentDiscount: normalizeDocumentDiscount(order.document_discount_type, order.document_discount_value),
    leftPerLine: context.leftPerLine,
    inParts: context.inParts,
    earlier,
  });
  const inputs = new Map(pricedLinesToInput(source.lines, source.order.currencyCode, { minorUnit: context.minorUnit }).map((input, index) => [source.lines[index].id, input]));
  return {
    lines: plan.lines.map((line) => ({ part: line.part, input: withPlannedAmounts({ ...inputs.get(line.orderLineId)!, discountType: line.discountType }, { ...line, part: undefined }, source.order.currencyCode, context.minorUnit) })),
    ...discountInput(plan.documentDiscount),
    /** What an advance took off, and what the lines come to before VAT. */
    advanceMinor: plan.advanceMinor,
    subtotalMinor: plan.subtotalMinor,
  };
}

const discountInput = (discount: { type: "none" | "percentage" | "fixed"; value: string }) => ({
  documentDiscountType: discount.type,
  documentDiscountValue: discount.type === "none" ? "" : discount.value,
});

const withPlannedAmounts = (input: PricedLineInput, planned: PlannedInvoiceLine & { alreadyInvoicedMinor?: number }, currencyCode: string, minorUnit: number): PricedLineInput => ({
  ...input,
  ...linePartInput({ partQuantityMicros: planned.part?.quantityMicros, partUnitPriceMinor: planned.part?.unitPriceMinor, alreadyInvoicedMinor: planned.alreadyInvoicedMinor }, minorUnit),
  quantity: quantityMicrosToInput(planned.quantityMicros),
  unitPrice: minorToDecimalString(planned.unitPriceMinor, currencyCode, minorUnit),
  discountValue: input.discountType === "none" ? "0" : planned.discountValue,
});

/** Stored lines with what the invoicing maths needs: rates, VAT grouping and the key that finds them on invoices. */
function linesForInvoicing(sqlite: Sqlite, document: { lineTable: string; lineParent: string; selfAssessable: boolean }, documentId: string, lines: OrderForInvoice["lines"]): OrderLineForInvoicing[] {
  const rates = new Map((sqlite.prepare(`SELECT ol.id, tc.rate_basis_points, tc.vat_category FROM ${document.lineTable} ol
      INNER JOIN tax_codes tc ON tc.id = ol.tax_code_id WHERE ol.${document.lineParent} = ?`).all(documentId) as { id: string; rate_basis_points: number; vat_category: string | null }[])
    .map((row) => [row.id, row]));
  return lines.map((line) => {
    const rate = rates.get(line.id);
    const rateBasisPoints = rate?.rate_basis_points ?? 0;
    const selfAssessed = document.selfAssessable && isSelfAssessedVatCategory(rate?.vat_category ?? "");
    return {
      id: line.id,
      quantityMicros: line.quantityMicros,
      unitPriceMinor: line.unitPriceMinor,
      discountType: discountKind(line.discountType),
      discountValue: line.discountValue ?? "0",
      rateBasisPoints,
      selfAssessed,
      vatGroupKey: `${rate?.vat_category ?? ""}|${rateBasisPoints}|${selfAssessed ? "self" : "charged"}`,
      matchKey: lineMatchKey(line.itemId, line.description),
    };
  });
}

function plannedInvoiceLinesInput(
  sqlite: Sqlite,
  document: { lineTable: string; lineParent: string; selfAssessable: boolean },
  order: OrderHeaderRow,
  source: OrderForInvoice,
  choice: OrderInvoiceChoice,
  context: InvoicingContext,
) {
  const { invoicing, minorUnit } = context;
  const lines = linesForInvoicing(sqlite, document, order.id, source.lines);
  // The same plain-number rule as the dialog: "40", "12.5", "5,000.00" (not "1e3", "40%" or text).
  const number = parsePositiveNumber(String(choice.value ?? "").slice(0, 40)) ?? Number.NaN;
  const discount = normalizeDocumentDiscount(order.document_discount_type, order.document_discount_value);
  const plan = planOrderInvoice(lines, { subtotalMinor: order.subtotal_minor, totalMinor: order.total_minor }, invoicing, {
    mode: choice.mode,
    percentage: choice.mode === "percentage" ? number : undefined,
    amountMinor: choice.mode === "amount" ? (Number.isFinite(number) ? Math.round(number * 10 ** minorUnit) : 0) : undefined,
    amountIncludesVat: Boolean(choice.amountIncludesVat),
  }, { minorUnit, amountsIncludeTax: Boolean(order.amounts_include_tax), documentDiscount: discount, leftPerLine: context.leftPerLine, inParts: context.inParts });

  const planned = new Map(plan.lines.map((line) => [line.orderLineId, line]));
  const inputs = pricedLinesToInput(source.lines, source.order.currencyCode, { minorUnit });
  const inputLines = source.lines.flatMap((line, index) => {
    const part = planned.get(line.id);
    return part ? [withPlannedAmounts(inputs[index], part, source.order.currencyCode, minorUnit)] : [];
  });
  return {
    /** What the invoice comes to: net, VAT and total. */
    preview: { net: plan.subtotalMinor, vat: plan.totalMinor - plan.subtotalMinor, total: plan.totalMinor },
    lines: inputLines,
    ...discountInput(plan.documentDiscount),
  };
}
