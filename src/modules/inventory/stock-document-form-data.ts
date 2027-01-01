import { supplierPaperNameSql } from "@/modules/documents/record-names";
import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import { carryLineFields, lineFieldsOf } from "@/modules/custom-fields/carry-custom-fields";
import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { hasActionPermission } from "@/core/permissions/permissions";
import { quantityMicrosToInput, roundMinorRatio } from "@/modules/accounting/calculations/money";
import { getBaseCurrency } from "@/modules/currency/currency";
import { minorToCurrencyInput } from "@/modules/currency/conversion";
import { listCustomers } from "@/modules/customers/customer-service";
import { documentSectionsInputOf } from "@/modules/document-sections/sections";
import { getTermsSectionOptions } from "@/modules/document-sections/terms-settings-service";
import { deliveryJob, deliveryNoteLinks, goodsReceiptLinks, knownOf, madeMeanwhile, orderSince, type JobLinks } from "@/modules/documents/engine/job-documents";
import { capToOrder, getOrderFulfilment, PURCHASE_FULFILMENT, quoteLinesFulfilment, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { liveOrderOfQuote } from "@/modules/documents/engine/order-invoicing";
import { formattedDescription } from "@/modules/documents/line-description";
import { getDocumentFormExtras, getLineCustomFieldsForForm } from "@/modules/documents/document-form-extras";
import { getFormDefaults } from "@/modules/form-defaults/form-defaults-service";
import { listProjectOptions } from "@/modules/projects/project-service";
import { listAllSuppliers } from "@/modules/suppliers/supplier-service";
import type { DeliveryNoteInput } from "./delivery-note-input";
import { getDeliverySourceLines } from "./delivery-note-service";
import type { GoodsReceiptInput } from "./goods-receipt-input";
import { goodsReceiptLinesFromSource } from "./goods-receipt-service";
import { listInventoryItemOptions } from "./inventory-item-service";
import { maySeeCosts, withoutCosts } from "./item-costs";
import { hasMovedStock } from "@/modules/documents/engine/stock-document-engine";
import { itemLineText } from "./item-line-text";
import { keepsStock } from "./stock-use";
import { getDefaultInventoryLocation, listInventoryLocations, usesInventoryLocations } from "./inventory-location-service";
import type { StockDocumentKind, StockDocumentLinkOption, StockDocumentLinks } from "./stock-document-form";

/** The document a new delivery note or goods receipt is made from. */
export type StockDocumentSource = { quoteId?: string; orderId?: string; invoiceId?: string; itemId?: string; /** The customer or supplier, where no document says it. */ partyId?: string };

type SourceTable = { table: string; number: string; date: string; status: string; linkable: readonly string[]; /** Has revisions: only the one in force is offered. */ revised?: boolean };
const SOURCES: Record<StockDocumentKind, { party: string; quote: SourceTable; order: SourceTable; invoice: SourceTable }> = {
  "delivery-note": {
    party: "customer_id",
    quote: { table: "sales_quotes", number: "quote_number", date: "quote_date", status: "document_status", linkable: ["draft", "sent", "accepted"], revised: true },
    order: { table: "sales_orders", number: "order_number", date: "order_date", status: "document_status", linkable: ["active", "completed"] },
    invoice: { table: "sales_invoices", number: "invoice_number", date: "invoice_date", status: "document_status", linkable: ["posted"] },
  },
  "goods-receipt": {
    party: "supplier_id",
    quote: { table: "purchase_quotes", number: supplierPaperNameSql("purchase_quotes", "quote_number"), date: "quote_date", status: "document_status", linkable: ["draft", "sent", "accepted"], revised: true },
    order: { table: "purchase_orders", number: "order_number", date: "date", status: "status", linkable: ["issued", "closed"] },
    invoice: { table: "purchase_invoices", number: purchaseDocumentNameSql("purchase_invoices"), date: "invoice_date", status: "document_status", linkable: ["posted"] },
  },
};

/** What a saved document uses: shown by name, also when it was made inactive since. */
type UsedRecords = { customerId?: string; supplierId?: string; projectId?: string; locationId?: string; lines: readonly { itemId?: string; projectId?: string }[] };

type Linked = { quoteId?: string; orderId?: string; invoiceId?: string };
/** Without a customer or supplier the newest are offered: choosing one of them chooses the party. */
const NEWEST = 200;

/** The quotes, orders and invoices of one party that can be linked; `linked`: already linked, offered whatever their status. */
function linkOptions(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], kind: StockDocumentKind, partyId: string, linked: Linked = {}): StockDocumentLinks {
  const { party, quote, order, invoice } = SOURCES[kind];
  const links = (source: SourceTable, linkedId?: string) =>
    sqlite
      .prepare(`SELECT id, ${source.number} AS number, ${source.date} AS date, ${party} AS partyId FROM ${source.table}
        WHERE (${source.status} IN (SELECT value FROM json_each(@linkable)) ${source.revised ? "AND is_latest_revision = 1" : ""} AND (@party = '' OR ${party} = @party)) OR id = @linked
        ORDER BY id = @linked DESC, ${source.date} DESC, created_at DESC, rowid DESC LIMIT @most`)
      .all({ linkable: JSON.stringify(source.linkable), party: partyId, linked: linkedId ?? "", most: partyId ? -1 : NEWEST }) as StockDocumentLinkOption[];
  return { quotes: links(quote, linked.quoteId), orders: links(order, linked.orderId), invoices: links(invoice, linked.invoiceId) };
}

/** Those of another customer or supplier, when one is chosen on the form. */
export function getStockDocumentLinks(kind: StockDocumentKind, businessId: string, userId: string, partyId: string): StockDocumentLinks {
  assertMutationPermission(businessId, userId, kind === "delivery-note" ? "delivery-notes" : "goods-receipts", "view");
  return linkOptions(getBusinessDb(businessId, userId).sqlite, kind, partyId);
}

/** Lists the form of either document picks from. `linked`: documents already linked, offered whatever their status. */
export function getStockDocumentFormOptions(kind: StockDocumentKind, businessId: string, userId: string, linked: Linked = {}, documentId?: string, used?: UsedRecords) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const partyId = used?.customerId || used?.supplierId || "";
  const movedStock = Boolean(documentId && hasMovedStock(sqlite, kind === "delivery-note" ? "delivery_note" : "goods_receipt", documentId));
  const parties = kind === "delivery-note" ? listCustomers(businessId, userId, true) : listAllSuppliers(businessId, userId);
  return {
    parties: parties.map(({ id, name, isActive }) => ({ id, name, isActive })),
    items: listInventoryItemOptions(businessId, userId, used?.lines.map((line) => line.itemId || null)).map(({ id, sku, name, description, salesPriceMinor, purchasePriceMinor, trackStock }) => ({ id, sku, name, description, salesPriceMinor, purchasePriceMinor, trackStock })),
    locations: listInventoryLocations(businessId, userId).filter((location) => location.is_active || location.id === used?.locationId).map(({ id, code, name }) => ({ id, code, name })),
    usesLocations: usesInventoryLocations(businessId, userId),
    projects: listProjectOptions(businessId, userId, used && [used.projectId || null, ...used.lines.map((line) => line.projectId || null)]),
    links: linkOptions(sqlite, kind, partyId, linked),
    termsOptions: getTermsSectionOptions(businessId, userId),
    /** Off: nothing on the form speaks of stock, and the document is proof only. */
    stockKept: movedStock || keepsStock(businessId, userId),
    movedStock,
    /** Without the right to post in Inventory the document is recorded without moving stock. */
    stockAvailable: hasActionPermission(businessId, userId, "inventory", "post"),
    currencies: sqlite.prepare("SELECT code, minor_unit AS minorUnit FROM currencies").all() as { code: string; minorUnit: number }[],
    baseCurrency: getBaseCurrency(sqlite).code,
    formExtras: getDocumentFormExtras(businessId, userId, kind, documentId, documentId ? [] : [madeFrom(kind, linked)]),
    lineCustomFields: getLineCustomFieldsForForm(businessId, userId, kind === "delivery-note" ? "delivery_note_line" : "goods_receipt_line").definitions,
  };
}

/** The one document a new note is made from: the nearest. */
const madeFrom = (kind: StockDocumentKind, { quoteId, orderId, invoiceId }: { quoteId?: string; orderId?: string; invoiceId?: string }) => {
  const [quote, order, invoice] = kind === "delivery-note" ? (["sales-quote", "sales-order", "sales-invoice"] as const) : (["purchase-quote", "purchase-order", "purchase-invoice"] as const);
  return invoiceId ? { documentType: invoice, documentId: invoiceId } : orderId ? { documentType: order, documentId: orderId } : { documentType: quote, documentId: quoteId };
};

type SourceHeader = {
  party_id: string;
  project_id: string | null;
  reference: string | null;
  subject: string | null;
  content_sections: string | null;
  currency_code: string;
};

function sourceHeader(kind: StockDocumentKind, businessId: string, userId: string, source: StockDocumentSource) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { party, ...tables } = SOURCES[kind];
  const [table, id] = source.invoiceId ? [tables.invoice, source.invoiceId] : source.orderId ? [tables.order, source.orderId] : source.quoteId ? [tables.quote, source.quoteId] : [null, null];
  if (!table) return null;
  return (sqlite.prepare(`SELECT *, ${party} AS party_id FROM ${table.table} WHERE id = ?`).get(id) as (SourceHeader & Record<string, string | null>) | undefined) ?? null;
}

function newDocument(kind: StockDocumentKind, businessId: string, userId: string) {
  return {
    date: getBusinessTodayIso(),
    locationId: getDefaultInventoryLocation(businessId, userId)?.id ?? "",
    updatesStock: keepsStock(businessId, userId) && hasActionPermission(businessId, userId, "inventory", "post"),
    notes: getFormDefaults(businessId, userId, kind).defaultNotes ?? "",
    termsSections: [],
  };
}

/** A new delivery note: blank, or what is still to deliver of a quote, order or invoice (its free-text lines and sections too). */
export function newDeliveryNoteInput(businessId: string, userId: string, source: StockDocumentSource): DeliveryNoteInput {
  const { sqlite } = getBusinessDb(businessId, userId);
  const header = sourceHeader("delivery-note", businessId, userId, source);
  const currencyCode = header?.currency_code ?? getBaseCurrency(sqlite).code;
  const minorUnit = (sqlite.prepare("SELECT minor_unit AS n FROM currencies WHERE code = ?").get(currencyCode) as { n: number } | undefined)?.n ?? 2;
  const lines = header ? carryLineFields(businessId, userId, "delivery_note_line", deliverableLines(businessId, userId, source)) : [];
  const item = source.itemId ? listInventoryItemOptions(businessId, userId).find((entry) => entry.id === source.itemId) : undefined;
  // Prices follow for people who may see them (a storekeeper gets the quantities only).
  const links = {
    salesQuoteId: source.quoteId ?? header?.quote_id ?? header?.sales_quote_id ?? "",
    salesOrderId: source.orderId ?? header?.sales_order_id ?? "",
    salesInvoiceId: source.invoiceId ?? "",
  };
  const withPrices = hasActionPermission(businessId, userId, "sales", "view");
  return {
    ...newDocument("delivery-note", businessId, userId),
    customerId: header?.party_id ?? source.partyId ?? "",
    ...links,
    currencyCode,
    // On a quote the reference is the customer's enquiry number, not their PO.
    reference: source.quoteId ? "" : (header?.reference ?? ""),
    projectId: header?.project_id ?? "",
    ...documentSectionsInputOf({ contentSections: header?.content_sections, subject: header?.subject }),
    ...(header ? { known: knownOf(deliveryJob(sqlite, SALES_FULFILMENT, deliveryNoteLinks(links))) } : {}),
    lines: lines.length
      ? lines.map((line) => ({
          itemId: line.itemId ?? "",
          description: line.description,
          ...formattedDescription(line),
          quantity: quantityMicrosToInput(line.leftMicros),
          // Per unit before VAT, after the line's discounts.
          unitPrice: withPrices ? minorToCurrencyInput(roundMinorRatio(BigInt(line.netMinor) * BigInt(10_000), BigInt(line.quantityMicros)), minorUnit) : "",
          projectId: line.projectId ?? "",
          salesInvoiceLineId: line.invoiceLineId ?? "",
          customFields: line.customFields,
        }))
      : [{ itemId: item?.id ?? "", description: item ? itemLineText(item) : "", quantity: "1", unitPrice: "", projectId: "", salesInvoiceLineId: "" }],
  };
}

/** What is still to deliver of a quote, order or invoice, free text included. */
export function deliverableLines(businessId: string, userId: string, source: StockDocumentSource) {
  const { sqlite } = getBusinessDb(businessId, userId);
  type Row = { id: string; item_id: string | null; description: string; description_rich: string | null; quantity_micros: number; net_amount_minor: number; project_id: string | null };
  const read = (table: string, parent: string, id: string) =>
    sqlite.prepare(`SELECT id, item_id, description, description_rich, quantity_micros, net_amount_minor, project_id FROM ${table} WHERE ${parent} = ? ORDER BY position`).all(id) as Row[];
  let rows: Row[];
  let done = new Map<string, number>();
  if (source.invoiceId) {
    const invoiced = getDeliverySourceLines(businessId, userId, source.invoiceId) as (Omit<Row, "id"> & { source_line_id: string; completed_micros: number })[];
    rows = invoiced.map((row) => ({ ...row, id: row.source_line_id }));
    done = new Map(invoiced.map((row) => [row.source_line_id, row.completed_micros]));
  } else if (source.orderId) {
    rows = read("sales_order_lines", "order_id", source.orderId);
    done = getOrderFulfilment(sqlite, SALES_FULFILMENT, source.orderId).doneByLine;
  } else {
    rows = read("sales_quote_lines", "quote_id", source.quoteId!);
    done = quoteLinesFulfilment(sqlite, SALES_FULFILMENT, source.quoteId!);
  }
  const left = rows.map((row) => ({ row, itemId: row.item_id, description: row.description, left: row.quantity_micros - (done.get(row.id) ?? 0) }));
  const fields = lineFieldsOf(sqlite, source.invoiceId ? "sales_invoice_line" : source.orderId ? "sales_order_line" : "sales_quote_line", rows.map((row) => row.id));
  return (source.invoiceId ? capToOrder(sqlite, SALES_FULFILMENT, source.invoiceId, left) : left)
    .map(({ row, left: leftMicros }) => ({
      itemId: row.item_id,
      description: row.description,
      descriptionRich: row.description_rich,
      projectId: row.project_id,
      netMinor: row.net_amount_minor,
      quantityMicros: row.quantity_micros,
      leftMicros,
      invoiceLineId: source.invoiceId ? row.id : null,
      customFields: fields.get(row.id),
    }))
    .filter((line) => line.leftMicros > 0);
}

/** A new goods receipt: blank, or what is still to receive of a purchase quote, order or bill. */
export function newGoodsReceiptInput(businessId: string, userId: string, source: StockDocumentSource): GoodsReceiptInput {
  const { sqlite } = getBusinessDb(businessId, userId);
  const header = sourceHeader("goods-receipt", businessId, userId, source);
  const lines = header ? goodsReceiptLinesFromSource(businessId, userId, source.invoiceId ? { invoiceId: source.invoiceId } : source.orderId ? { orderId: source.orderId } : { quoteId: source.quoteId }) : [];
  const item = source.itemId ? listInventoryItemOptions(businessId, userId).find((entry) => entry.id === source.itemId) : undefined;
  const minorUnit = getBaseCurrency(sqlite).minor_unit;
  const links = {
    purchaseQuoteId: source.quoteId ?? header?.purchase_quote_id ?? "",
    purchaseOrderId: source.orderId ?? header?.purchase_order_id ?? "",
    purchaseInvoiceId: source.invoiceId ?? "",
  };
  const input: GoodsReceiptInput = {
    ...newDocument("goods-receipt", businessId, userId),
    supplierId: header?.party_id ?? source.partyId ?? "",
    ...links,
    ...(header ? { known: knownOf(deliveryJob(sqlite, PURCHASE_FULFILMENT, goodsReceiptLinks(links))) } : {}),
    // The supplier's delivery note number is not on our documents.
    reference: "",
    projectId: header?.project_id ?? "",
    ...documentSectionsInputOf({ contentSections: header?.content_sections, subject: header?.subject }),
    lines: lines.length
      ? lines
      : [{ itemId: item?.id ?? "", description: item ? itemLineText(item) : "", quantity: "1", unitCost: minorToCurrencyInput(item?.purchasePriceMinor ?? 0, minorUnit), projectId: "", purchaseOrderLineId: "", purchaseInvoiceLineId: "" }],
  };
  return maySeeCosts(businessId, userId) ? input : withoutCosts(input);
}

/** The way on after a save that was stopped because goods of its source went out or came in meanwhile (`madeMeanwhile`). */
export function stockDocumentMeanwhile(kind: StockDocumentKind, businessId: string, userId: string, links: JobLinks, error: unknown) {
  const sales = kind === "delivery-note";
  const side = sales ? SALES_FULFILMENT : PURCHASE_FULFILMENT;
  const { sqlite } = getBusinessDb(businessId, userId);
  return madeMeanwhile<never, undefined>(error, sales ? "Nothing is left to deliver." : "Nothing is left to receive.", () => {
    const partyId = links.quoteId ? (sqlite.prepare(`SELECT ${side.order.party} FROM ${side.quote.table} WHERE id = ?`).pluck().get(links.quoteId) as string) : "";
    const order = orderSince(sqlite, side, links.invoiceId ? null : liveOrderOfQuote(sqlite, side.order, links.quoteId ?? null, partyId).orderId, links.orderId);
    const orderId = links.orderId || order?.id;
    const source = links.invoiceId ? { invoiceId: links.invoiceId } : orderId ? { orderId } : { quoteId: links.quoteId ?? undefined };
    const left = sales ? deliverableLines(businessId, userId, source).length : goodsReceiptLinesFromSource(businessId, userId, source).length;
    const { lines } = sales ? newDeliveryNoteInput(businessId, userId, source) : newGoodsReceiptInput(businessId, userId, source);
    return { order, fill: left ? { lines: lines as never[] } : null };
  });
}
