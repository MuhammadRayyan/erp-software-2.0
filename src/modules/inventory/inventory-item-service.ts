import { assertUnchanged } from "@/modules/shared/record-version";
import { assertSavePermission } from "@/core/permissions/mutation-permissions";
import { cache } from "react";
import { listActiveUnitOptions, resolveUnitId } from "@/modules/units-of-measure/uom-service";
import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { getAccountingSettings } from "@/modules/accounting/services/accounting-settings-service";
import { minorToInput, parseMoneyToMinor } from "@/modules/accounting/calculations/money";
import { inventoryItemInputSchema, type InventoryItemInput } from "./inventory-item-input";
import { averageUnitCostMicros } from "./inventory-valuation";
import { hasSeveralLocations } from "./inventory-location-service";
import { saveStockAdjustment } from "./stock-adjustment-service";
import { getBusinessTodayIso } from "@/core/format";
import { itemInvoiceLinesSupply, itemOrderLinesFulfilment, outstandingByItem, PURCHASE_FULFILMENT, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

function validateAccounts(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], data: ReturnType<typeof inventoryItemInputSchema.parse>) {
  const rows = sqlite.prepare("SELECT id, type FROM accounts WHERE id IN (?, ?, ?) AND is_active = 1")
    .all(data.salesAccountId, data.inventoryAssetAccountId, data.costOfSalesAccountId) as { id: string; type: string }[];
  const byId = new Map(rows.map((row) => [row.id, row.type]));
  if (byId.get(data.salesAccountId) !== "income") throw new Error("Choose an active Income account for sales.");
  if (byId.get(data.inventoryAssetAccountId) !== "asset") throw new Error("Choose an active Asset account for inventory.");
  if (byId.get(data.costOfSalesAccountId) !== "expense") throw new Error("Choose an active Expense account for Cost of Sales.");
}

function price(value: string | undefined, label: string) {
  return value ? parseMoneyToMinor(value, label) : null;
}

export function listInventoryItems(
  businessId: string,
  userId: string,
  /** `withOutstanding: false` for pickers (skips working out what is still to receive and deliver). */
  options?: { activeOnly?: boolean; /** Inactive items to list all the same. */ usedIds?: readonly (string | null)[]; search?: string; withOutstanding?: boolean },
) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const conditions: string[] = [];
  const values: string[] = [];
  if (options?.activeOnly) {
    conditions.push("(i.is_active = 1 OR i.id IN (SELECT value FROM json_each(?)))");
    values.push(JSON.stringify(options.usedIds ?? []));
  }
  if (options?.search?.trim()) {
    conditions.push("(i.name LIKE ? OR i.sku LIKE ?)");
    values.push(`%${options.search.trim()}%`, `%${options.search.trim()}%`);
  }
  const rows = sqlite.prepare(`
    SELECT i.*, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name,
      COALESCE(SUM(m.quantity_delta_micros), 0) AS quantity_micros,
      COALESCE(SUM(m.value_delta_minor), 0) AS value_minor
    FROM inventory_items i
    LEFT JOIN inventory_movements m ON m.item_id = i.id
    ${conditions.length ? `WHERE ${conditions.join(" AND ")}` : ""}
    GROUP BY i.id
    ORDER BY i.name, i.sku
  `).all(...values) as Array<Record<string, unknown> & { quantity_micros: number; value_minor: number }>;
  // To receive / to deliver: one rule on both sides (order-fulfilment), the same figures as the item page.
  const toReceive = options?.withOutstanding === false ? new Map<string, number>() : outstandingByItem(sqlite, PURCHASE_FULFILMENT);
  const toDeliver = options?.withOutstanding === false ? new Map<string, number>() : outstandingByItem(sqlite, SALES_FULFILMENT);
  return rows.map((row) => ({
    ...row,
    average_unit_cost_micros: averageUnitCostMicros(row.value_minor, row.quantity_micros),
    to_receive_micros: toReceive.get(String(row.id)) ?? 0,
    to_deliver_micros: toDeliver.get(String(row.id)) ?? 0,
  })) as Array<Record<string, unknown> & {
    quantity_micros: number;
    value_minor: number;
    average_unit_cost_micros: number;
    to_receive_micros: number;
    to_deliver_micros: number;
  }>;
}

/** Active items for a picker. `usedIds`: those on the document that is opened, shown by name although inactive. */
export const listInventoryItemOptions = cache((businessId: string, userId: string, usedIds: readonly (string | null)[] = []) => {
  return listInventoryItems(businessId, userId, { activeOnly: true, usedIds, withOutstanding: false }).map((row) => ({
    id: String(row.id), sku: row.sku as string | null, name: String(row.name), unitName: String(row.unit_name),
    salesPriceMinor: row.sales_price_minor as number | null, purchasePriceMinor: row.purchase_price_minor as number | null,
    salesAccountId: String(row.sales_account_id), inventoryAssetAccountId: String(row.inventory_asset_account_id),
    costOfSalesAccountId: String(row.cost_of_sales_account_id),
  }));
});

export function getInventoryItem(businessId: string, userId: string, itemId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const item = sqlite.prepare(`
    SELECT i.*, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit_name, sa.name AS sales_account_name,
      ia.name AS asset_account_name,
      cs.name AS cogs_account_name
    FROM inventory_items i
    INNER JOIN accounts sa ON sa.id = i.sales_account_id
    INNER JOIN accounts ia ON ia.id = i.inventory_asset_account_id
    INNER JOIN accounts cs ON cs.id = i.cost_of_sales_account_id
    WHERE i.id = ?
  `).get(itemId) as Record<string, unknown> | undefined;
  if (!item) return null;
  const locations = sqlite.prepare(`
    SELECT l.id, l.code, l.name, l.is_active,
      COALESCE(SUM(m.quantity_delta_micros), 0) AS quantity_micros,
      COALESCE(SUM(m.value_delta_minor), 0) AS value_minor
    FROM inventory_locations l
    LEFT JOIN inventory_movements m ON m.location_id = l.id AND m.item_id = ?
    GROUP BY l.id HAVING quantity_micros <> 0 OR value_minor <> 0 OR l.is_active = 1
    ORDER BY l.is_default DESC, l.code
  `).all(itemId) as { id: string; code: string; name: string; is_active: number; quantity_micros: number; value_minor: number }[];
  const movements = sqlite.prepare(`
    SELECT m.*, l.code AS location_code, l.name AS location_name
    FROM inventory_movements m INNER JOIN inventory_locations l ON l.id = m.location_id
    WHERE m.item_id = ? ORDER BY m.date DESC, m.created_at DESC, m.rowid DESC LIMIT 100
  `).all(itemId) as Record<string, unknown>[];
  // Received per order line as the order's page shows it (receipts made from its bills count too).
  const receivedByLine = itemOrderLinesFulfilment(sqlite, PURCHASE_FULFILMENT, itemId);
  const purchases = (sqlite.prepare(`
    SELECT pol.id AS line_id, po.id, po.order_number, po.date, po.expected_date, po.status, s.name AS supplier_name,
      pol.quantity_micros AS ordered_micros
    FROM purchase_order_lines pol
    INNER JOIN purchase_orders po ON po.id = pol.purchase_order_id
    INNER JOIN suppliers s ON s.id = po.supplier_id
    WHERE pol.item_id = ? AND po.status <> 'superseded' AND po.is_latest_revision = 1 ORDER BY po.date DESC, po.created_at DESC, po.rowid DESC, pol.position
  `).all(itemId) as { line_id: string; id: string; order_number: string; date: string; expected_date: string | null; status: string; supplier_name: string; ordered_micros: number }[])
    .map((row) => ({ ...row, received_micros: receivedByLine.get(row.line_id) ?? 0 }));
  const deliveredByLine = itemInvoiceLinesSupply(sqlite, SALES_FULFILMENT, itemId);
  const sales = (sqlite.prepare(`
    SELECT sil.id AS line_id, si.id, si.invoice_number, si.invoice_date, si.due_date, si.document_status, c.name AS customer_name,
      sil.quantity_micros AS required_micros
    FROM sales_invoice_lines sil
    INNER JOIN sales_invoices si ON si.id = sil.invoice_id
    INNER JOIN customers c ON c.id = si.customer_id
    WHERE sil.item_id = ? ORDER BY si.invoice_date DESC, si.created_at DESC, si.rowid DESC
  `).all(itemId) as { line_id: string; id: string; invoice_number: string; invoice_date: string; due_date: string; document_status: string; customer_name: string; required_micros: number }[])
    .map((row) => ({ ...row, delivered_micros: deliveredByLine.get(row.line_id) ?? 0 }));
  const totalQuantity = locations.reduce((sum, row) => sum + row.quantity_micros, 0);
  const totalValue = locations.reduce((sum, row) => sum + row.value_minor, 0);
  return {
    item,
    locations: locations.map((row) => ({ ...row, average_unit_cost_micros: averageUnitCostMicros(row.value_minor, row.quantity_micros) })),
    /** Whether the business has more than one location, so they are worth naming. */
    usesLocations: hasSeveralLocations(sqlite),
    movements,
    quantityMicros: totalQuantity,
    valueMinor: totalValue,
    averageUnitCostMicros: averageUnitCostMicros(totalValue, totalQuantity),
    // The same rule as the items list (order-fulfilment).
    toReceiveMicros: outstandingByItem(sqlite, PURCHASE_FULFILMENT, itemId).get(itemId) ?? 0,
    toDeliverMicros: outstandingByItem(sqlite, SALES_FULFILMENT, itemId).get(itemId) ?? 0,
    purchases,
    sales,
  };
}

/** The date a new item's opening stock is offered on: that of the opening balances while its period is open, else today. */
export function openingStockDate(businessId: string, userId: string) {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { opening, locked } = sqlite.prepare("SELECT opening_balances_date AS opening, financial_lock_date AS locked FROM business_accounting_settings WHERE id = 'default'")
    .get() as { opening: string | null; locked: string | null };
  return opening && (!locked || opening > locked) ? opening : getBusinessTodayIso();
}

/** What a new item starts with, on the form and in an import: the default unit and accounts. */
export function newInventoryItemInput(businessId: string, userId: string) {
  const units = listActiveUnitOptions(businessId, userId);
  const settings = getAccountingSettings(businessId, userId);
  return {
    openingQuantity: "", openingUnitCost: "", openingDate: openingStockDate(businessId, userId),
    sku: "", name: "", description: "", unitId: (units.find((unit) => unit.code === "pcs") ?? units.find((unit) => unit.isDefault) ?? units[0])?.id ?? "",
    itemType: "G", hsCode: "", serviceAccountingCode: "", salesPrice: "", purchasePrice: "",
    salesAccountId: settings.defaultSalesAccountId, inventoryAssetAccountId: settings.defaultInventoryAssetAccountId, costOfSalesAccountId: settings.defaultCostOfSalesAccountId,
    isActive: true,
  } satisfies InventoryItemInput;
}

/** Creates or updates an item. A new one can come with opening stock, posted in the same transaction (needs `post` as well). */
export function saveInventoryItem(businessId: string, userId: string, input: InventoryItemInput, itemId?: string) {
  assertSavePermission(businessId, userId, "inventory", itemId, "draft");
  const data = inventoryItemInputSchema.parse(input);
  if (itemId && data.openingQuantity) throw new Error("Opening stock is for a new item. Use a stock adjustment instead.");
  const { sqlite } = getBusinessDb(businessId, userId);
  validateAccounts(sqlite, data);
  const duplicate = sqlite.prepare("SELECT id FROM inventory_items WHERE sku = ? COLLATE NOCASE AND id <> ?")
    .get(data.sku || null, itemId ?? "") as { id: string } | undefined;
  if (data.sku && duplicate) throw new Error("SKU already exists.");
  const unitId = resolveUnitId(sqlite, data.unitId);
  if (!unitId) throw new Error(`Unknown unit "${data.unitId}". Add it in Settings > Units of Measure.`);
  const now = new Date().toISOString();
  const id = itemId ?? randomUUID();
  sqlite.transaction(() => {
    if (itemId) {
      const current = sqlite.prepare("SELECT id FROM inventory_items WHERE id = ?").get(itemId);
      if (!current) throw new Error("Inventory item not found.");
      assertUnchanged(sqlite, "inventory_items", itemId, data.version, "item");
      sqlite.prepare(`UPDATE inventory_items SET sku = ?, name = ?, description = ?, unit_id = ?, item_type = ?, hs_code = ?,
        service_accounting_code = ?, sales_price_minor = ?, purchase_price_minor = ?, sales_account_id = ?, inventory_asset_account_id = ?,
        cost_of_sales_account_id = ?, is_active = ?, updated_at = ? WHERE id = ?`)
        .run(data.sku || null, data.name, data.description || null, unitId, data.itemType, data.hsCode || null, data.serviceAccountingCode || null, price(data.salesPrice, "Sales price"),
          price(data.purchasePrice, "Purchase price"), data.salesAccountId, data.inventoryAssetAccountId,
          data.costOfSalesAccountId, data.isActive ? 1 : 0, now, itemId);
    } else {
      sqlite.prepare(`INSERT INTO inventory_items (id, sku, name, description, unit_id, item_type, hs_code, service_accounting_code, sales_price_minor,
        purchase_price_minor, sales_account_id, inventory_asset_account_id, cost_of_sales_account_id,
        is_active, created_at, updated_at) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`)
        .run(id, data.sku || null, data.name, data.description || null, unitId, data.itemType, data.hsCode || null, data.serviceAccountingCode || null, price(data.salesPrice, "Sales price"),
          price(data.purchasePrice, "Purchase price"), data.salesAccountId, data.inventoryAssetAccountId,
          data.costOfSalesAccountId, data.isActive ? 1 : 0, now, now);
    }

    recordActivity(businessId, {
      userId,
      action: itemId ? "updated" : "created",
      entityType: "inventory_item",
      entityId: id,
      entityNumber: data.sku || data.name,
      summary: `${itemId ? "Updated" : "Created"} inventory item "${data.name}"${data.sku ? ` (SKU: ${data.sku})` : ""}`,
      details: { name: data.name, sku: data.sku || null, unitId, salesPrice: data.salesPrice, purchasePrice: data.purchasePrice },
      sqlite,
    });

    if (data.openingQuantity) {
      saveStockAdjustment(businessId, userId, {
        date: data.openingDate || openingStockDate(businessId, userId),
        itemId: id,
        locationId: data.openingLocationId,
        quantityChange: data.openingQuantity,
        unitCost: data.openingUnitCost,
        reason: "Opening Balance",
      }, "post");
    }
  }).immediate();
  if (itemId) checkEInvoicesAgain(businessId, userId);

  return id;
}

export function inventoryItemToInput(item: Record<string, unknown>): InventoryItemInput {
  return {
    sku: (item.sku as string | null) ?? "", name: String(item.name), description: (item.description as string | null) ?? "",
    unitId: String(item.unit_id ?? ""), itemType: (item.item_type as "G" | "S" | "B" | undefined) ?? "G", hsCode: (item.hs_code as string | null) ?? "", serviceAccountingCode: (item.service_accounting_code as string | null) ?? "", salesPrice: item.sales_price_minor == null ? "" : minorToInput(Number(item.sales_price_minor)),
    purchasePrice: item.purchase_price_minor == null ? "" : minorToInput(Number(item.purchase_price_minor)),
    salesAccountId: String(item.sales_account_id), inventoryAssetAccountId: String(item.inventory_asset_account_id),
    costOfSalesAccountId: String(item.cost_of_sales_account_id), isActive: Boolean(item.is_active),
  };
}
