import type { BaseStoredLine } from "@/modules/documents/document-types";
import { getBusinessDb } from "@/core/db/business";
import {
  minorToInput,
  parseMoneyToMinor,
  quantityMicrosToInput,
} from "@/modules/accounting/calculations/money";
import {
  effectiveProjectId,
  validateProjectReferences,
} from "@/modules/projects/project-validation";
import { buildDocumentListWhere } from "@/modules/documents/engine/document-sql";
import { capToOrder, getOrderFulfilment, PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import {
  deleteStockDocument,
  saveStockDocument,
  voidStockDocument,
  type StockDocumentConfig,
  type StockDocumentHeader,
  type StockLine,
} from "@/modules/documents/engine/stock-document-engine";
import type { InventoryDocumentIntent } from "./inventory-document";
import { USES_LOCATIONS_SQL } from "./inventory-location-service";
import { goodsReceiptInputSchema, type GoodsReceiptInput } from "./goods-receipt-input";
import { assertInvoiceOfOrder, assertLinkedDocument, matchSourceLines } from "./stock-document-links";
import { documentSectionColumns, documentSectionsInputOf } from "@/modules/document-sections/sections";
import {
  getStockBalance,
  insertInventoryMovement,
  averageUnitCostMicros,
  proportionalValueMinor,
  receivedValueMinor,
  unitCostMinorForValue,
  unitCostMinorToMicros,
} from "./inventory-valuation";
import { convertToBase } from "@/modules/currency/conversion";
import { getBaseCurrency } from "@/modules/currency/currency";

export type { InventoryDocumentIntent } from "./inventory-document";

type Sqlite = ReturnType<typeof getBusinessDb>["sqlite"];

type StoredLine = BaseStoredLine & {
  purchaseInvoiceLineId: string | null;
  itemId: string | null;
  unitCostMinor: number;
  purchaseOrderLineId: string | null;
  /** Exact base-currency value when costed from a Purchase Invoice line. */
  valueMinor?: number;
};

type GoodsReceiptData = ReturnType<typeof goodsReceiptInputSchema.parse>;

/**
 * The Purchase Invoice debits Inventory with each item line's base-currency
 * net amount plus any non-recoverable VAT. Stock received against that line
 * must carry the same value, or Cost of Sales and the GL Inventory balance
 * drift from the stock subledger (foreign currency, discounts, rounding).
 */
function applyPurchaseInvoiceCosts(sqlite: Sqlite, lines: StoredLine[]) {
  const baseMinorUnit = getBaseCurrency(sqlite).minor_unit;
  const invoiceLine = sqlite.prepare(`
    SELECT pil.quantity_micros, pil.net_amount_minor, pil.tax_amount_minor,
      pi.currency_code, pi.exchange_rate_to_base, c.minor_unit AS currency_minor_unit,
      COALESCE(tc.is_recoverable, 1) AS is_recoverable
    FROM purchase_invoice_lines pil
    INNER JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
    LEFT JOIN currencies c ON c.code = pi.currency_code
    LEFT JOIN tax_codes tc ON tc.id = pil.tax_code_id
    WHERE pil.id = ?
  `);
  return lines.map((line) => {
    if (!line.purchaseInvoiceLineId) return line;
    const source = invoiceLine.get(line.purchaseInvoiceLineId) as {
      quantity_micros: number;
      net_amount_minor: number;
      tax_amount_minor: number;
      exchange_rate_to_base: string;
      currency_minor_unit: number | null;
      is_recoverable: number;
    } | undefined;
    if (!source || source.quantity_micros <= 0) return line;
    const currencyMinorUnit = source.currency_minor_unit ?? baseMinorUnit;
    const rate = source.exchange_rate_to_base || "1";
    const baseNet = convertToBase(source.net_amount_minor, currencyMinorUnit, baseMinorUnit, rate);
    const baseNonRecoverableTax = source.is_recoverable
      ? 0
      : convertToBase(source.tax_amount_minor, currencyMinorUnit, baseMinorUnit, rate);
    const valueMinor = proportionalValueMinor(baseNet + baseNonRecoverableTax, line.quantityMicros, source.quantity_micros);
    return { ...line, valueMinor, unitCostMinor: unitCostMinorForValue(valueMinor, line.quantityMicros) };
  });
}

function postMovements(
  sqlite: Sqlite,
  receipt: StockDocumentHeader,
  lines: readonly StockLine<StoredLine>[],
) {
  for (const line of lines) {
    const valueMinor = line.valueMinor ?? receivedValueMinor(line.quantityMicros, line.unitCostMinor);
    insertInventoryMovement(sqlite, {
      date: receipt.date,
      itemId: line.itemId,
      locationId: receipt.locationId,
      movementType: "goods_receipt",
      quantityDeltaMicros: line.quantityMicros,
      unitCostMicros: line.valueMinor === undefined
        ? unitCostMinorToMicros(line.unitCostMinor)
        : averageUnitCostMicros(valueMinor, line.quantityMicros),
      valueDeltaMinor: valueMinor,
      sourceType: "goods_receipt",
      sourceId: receipt.id,
      sourceLineId: line.id,
      projectId: effectiveProjectId(line.projectId, receipt.projectId),
      description: receipt.number,
      createdAt: new Date(Date.parse(receipt.createdAt) + line.lineIndex).toISOString(),
    });
  }
}

const goodsReceiptDocument: StockDocumentConfig<GoodsReceiptData, StoredLine, { item_id: string; location_id: string }[]> = {
  sourceType: "goods_receipt",
  label: "Goods Receipt",
  pluralLabel: "Goods Receipts",
  lockLabel: "Goods receipt",
  schema: goodsReceiptInputSchema,
  table: "goods_receipts",
  numberColumn: "receipt_number",
  numbering: "goodsReceipt",
  scope: "goods-receipts",
  lines: {
    table: "goods_receipt_lines",
    parentColumn: "goods_receipt_id",
    columns: {
      item_id: (line) => line.itemId,
      description: (line) => line.description,
      quantity_micros: (line) => line.quantityMicros,
      unit_cost_minor: (line) => line.unitCostMinor,
      project_id: (line) => line.projectId,
      purchase_order_line_id: (line) => line.purchaseOrderLineId,
      purchase_invoice_line_id: (line) => line.purchaseInvoiceLineId,
      position: (line) => line.lineIndex,
    },
  },
  direction: "in",
  movementType: "goods_receipt",
  missingMovementMessage: "The original Goods Receipt movement could not be found.",
  headerColumns: (data) => ({
    supplier_id: data.supplierId,
    purchase_quote_id: data.purchaseQuoteId || null,
    purchase_order_id: data.purchaseOrderId || null,
    purchase_invoice_id: data.purchaseInvoiceId || null,
    date: data.date,
    location_id: data.locationId || null,
    updates_stock: data.updatesStock ? 1 : 0,
    reference: data.reference || null,
    subject: data.subject || null,
    project_id: data.projectId || null,
    notes: data.notes || null,
    ...documentSectionColumns(data),
  }),
  validateHeader(sqlite, data) {
    const supplier = sqlite
      .prepare("SELECT id FROM suppliers WHERE id = ? AND is_active = 1")
      .get(data.supplierId);
    if (!supplier) throw new Error("Choose an active supplier.");
    const linked = { party: "supplier_id", partyId: data.supplierId } as const;
    if (data.purchaseQuoteId) assertLinkedDocument(sqlite, { ...linked, id: data.purchaseQuoteId, table: "purchase_quotes", status: "document_status", allowed: ["draft", "sent", "accepted"], label: "purchase quote" });
    // A closed order still takes goods (closed when its bills cover it, before everything arrived).
    if (data.purchaseOrderId) assertLinkedDocument(sqlite, { ...linked, id: data.purchaseOrderId, table: "purchase_orders", status: "status", allowed: ["issued", "closed"], label: "purchase order" });
    if (data.purchaseInvoiceId) assertLinkedDocument(sqlite, { ...linked, id: data.purchaseInvoiceId, table: "purchase_invoices", status: "document_status", allowed: ["posted"], label: "purchase invoice" });
    assertInvoiceOfOrder(sqlite, "purchase_invoices", data.purchaseInvoiceId, data.purchaseOrderId);
    validateProjectReferences(sqlite, {
      headerProjectId: data.projectId,
      lineProjectIds: data.lines.map((line) => line.projectId),
    });
  },
  prepareLine: (line, base) => ({
    ...base,
    unitPriceMinor: 0,
    netAmountMinor: 0,
    taxCodeId: "",
    taxAmountMinor: 0,
    grossAmountMinor: 0,
    unitCostMinor: parseMoneyToMinor(line.unitCost, "Unit cost"),
    purchaseOrderLineId: line.purchaseOrderLineId || null,
    purchaseInvoiceLineId: line.purchaseInvoiceLineId || null,
  }),
  validateSources(sqlite, data, lines) {
    matchSourceLines(sqlite, { table: "purchase_order_lines", parent: "purchase_order_id", id: data.purchaseOrderId }, lines, "purchaseOrderLineId");
    matchSourceLines(sqlite, { table: "purchase_invoice_lines", parent: "purchase_invoice_id", id: data.purchaseInvoiceId }, lines, "purchaseInvoiceLineId");
  },
  valueLines: applyPurchaseInvoiceCosts,
  loadPostedState(sqlite, receiptId) {
    const oldMovements = sqlite.prepare(`
      SELECT item_id, location_id
      FROM inventory_movements
      WHERE source_type = 'goods_receipt' AND source_id = ?
    `).all(receiptId) as { item_id: string; location_id: string }[];
    return oldMovements;
  },
  /** Re-posting must not leave any item/location the receipt touched with negative stock. */
  afterMovementsRemoved(sqlite, oldMovements, lines, data) {
    const affected = new Set(
      oldMovements.map((movement) => `${movement.item_id}\u0000${movement.location_id}`),
    );
    const incoming = new Map<string, number>();
    for (const line of lines) {
      const key = `${line.itemId}\u0000${data.locationId}`;
      incoming.set(key, (incoming.get(key) ?? 0) + line.quantityMicros);
      affected.add(key);
    }
    for (const key of affected) {
      const [itemId, locationId] = key.split("\u0000");
      const nextQuantity = getStockBalance(sqlite, itemId, locationId).quantityMicros
        + (incoming.get(key) ?? 0);
      if (nextQuantity < 0) {
        throw new Error("Cannot edit this goods receipt because some received stock has already been consumed.");
      }
    }
  },
  post: (sqlite, header, lines) => postMovements(sqlite, header, lines),
  beforeVoidLine(sqlite, line, locationId) {
    const balance = getStockBalance(sqlite, line.item_id, locationId);
    if (balance.quantityMicros < line.quantity_micros) {
      throw new Error("Cannot void this goods receipt because the stock has already been consumed.");
    }
  },
};

export function listGoodsReceipts(
  businessId: string,
  userId: string,
  filters?: { supplierId?: string; from?: string; to?: string }
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { whereClause, params } = buildDocumentListWhere("gr", { partyId: filters?.supplierId, from: filters?.from, to: filters?.to }, { party: "supplier_id", date: "date" });

  return sqlite.prepare(`
    SELECT gr.*, s.name AS supplier_name, l.code AS location_code,
      COALESCE((
        SELECT SUM(grl.quantity_micros)
        FROM goods_receipt_lines grl
        WHERE grl.goods_receipt_id = gr.id
      ), 0) AS quantity_micros,
      CONCAT_WS(', ', pq.quote_number, po.order_number, pi.internal_number) AS linked_to
    FROM goods_receipts gr
    LEFT JOIN purchase_quotes pq ON pq.id = gr.purchase_quote_id
    LEFT JOIN purchase_orders po ON po.id = gr.purchase_order_id
    LEFT JOIN purchase_invoices pi ON pi.id = gr.purchase_invoice_id
    INNER JOIN suppliers s ON s.id = gr.supplier_id
    LEFT JOIN inventory_locations l ON l.id = gr.location_id AND ${USES_LOCATIONS_SQL}
    ${whereClause}
    ORDER BY gr.date DESC, gr.created_at DESC
  `).all(...params) as Record<string, unknown>[];
}

export function getGoodsReceipt(businessId: string, userId: string, receiptId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const receipt = sqlite.prepare(`
    SELECT gr.*, s.name AS supplier_name, l.code AS location_code, l.name AS location_name,
      po.order_number, pi.internal_number, pq.quote_number
    FROM goods_receipts gr
    INNER JOIN suppliers s ON s.id = gr.supplier_id
    LEFT JOIN inventory_locations l ON l.id = gr.location_id AND ${USES_LOCATIONS_SQL}
    LEFT JOIN purchase_orders po ON po.id = gr.purchase_order_id
    LEFT JOIN purchase_quotes pq ON pq.id = gr.purchase_quote_id
    LEFT JOIN purchase_invoices pi ON pi.id = gr.purchase_invoice_id
    WHERE gr.id = ?
  `).get(receiptId) as (Record<string, unknown> & { notes: string | null }) | undefined;
  if (!receipt) return null;
  const lines = sqlite.prepare(`
    SELECT grl.*, i.sku, i.name AS item_name, (SELECT p.name FROM projects p WHERE p.id = grl.project_id) AS project_name, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name,
      COALESCE((
        SELECT value_delta_minor
        FROM inventory_movements im
        WHERE im.source_type = 'goods_receipt' AND im.source_line_id = grl.id
      ), 0) AS value_minor
    FROM goods_receipt_lines grl
    LEFT JOIN inventory_items i ON i.id = grl.item_id
    WHERE grl.goods_receipt_id = ?
    ORDER BY grl.position
  `).all(receiptId) as Record<string, unknown>[];
  return { receipt, lines };
}

export function saveGoodsReceipt(
  businessId: string,
  userId: string,
  input: GoodsReceiptInput,
  intent: InventoryDocumentIntent,
  receiptId?: string,
) {
  return saveStockDocument(goodsReceiptDocument, businessId, userId, input, intent, receiptId);
}

export function voidGoodsReceipt(businessId: string, userId: string, receiptId: string) {
  voidStockDocument(goodsReceiptDocument, businessId, userId, receiptId);
}

export function deleteGoodsReceipt(businessId: string, userId: string, receiptId: string) {
  deleteStockDocument(goodsReceiptDocument, businessId, userId, receiptId);
}

export function goodsReceiptToInput(
  record: NonNullable<ReturnType<typeof getGoodsReceipt>>,
): GoodsReceiptInput {
  const receipt = record.receipt;
  return {
    supplierId: String(receipt.supplier_id),
    purchaseQuoteId: String(receipt.purchase_quote_id ?? ""),
    purchaseOrderId: String(receipt.purchase_order_id ?? ""),
    purchaseInvoiceId: String(receipt.purchase_invoice_id ?? ""),
    date: String(receipt.date),
    locationId: String(receipt.location_id ?? ""),
    updatesStock: Boolean(receipt.updates_stock),
    reference: String(receipt.reference ?? ""),
    projectId: String(receipt.project_id ?? ""),
    notes: String(receipt.notes ?? ""),
    terms: String(receipt.terms ?? ""),
    ...documentSectionsInputOf({ contentSections: receipt.content_sections, termsSections: receipt.terms_sections, subject: receipt.subject as string | null }),
    lines: record.lines.map((line) => ({
      itemId: String(line.item_id ?? ""),
      description: String(line.description),
      quantity: quantityMicrosToInput(Number(line.quantity_micros)),
      unitCost: minorToInput(Number(line.unit_cost_minor)),
      projectId: String(line.project_id ?? ""),
      purchaseOrderLineId: String(line.purchase_order_line_id ?? ""),
      purchaseInvoiceLineId: String(line.purchase_invoice_line_id ?? ""),
    })),
  };
}

export function getReceiptSourceLines(
  businessId: string,
  userId: string,
  source: { quoteId?: string; orderId?: string; invoiceId?: string },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  if (source.quoteId) {
    return sqlite.prepare(`
      SELECT pql.id AS source_line_id, pql.item_id, pql.description, pql.quantity_micros,
        pql.unit_price_minor, pql.net_amount_minor, pql.tax_amount_minor, pql.project_id, pq.supplier_id,
        pq.project_id AS header_project_id, pq.currency_code, pq.exchange_rate_to_base,
        c.minor_unit AS currency_minor_unit, COALESCE(tc.is_recoverable, 1) AS is_recoverable, 0 AS completed_micros
      FROM purchase_quote_lines pql
      INNER JOIN purchase_quotes pq ON pq.id = pql.quote_id
      LEFT JOIN currencies c ON c.code = pq.currency_code
      LEFT JOIN tax_codes tc ON tc.id = pql.tax_code_id
      WHERE pq.id = ?
      ORDER BY pql.position
    `).all(source.quoteId) as Record<string, unknown>[];
  }
  if (source.orderId) {
    // Received on the order as its page shows it (receipts made from its bills count too).
    const received = getOrderFulfilment(sqlite, PURCHASE_FULFILMENT, source.orderId).doneByLine;
    return (sqlite.prepare(`
      SELECT pol.id AS source_line_id, pol.item_id, pol.description, pol.quantity_micros,
        pol.unit_price_minor, pol.net_amount_minor, pol.tax_amount_minor, pol.project_id, po.supplier_id,
        po.project_id AS header_project_id, po.currency_code, po.exchange_rate_to_base,
        c.minor_unit AS currency_minor_unit, COALESCE(tc.is_recoverable, 1) AS is_recoverable
      FROM purchase_order_lines pol
      INNER JOIN purchase_orders po ON po.id = pol.purchase_order_id
      LEFT JOIN currencies c ON c.code = po.currency_code
      LEFT JOIN tax_codes tc ON tc.id = pol.tax_code_id
      WHERE po.id = ? AND po.status IN ('issued', 'closed')
      ORDER BY pol.position
    `).all(source.orderId) as Record<string, unknown>[]).map((row): Record<string, unknown> => ({ ...row, completed_micros: received.get(String(row.source_line_id)) ?? 0 }));
  }
  if (source.invoiceId) {
    // What the bill's own receipts already took, as for a sales invoice's deliveries.
    return sqlite.prepare(`
      SELECT pil.id AS source_line_id, pil.item_id, pil.description, pil.quantity_micros,
        pil.unit_price_minor, pil.net_amount_minor, pil.tax_amount_minor, pil.project_id, pi.supplier_id,
        pi.project_id AS header_project_id, pi.currency_code, pi.exchange_rate_to_base,
        c.minor_unit AS currency_minor_unit, COALESCE(tc.is_recoverable, 1) AS is_recoverable,
        COALESCE((
          SELECT SUM(grl.quantity_micros)
          FROM goods_receipt_lines grl
          INNER JOIN goods_receipts gr
            ON gr.id = grl.goods_receipt_id AND gr.document_status = 'posted'
          WHERE grl.purchase_invoice_line_id = pil.id
        ), 0) AS completed_micros
      FROM purchase_invoice_lines pil
      INNER JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
      LEFT JOIN currencies c ON c.code = pi.currency_code
      LEFT JOIN tax_codes tc ON tc.id = pil.tax_code_id
      WHERE pi.id = ? AND pi.document_status = 'posted'
      ORDER BY pil.position
    `).all(source.invoiceId) as Record<string, unknown>[];
  }
  return [];
}

type ReceiptSourceRow = {
  quantity_micros: number;
  net_amount_minor: number;
  tax_amount_minor: number;
  currency_code: string | null;
  exchange_rate_to_base: string | null;
  currency_minor_unit: number | null;
  is_recoverable: number;
};

/**
 * A source line's cost per unit in the base currency, as stock is valued: its
 * net amount (after line and document discounts) plus any non-recoverable
 * VAT, converted at the order's or bill's own rate, per unit received. The
 * same value a bill posts to Inventory (see applyPurchaseInvoiceCosts).
 */
export function receiptSourceUnitCostMinor(row: ReceiptSourceRow, baseMinorUnit: number) {
  const quantityMicros = Number(row.quantity_micros);
  if (quantityMicros <= 0) return 0;
  const currencyMinorUnit = row.currency_minor_unit ?? baseMinorUnit;
  const rate = row.exchange_rate_to_base || "1";
  const baseNet = convertToBase(Number(row.net_amount_minor), currencyMinorUnit, baseMinorUnit, rate);
  const baseNonRecoverableTax = Number(row.is_recoverable) ? 0 : convertToBase(Number(row.tax_amount_minor), currencyMinorUnit, baseMinorUnit, rate);
  return unitCostMinorForValue(baseNet + baseNonRecoverableTax, quantityMicros);
}

/** Form lines of a new goods receipt for what is still to receive on a purchase order or bill (unit cost in the base currency). */
export function goodsReceiptLinesFromSource(businessId: string, userId: string, source: { quoteId?: string; orderId?: string; invoiceId?: string }) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const baseMinorUnit = getBaseCurrency(sqlite).minor_unit;
  const left = getReceiptSourceLines(businessId, userId, source).map((row) => ({ row, itemId: row.item_id ? String(row.item_id) : null, left: Number(row.quantity_micros) - Number(row.completed_micros) }));
  return (source.invoiceId ? capToOrder(sqlite, PURCHASE_FULFILMENT, source.invoiceId, left) : left)
    .filter((line) => line.left > 0)
    .map(({ row, left: leftMicros }) => ({
      itemId: String(row.item_id ?? ""),
      description: String(row.description),
      quantity: quantityMicrosToInput(leftMicros),
      unitCost: minorToInput(receiptSourceUnitCostMinor(row as unknown as ReceiptSourceRow, baseMinorUnit), baseMinorUnit),
      projectId: String(row.project_id ?? ""),
      purchaseOrderLineId: source.orderId ? String(row.source_line_id) : "",
      purchaseInvoiceLineId: source.invoiceId ? String(row.source_line_id) : "",
    }));
}
