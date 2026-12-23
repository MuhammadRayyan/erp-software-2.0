import { randomUUID } from "node:crypto";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { parseQuantityToMicros, quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { assertDateNotLocked } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { assertInventoryPostingOrder, assertInventorySourceIsLatest } from "./inventory-chronology";
import { STOCK_TRANSFER_SOURCE } from "./inventory-format";
import { averageUnitCostMicros, deleteSourceMovements, getStockBalance, insertInventoryMovement, issueValueMinor } from "./inventory-valuation";
import { stockTransferInputSchema, type StockTransferInput } from "./stock-transfer-input";

/**
 * Moves stock of one item between two locations: one movement out and one in,
 * with the same quantity and value. The item's total quantity and value do not
 * change, so nothing is posted to the ledger.
 */
export function createStockTransfer(businessId: string, userId: string, input: StockTransferInput) {
  assertSavePermission(businessId, userId, "inventory", null, "post");
  const data = stockTransferInputSchema.parse(input);
  const { sqlite } = getBusinessDb(businessId, userId);
  const quantity = parseQuantityToMicros(data.quantity);
  const id = randomUUID();

  sqlite.transaction(() => {
    const item = sqlite.prepare("SELECT name, (SELECT u.code FROM units_of_measure u WHERE u.id = inventory_items.unit_id) AS unit FROM inventory_items WHERE id = ?")
      .get(data.itemId) as { name: string; unit: string } | undefined;
    if (!item) throw new Error("Inventory item not found.");
    const location = sqlite.prepare("SELECT code, is_active FROM inventory_locations WHERE id = ?");
    // Stock may leave an inactive location, but not arrive at one.
    const from = location.get(data.fromLocationId) as { code: string; is_active: number } | undefined;
    const to = location.get(data.toLocationId) as { code: string; is_active: number } | undefined;
    if (!from || !to?.is_active) throw new Error("Choose an active inventory location.");

    assertDateNotLocked(sqlite, data.date, "Stock transfer");
    assertInventoryPostingOrder(sqlite, data.date, [
      { itemId: data.itemId, locationId: data.fromLocationId },
      { itemId: data.itemId, locationId: data.toLocationId },
    ]);
    const balance = getStockBalance(sqlite, data.itemId, data.fromLocationId);
    if (quantity > balance.quantityMicros) {
      throw new Error(`Only ${quantityMicrosToInput(Math.max(0, balance.quantityMicros))} ${item.unit} are available at ${from.code}.`);
    }

    const value = issueValueMinor(balance, quantity);
    const movement = {
      date: data.date,
      itemId: data.itemId,
      unitCostMicros: averageUnitCostMicros(value, quantity),
      sourceType: STOCK_TRANSFER_SOURCE,
      sourceId: id,
      description: `${from.code} → ${to.code}`,
      createdAt: new Date().toISOString(),
    };
    insertInventoryMovement(sqlite, { ...movement, locationId: data.fromLocationId, movementType: "adjustment_out", quantityDeltaMicros: -quantity, valueDeltaMinor: -value });
    insertInventoryMovement(sqlite, { ...movement, locationId: data.toLocationId, movementType: "adjustment_in", quantityDeltaMicros: quantity, valueDeltaMinor: value });

    recordActivity(businessId, {
      userId,
      action: "created",
      entityType: "stock_transfer",
      entityId: id,
      summary: `Transferred ${quantityMicrosToInput(quantity)} ${item.unit} of ${item.name} from ${from.code} to ${to.code}`,
      details: { ...data },
      sqlite,
    });
  }).immediate();

  return id;
}

/** Takes a transfer back, as long as neither location's stock of the item has moved since. */
export function deleteStockTransfer(businessId: string, userId: string, transferId: string) {
  assertMutationPermission(businessId, userId, "inventory", "delete");
  const { sqlite } = getBusinessDb(businessId, userId);

  sqlite.transaction(() => {
    const transfer = sqlite.prepare(`
      SELECT m.date, m.item_id, m.quantity_delta_micros AS quantity, m.description, i.name AS item_name
      FROM inventory_movements m INNER JOIN inventory_items i ON i.id = m.item_id
      WHERE m.source_type = ? AND m.source_id = ? AND m.quantity_delta_micros > 0
    `).get(STOCK_TRANSFER_SOURCE, transferId) as { date: string; item_id: string; quantity: number; description: string; item_name: string } | undefined;
    if (!transfer) throw new Error("Stock transfer not found.");
    assertDateNotLocked(sqlite, transfer.date, "Stock transfer");
    assertInventorySourceIsLatest(sqlite, STOCK_TRANSFER_SOURCE, transferId, "This transfer cannot be deleted because stock has moved since. Transfer the stock back instead.");
    deleteSourceMovements(sqlite, STOCK_TRANSFER_SOURCE, transferId);
    recordActivity(businessId, {
      userId,
      action: "deleted",
      entityType: "stock_transfer",
      entityId: transferId,
      summary: `Deleted the transfer of ${quantityMicrosToInput(transfer.quantity)} ${transfer.item_name} (${transfer.description})`,
      details: { ...transfer },
      sqlite,
    });
  }).immediate();
}
