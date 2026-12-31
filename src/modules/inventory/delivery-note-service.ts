import { takeOutOfBooks } from "@/modules/accounting/services/void-day-service";
import { assertPostDraftPermission } from "@/core/permissions/mutation-permissions";
import { goodsMicrosSql } from "@/modules/documents/line-part";
import { formattedDescription, storedFormattedDescription } from "@/modules/documents/line-description";
import type { BaseStoredLine } from "@/modules/documents/document-types";
import { getBusinessDb } from "@/core/db/business";
import {
  addMinor,
  quantityMicrosToInput,
} from "@/modules/accounting/calculations/money";
import { postTransaction, type JournalLineInput } from "@/modules/accounting/services/posting-service";
import {
  effectiveProjectId,
  validateProjectReferences,
} from "@/modules/projects/project-validation";
import { customFieldValuesForEntitiesInDb } from "@/modules/custom-fields/custom-field-service";
import {
  deleteStockDocument,
  saveStockDocument,
  voidStockDocument,
  type StockDocumentConfig,
  type StockDocumentHeader,
  type StockLine,
  hasMovedStock,
  stockDocumentEditLock,
} from "@/modules/documents/engine/stock-document-engine";
import { deliveryNoteInputSchema, type DeliveryNoteInput } from "./delivery-note-input";
import { canBeInvoiced, suppliedOnInvoice } from "@/modules/documents/engine/invoice-deliveries";
import { keptRecords } from "@/modules/documents/engine/kept-records";
import { assertKnowsJob, deliveryJob, deliveryNoteLinks } from "@/modules/documents/engine/job-documents";
import { SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { assertInvoiceOfOrder, assertLinkedDocument, assertLinkedInvoice, assertLinkedQuote, matchSourceLines } from "./stock-document-links";
import type { InventoryDocumentIntent } from "./inventory-document";
import { USES_LOCATIONS_SQL } from "./inventory-location-service";
import {
  averageUnitCostMicros,
  getStockBalance,
  insertInventoryMovement,
  issueValueMinor,
} from "./inventory-valuation";
import { getBaseCurrency, getCurrency } from "@/modules/currency/currency";
import { minorToCurrencyInput, parseCurrencyAmountToMinor } from "@/modules/currency/conversion";
import { documentSectionColumns, documentSectionsInputOf } from "@/modules/document-sections/sections";

export type { InventoryDocumentIntent } from "./inventory-document";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

type StoredLine = BaseStoredLine & {
  id: string;
  itemId: string | null;
  description: string;
  quantityMicros: number;
  /** Per unit in the note's currency; null when the note carries no prices. */
  pricePerUnitMinor: number | null;
  projectId: string | null;
  salesInvoiceLineId: string | null;
  lineIndex: number;
};

type ItemAccounts = {
  name: string;
  unit_name: string;
  inventory_asset_account_id: string;
  cost_of_sales_account_id: string;
};

type DeliveryNoteData = ReturnType<typeof deliveryNoteInputSchema.parse>;

function postDelivery(
  sqlite: Sqlite,
  delivery: StockDocumentHeader,
  lines: readonly StockLine<StoredLine>[],
  replace: boolean,
) {
  const location = sqlite
    .prepare(`SELECT name FROM inventory_locations WHERE id = ? AND ${USES_LOCATIONS_SQL}`)
    .get(delivery.locationId) as { name: string } | undefined;
  for (const line of lines) {
    const item = itemAccounts(sqlite, line.itemId);
    const balance = getStockBalance(sqlite, line.itemId, delivery.locationId);
    if (line.quantityMicros > balance.quantityMicros) {
      throw new Error(
        `Cannot deliver ${quantityMicrosToInput(line.quantityMicros)} ${item.unit_name} of ${item.name}. `
        + `Only ${quantityMicrosToInput(balance.quantityMicros)} ${item.unit_name} are available`
        + `${location ? ` at ${location.name}` : ""}. Untick "Update stock" to deliver without changing stock.`,
      );
    }
    const value = issueValueMinor(balance, line.quantityMicros);
    const projectId = effectiveProjectId(line.projectId, delivery.projectId);
    insertInventoryMovement(sqlite, {
      date: delivery.date,
      itemId: line.itemId,
      locationId: delivery.locationId,
      movementType: "delivery",
      quantityDeltaMicros: -line.quantityMicros,
      unitCostMicros: averageUnitCostMicros(value, line.quantityMicros),
      valueDeltaMinor: -value,
      sourceType: "delivery_note",
      sourceId: delivery.id,
      sourceLineId: line.id,
      projectId,
      description: delivery.number,
      createdAt: delivery.createdAt,
    });
  }
  postCostOfSales(sqlite, delivery, replace);
}

/** An item's accounts, or why it can't be delivered. */
function itemAccounts(sqlite: Sqlite, itemId: string): ItemAccounts {
  const item = sqlite.prepare(`
    SELECT name, (SELECT u.code FROM units_of_measure u WHERE u.id = inventory_items.unit_id) AS unit_name, inventory_asset_account_id, cost_of_sales_account_id
    FROM inventory_items
    WHERE id = ?
  `).get(itemId) as ItemAccounts | undefined;
  if (!item?.inventory_asset_account_id) throw new Error("Inventory asset account is not configured.");
  if (!item.cost_of_sales_account_id) throw new Error(`Cost of Sales account is not configured for ${item.name}.`);
  return item;
}

/** The journal of what the delivery's movements took out of stock. */
function postCostOfSales(sqlite: Sqlite, delivery: StockDocumentHeader, replace: boolean) {
  const cogs = new Map<string, { accountId: string; projectId: string | null; amount: number }>();
  const assets = new Map<string, number>();
  const movements = sqlite.prepare("SELECT item_id AS itemId, -value_delta_minor AS value, project_id AS projectId FROM inventory_movements WHERE source_type = 'delivery_note' AND source_id = ? ORDER BY rowid")
    .all(delivery.id) as { itemId: string; value: number; projectId: string | null }[];
  for (const { itemId, value, projectId } of movements) {
    const item = itemAccounts(sqlite, itemId);
    const cogsKey = `${item.cost_of_sales_account_id}\u0000${projectId ?? ""}`;
    const currentCogs = cogs.get(cogsKey);
    cogs.set(cogsKey, {
      accountId: item.cost_of_sales_account_id,
      projectId,
      amount: addMinor([currentCogs?.amount ?? 0, value]),
    });
    assets.set(
      item.inventory_asset_account_id,
      addMinor([assets.get(item.inventory_asset_account_id) ?? 0, value]),
    );
  }

  const journalLines: JournalLineInput[] = [];
  for (const group of cogs.values()) {
    if (group.amount > 0) {
      journalLines.push({
        accountId: group.accountId,
        description: `Cost of Sales for ${delivery.number}`,
        debitMinor: group.amount,
        projectId: group.projectId,
        reference: delivery.number,
      });
    }
  }
  for (const [accountId, amount] of assets) {
    if (amount > 0) {
      journalLines.push({
        accountId,
        description: `Inventory issued for ${delivery.number}`,
        creditMinor: amount,
        reference: delivery.number,
      });
    }
  }
  if (!journalLines.length) {
    // Nothing of value left the stock (no items, stock not updated, or stock without a cost): no journal, and none left from before an edit.
    if (replace) {
      sqlite.prepare("DELETE FROM journal_lines WHERE journal_entry_id IN (SELECT id FROM journal_entries WHERE source_type = 'delivery_note' AND source_id = ?)").run(delivery.id);
      sqlite.prepare("DELETE FROM journal_entries WHERE source_type = 'delivery_note' AND source_id = ?").run(delivery.id);
    }
    return;
  }
  postTransaction(sqlite, {
    sourceType: "delivery_note",
    sourceId: delivery.id,
    date: delivery.date,
    description: `Delivery Note ${delivery.number}`,
    lines: journalLines,
    replace,
  });
}

/** Decimals of a note's currency (the business's own when it names none). */
function currencyMinorUnitOf(sqlite: Sqlite, code: string | null | undefined): number {
  const row = code ? (sqlite.prepare("SELECT minor_unit FROM currencies WHERE code = ?").get(code) as { minor_unit: number } | undefined) : undefined;
  return row?.minor_unit ?? getBaseCurrency(sqlite).minor_unit;
}

const deliveryNoteDocument: StockDocumentConfig<DeliveryNoteData, StoredLine> = {
  sourceType: "delivery_note",
  label: "Delivery Note",
  pluralLabel: "Delivery Notes",
  lockLabel: "Delivery note",
  schema: deliveryNoteInputSchema,
  table: "delivery_notes",
  numberColumn: "delivery_number",
  numbering: "deliveryNote",
  scope: "delivery-notes",
  lines: {
    table: "delivery_note_lines",
    parentColumn: "delivery_note_id",
    columns: {
      item_id: (line) => line.itemId,
      description: (line) => line.description,
      description_rich: storedFormattedDescription,
      quantity_micros: (line) => line.quantityMicros,
      unit_price_minor: (line) => line.pricePerUnitMinor,
      project_id: (line) => line.projectId,
      sales_invoice_line_id: (line) => line.salesInvoiceLineId,
      position: (line) => line.lineIndex,
    },
  },
  direction: "out",
  movementType: "delivery",
  missingMovementMessage: "The original Delivery movement could not be found.",
  headerColumns: (data) => ({
    customer_id: data.customerId,
    sales_quote_id: data.salesQuoteId || null,
    sales_order_id: data.salesOrderId || null,
    sales_invoice_id: data.salesInvoiceId || null,
    currency_code: data.currencyCode || null,
    date: data.date,
    location_id: data.locationId || null,
    updates_stock: data.updatesStock ? 1 : 0,
    reference: data.reference || null,
    subject: data.subject || null,
    project_id: data.projectId || null,
    notes: data.notes || null,
    ...documentSectionColumns(data),
  }),
  validateHeader(sqlite, data, documentId) {
    const customer = sqlite.prepare("SELECT id FROM customers WHERE id = ?").get(data.customerId);
    if (!customer) throw new Error("Choose a customer.");
    const linked = { party: "customer_id", partyId: data.customerId, status: "document_status" } as const;
    if (data.salesQuoteId) assertLinkedQuote(sqlite, { ...linked, id: data.salesQuoteId, table: "sales_quotes", label: "sales quote" }, { table: "delivery_notes", column: "sales_quote_id", id: documentId });
    if (data.salesOrderId) assertLinkedDocument(sqlite, { ...linked, id: data.salesOrderId, table: "sales_orders", allowed: ["active", "completed"], label: "sales order" });
    if (data.salesInvoiceId) assertLinkedInvoice(sqlite, { ...linked, id: data.salesInvoiceId, table: "sales_invoices", label: "sales invoice" }, { table: "delivery_notes", column: "sales_invoice_id", id: documentId });
    assertInvoiceOfOrder(sqlite, "sales_invoices", data.salesInvoiceId, data.salesOrderId);
    const kept = keptRecords(sqlite, [["delivery_notes", documentId], ["sales_quotes", data.salesQuoteId], ["sales_orders", data.salesOrderId], ["sales_invoices", data.salesInvoiceId]]);
    if (data.currencyCode && !kept.currencyCodes.includes(data.currencyCode)) getCurrency(sqlite, data.currencyCode, true);
    validateProjectReferences(sqlite, {
      headerProjectId: data.projectId,
      lineProjectIds: data.lines.map((line) => line.projectId),
      keptProjectIds: kept.projectIds,
    });
    if (!documentId && data.known) assertKnowsJob(deliveryJob(sqlite, SALES_FULFILMENT, deliveryNoteLinks(data)), data.known, deliveryNoteLinks(data));
  },
  prepareLine: (line, base, sqlite, data) => ({
    ...base,
    pricePerUnitMinor: line.unitPrice ? parseCurrencyAmountToMinor(line.unitPrice, currencyMinorUnitOf(sqlite, data.currencyCode), "Unit price") : null,
    unitPriceMinor: 0,
    netAmountMinor: 0,
    taxCodeId: "",
    taxAmountMinor: 0,
    grossAmountMinor: 0,
    salesInvoiceLineId: line.salesInvoiceLineId || null,
  }),
  validateSources(sqlite, data, lines) {
    matchSourceLines(sqlite, { table: "sales_invoice_lines", parent: "invoice_id", id: data.salesInvoiceId }, lines, "salesInvoiceLineId");
  },
  post: (sqlite, header, lines, replace) => postDelivery(sqlite, header, lines, replace),
  projectsChanged: (sqlite, header) => postCostOfSales(sqlite, header, true),
  afterVoidMovements(sqlite, delivery, day) {
    takeOutOfBooks(sqlite, { type: "delivery_note", id: delivery.id, date: delivery.date }, day);
  },
};

export function getDeliveryNote(businessId: string, userId: string, deliveryId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const delivery = sqlite.prepare(`
    SELECT dn.*, c.name AS customer_name, l.code AS location_code, l.name AS location_name,
      si.invoice_number, si.document_status AS invoice_status, so.order_number, sq.quote_number,
      ${canBeInvoiced(SALES_FULFILMENT, "dn")} AS can_be_invoiced
    FROM delivery_notes dn
    INNER JOIN customers c ON c.id = dn.customer_id
    LEFT JOIN inventory_locations l ON l.id = dn.location_id AND ${USES_LOCATIONS_SQL}
    LEFT JOIN sales_invoices si ON si.id = dn.sales_invoice_id
    LEFT JOIN sales_orders so ON so.id = dn.sales_order_id
    LEFT JOIN sales_quotes sq ON sq.id = dn.sales_quote_id
    WHERE dn.id = ?
  `).get(deliveryId) as (Record<string, unknown> & { notes: string | null }) | undefined;
  if (!delivery) return null;
  const lines = sqlite.prepare(`
    SELECT dnl.*, i.sku, i.name AS item_name, (SELECT p.name FROM projects p WHERE p.id = dnl.project_id) AS project_name, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name,
      COALESCE(-(
        SELECT value_delta_minor
        FROM inventory_movements im
        WHERE im.source_type = 'delivery_note' AND im.source_line_id = dnl.id
      ), 0) AS value_minor
    FROM delivery_note_lines dnl
    LEFT JOIN inventory_items i ON i.id = dnl.item_id
    WHERE dnl.delivery_note_id = ?
    ORDER BY dnl.position
  `).all(deliveryId) as Record<string, unknown>[];
  const customFields = customFieldValuesForEntitiesInDb(sqlite, "delivery_note_line", lines.map((line) => String(line.id)));
  for (const line of lines) line.customFields = customFields.get(String(line.id)) ?? {};
  const journal = sqlite.prepare(`
    SELECT id, entry_number
    FROM journal_entries
    WHERE source_type = 'delivery_note' AND source_id = ?
  `).get(deliveryId) as { id: string; entry_number: string } | undefined;
  const editLock = stockDocumentEditLock(sqlite, "delivery_note", { id: deliveryId, date: String(delivery.date), status: String(delivery.document_status) });
  return { delivery, lines, editLock, movedStock: hasMovedStock(sqlite, "delivery_note", deliveryId), journal: journal ?? null, currencyMinorUnit: currencyMinorUnitOf(sqlite, delivery.currency_code as string | null) };
}

export function saveDeliveryNote(
  businessId: string,
  userId: string,
  input: DeliveryNoteInput,
  intent: InventoryDocumentIntent,
  deliveryId?: string,
) {
  return saveStockDocument(deliveryNoteDocument, businessId, userId, input, intent, deliveryId);
}

/** Posts a draft as it was saved (from its page or its list). */
export function postDraftDeliveryNote(businessId: string, userId: string, deliveryId: string) {
  assertPostDraftPermission(businessId, userId, "delivery-notes", false);
  const record = getDeliveryNote(businessId, userId, deliveryId);
  if (!record) throw new Error("Delivery note not found.");
  if (record.delivery.document_status !== "draft") throw new Error("Only a draft delivery note can be posted.");
  return saveStockDocument(deliveryNoteDocument, businessId, userId, deliveryNoteToInput(record), "post", deliveryId, true);
}

export function voidDeliveryNote(businessId: string, userId: string, deliveryId: string, options: { day?: string } = {}) {
  voidStockDocument(deliveryNoteDocument, businessId, userId, deliveryId, options);
}

export function deleteDeliveryNote(businessId: string, userId: string, deliveryId: string) {
  deleteStockDocument(deliveryNoteDocument, businessId, userId, deliveryId);
}

export function deliveryNoteToInput(
  record: NonNullable<ReturnType<typeof getDeliveryNote>>,
): DeliveryNoteInput {
  const delivery = record.delivery;
  return {
    customerId: String(delivery.customer_id),
    salesQuoteId: String(delivery.sales_quote_id ?? ""),
    salesOrderId: String(delivery.sales_order_id ?? ""),
    salesInvoiceId: String(delivery.sales_invoice_id ?? ""),
    currencyCode: String(delivery.currency_code ?? ""),
    date: String(delivery.date),
    locationId: String(delivery.location_id ?? ""),
    updatesStock: Boolean(delivery.updates_stock),
    reference: String(delivery.reference ?? ""),
    projectId: String(delivery.project_id ?? ""),
    notes: String(delivery.notes ?? ""),
    terms: String(delivery.terms ?? ""),
    ...documentSectionsInputOf({ contentSections: delivery.content_sections, termsSections: delivery.terms_sections, subject: delivery.subject as string | null }),
    lines: record.lines.map((line) => ({
      itemId: String(line.item_id ?? ""),
      description: String(line.description),
      ...formattedDescription({ description: String(line.description), descriptionRich: line.description_rich as string | null }),
      quantity: quantityMicrosToInput(Number(line.quantity_micros)),
      unitPrice: line.unit_price_minor == null ? "" : minorToCurrencyInput(Number(line.unit_price_minor), record.currencyMinorUnit),
      projectId: String(line.project_id ?? ""),
      salesInvoiceLineId: String(line.sales_invoice_line_id ?? ""),
      customFields: line.customFields as Record<string, string>,
    })),
  };
}

/** An invoice's lines with what its posted delivery notes already delivered of each. */
export function getDeliverySourceLines(
  businessId: string,
  userId: string,
  invoiceId: string,
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const lines = sqlite.prepare(`
    SELECT sil.id AS source_line_id, sil.item_id, sil.description, sil.description_rich, ${goodsMicrosSql("sil")} AS quantity_micros, sil.net_amount_minor,
      sil.project_id, si.customer_id, si.project_id AS header_project_id
    FROM sales_invoice_lines sil
    INNER JOIN sales_invoices si ON si.id = sil.invoice_id
    WHERE si.id = ?
    ORDER BY sil.position
  `).all(invoiceId) as Record<string, unknown>[];
  const delivered = suppliedOnInvoice(sqlite, SALES_FULFILMENT, invoiceId, lines.map((line) => ({ id: String(line.source_line_id), item_id: line.item_id as string | null, quantity_micros: Number(line.quantity_micros) })));
  return lines.map((line): Record<string, unknown> => ({ ...line, completed_micros: delivered.get(String(line.source_line_id)) ?? 0 }));
}
