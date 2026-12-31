import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { outstandingLines, PURCHASE_FULFILMENT, SALES_FULFILMENT, type FulfilmentSide, type OutstandingLine } from "@/modules/documents/engine/order-fulfilment";
import { STOCK_TRANSFER_SOURCE } from "./inventory-format";
import { hasSeveralLocations } from "./inventory-location-service";
import { averageUnitCostMicros } from "./inventory-valuation";
import { maySeeCosts } from "./item-costs";
import { validIsoDate } from "@/core/dates";

export type StockOnHandFilters = { itemId?: string; locationId?: string; activeOnly?: boolean };

export function getStockOnHandReport(businessId: string, userId: string, filters: StockOnHandFilters) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const conditions = ["1 = 1"];
  const values: Array<string | number> = [];
  if (filters.itemId) { conditions.push("i.id = ?"); values.push(filters.itemId); }
  if (filters.locationId && hasSeveralLocations(sqlite)) { conditions.push("l.id = ?"); values.push(filters.locationId); }
  if (filters.activeOnly) { conditions.push("i.is_active = 1"); }
  const rows = sqlite.prepare(`
    SELECT i.id AS item_id, i.sku, i.name AS item_name, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name, i.is_active,
           l.id AS location_id, l.code AS location_code, l.name AS location_name,
           COALESCE(SUM(m.quantity_delta_micros), 0) AS quantity_micros,
           ${maySeeCosts(businessId, userId) ? "COALESCE(SUM(m.value_delta_minor), 0)" : "0"} AS value_minor
    FROM inventory_items i
    CROSS JOIN inventory_locations l
    LEFT JOIN inventory_movements m ON m.item_id = i.id AND m.location_id = l.id
    WHERE ${conditions.join(" AND ")}
    GROUP BY i.id, l.id
    HAVING quantity_micros <> 0 OR value_minor <> 0
    ORDER BY i.name, l.code
  `).all(...values) as Array<{ item_id: string; sku: string | null; item_name: string; unit_name: string; is_active: number; location_id: string; location_code: string; location_name: string; quantity_micros: number; value_minor: number }>;
  return rows.map((row) => ({ ...row, average_unit_cost_micros: averageUnitCostMicros(row.value_minor, row.quantity_micros) }));
}

export type InventoryMovementFilters = { dateFrom?: string; dateTo?: string; itemId?: string; locationId?: string; movementType?: string; projectId?: string };

export function getInventoryMovementReport(businessId: string, userId: string, filters: InventoryMovementFilters) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const innerConditions: string[] = [];
  const innerValues: string[] = [];
  const dateTo = validIsoDate(filters.dateTo);
  if (dateTo) { innerConditions.push("m.date <= ?"); innerValues.push(dateTo); }
  if (filters.itemId) { innerConditions.push("m.item_id = ?"); innerValues.push(filters.itemId); }
  if (filters.locationId && hasSeveralLocations(sqlite)) { innerConditions.push("m.location_id = ?"); innerValues.push(filters.locationId); }
  const outerConditions = ["1 = 1"];
  const outerValues: string[] = [];
  const dateFrom = validIsoDate(filters.dateFrom);
  if (dateFrom) { outerConditions.push("movement.date >= ?"); outerValues.push(dateFrom); }
  // A transfer is stored as an adjustment out and in; it is a type of its own here.
  if (filters.movementType === STOCK_TRANSFER_SOURCE) { outerConditions.push("movement.source_type = ?"); outerValues.push(STOCK_TRANSFER_SOURCE); }
  else if (filters.movementType) { outerConditions.push("movement.movement_type = ? AND movement.source_type <> ?"); outerValues.push(filters.movementType, STOCK_TRANSFER_SOURCE); }
  if (filters.projectId) { outerConditions.push("movement.project_id = ?"); outerValues.push(filters.projectId); }
  const rows = sqlite.prepare(`
    SELECT movement.* FROM (
      SELECT m.*, m.rowid AS entry_order, i.sku, i.name AS item_name, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name,
             l.code AS location_code, l.name AS location_name,
             p.code AS project_code, p.name AS project_name,
             SUM(m.quantity_delta_micros) OVER (
               PARTITION BY m.item_id, m.location_id
               ORDER BY m.date, m.created_at, m.rowid ROWS UNBOUNDED PRECEDING
             ) AS running_quantity_micros
      FROM inventory_movements m
      INNER JOIN inventory_items i ON i.id = m.item_id
      INNER JOIN inventory_locations l ON l.id = m.location_id
      LEFT JOIN projects p ON p.id = m.project_id
      ${innerConditions.length ? `WHERE ${innerConditions.join(" AND ")}` : ""}
    ) movement
    WHERE ${outerConditions.join(" AND ")}
    ORDER BY movement.date DESC, movement.created_at DESC, movement.entry_order DESC
  `).all(...innerValues, ...outerValues) as Array<Record<string, unknown>>;
  return maySeeCosts(businessId, userId) ? rows : rows.map((row): Record<string, unknown> => ({ ...row, value_delta_minor: null, unit_cost_micros: null }));
}

/** One line of the Items to receive / Items to deliver reports: an order line or an invoice (bill) line with something left. */
export type ItemsOutstandingRow = {
  line_id: string;
  source: "order" | "invoice";
  document_id: string;
  document_number: string;
  party_name: string;
  /** Purchase order: expected date. Sales order: delivery date. Sales invoice: due date. Bill: none. */
  expected_date: string | null;
  item_id: string;
  sku: string | null;
  item_name: string;
  unit_name: string | null;
  quantity_micros: number;
  done_micros: number;
  left_micros: number;
};

type HeaderRow = { id: string; number: string; party_name: string; expected_date: string | null; sort_date: string };

/**
 * The lines behind an item's "To receive" / "To deliver": the rows of an item
 * add up to its figure (`outstandingLines` is what both are built on).
 * Ordered by expected date (else document date), then number, then line.
 */
function itemsOutstandingReport(sqlite: Database.Database, side: FulfilmentSide, headers: { orders: string; invoices: string }): ItemsOutstandingRow[] {
  const lines = outstandingLines(sqlite, side);
  if (!lines.length) return [];
  const idsOf = (source: OutstandingLine["source"]) => JSON.stringify([...new Set(lines.filter((l) => l.source === source).map((l) => l.documentId))]);
  const headerById = new Map<string, HeaderRow>();
  for (const [source, sql] of [["order", headers.orders], ["invoice", headers.invoices]] as const) {
    for (const row of sqlite.prepare(sql).all(idsOf(source)) as HeaderRow[]) headerById.set(`${source}:${row.id}`, row);
  }
  const items = new Map((sqlite.prepare(`SELECT i.id, i.sku, i.name, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name
      FROM inventory_items i WHERE i.id IN (SELECT value FROM json_each(?))`).all(JSON.stringify([...new Set(lines.map((l) => l.itemId))])) as { id: string; sku: string | null; name: string; unit_name: string | null }[])
    .map((item) => [item.id, item]));
  const rows = lines.map((line) => {
    const header = headerById.get(`${line.source}:${line.documentId}`);
    const item = items.get(line.itemId);
    return {
      sortDate: header?.sort_date ?? "",
      row: {
        line_id: line.lineId, source: line.source, document_id: line.documentId, document_number: header?.number ?? "", party_name: header?.party_name ?? "",
        expected_date: header?.expected_date ?? null, item_id: line.itemId, sku: item?.sku ?? null, item_name: item?.name ?? "", unit_name: item?.unit_name ?? null,
        quantity_micros: line.quantityMicros, done_micros: line.doneMicros, left_micros: line.leftMicros,
      } satisfies ItemsOutstandingRow,
    };
  });
  // A stable sort keeps each document's lines in line order.
  rows.sort((a, b) => a.sortDate.localeCompare(b.sortDate) || a.row.document_number.localeCompare(b.row.document_number));
  return rows.map(({ row }) => row);
}

/** Open purchase order lines and lines of posted bills without an order with goods still to receive. */
export function getItemsToReceiveReport(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return itemsOutstandingReport(sqlite, PURCHASE_FULFILMENT, {
    orders: `SELECT po.id, po.order_number AS number, s.name AS party_name, po.expected_date, COALESCE(po.expected_date, po.date) AS sort_date
      FROM purchase_orders po INNER JOIN suppliers s ON s.id = po.supplier_id WHERE po.id IN (SELECT value FROM json_each(?))`,
    invoices: `SELECT pi.id, ${purchaseDocumentNameSql("pi")} AS number, s.name AS party_name, NULL AS expected_date, pi.invoice_date AS sort_date
      FROM purchase_invoices pi INNER JOIN suppliers s ON s.id = pi.supplier_id WHERE pi.id IN (SELECT value FROM json_each(?))`,
  });
}

/** Open sales order lines and lines of posted invoices without an order with goods still to deliver. */
export function getItemsToDeliverReport(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  return itemsOutstandingReport(sqlite, SALES_FULFILMENT, {
    orders: `SELECT so.id, so.order_number AS number, c.name AS party_name, so.delivery_date AS expected_date, COALESCE(so.delivery_date, so.order_date) AS sort_date
      FROM sales_orders so INNER JOIN customers c ON c.id = so.customer_id WHERE so.id IN (SELECT value FROM json_each(?))`,
    invoices: `SELECT si.id, si.invoice_number AS number, c.name AS party_name, NULL AS expected_date, si.invoice_date AS sort_date
      FROM sales_invoices si INNER JOIN customers c ON c.id = si.customer_id WHERE si.id IN (SELECT value FROM json_each(?))`,
  });
}
