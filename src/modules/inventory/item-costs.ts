import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { hasActionPermission } from "@/core/permissions/permissions";
import { minorToInput } from "@/modules/accounting/calculations/money";
import { getBaseCurrency } from "@/modules/currency/currency";
import type { GoodsReceiptInput } from "./goods-receipt-input";
import { getStockBalance, unitCostMinorForValue } from "./inventory-valuation";

/** Whether somebody may see what goods were bought for; without it, lists, pages and forms of stock have quantities only. */
export const maySeeCosts = (businessId: string, userId: string) => hasActionPermission(businessId, userId, "costs", "view");

const NO_COST = "0.00";

/** A goods receipt's form for somebody who may not see its costs. Saving it finds them again (`withKnownCosts`). */
export const withoutCosts = (input: GoodsReceiptInput): GoodsReceiptInput => ({ ...input, lines: input.lines.map((line) => ({ ...line, unitCost: NO_COST })) });

/**
 * The costs of a goods receipt saved by somebody who may not see them, whatever
 * was sent: what the receipt had for the item, else the order, bill or quote it
 * is for (`linked`), else the item's purchase price, else what the item costs in stock.
 */
export function withKnownCosts(businessId: string, userId: string, input: GoodsReceiptInput, saved: GoodsReceiptInput["lines"], linked: GoodsReceiptInput["lines"]): GoodsReceiptInput {
  const { sqlite } = getBusinessDb(businessId, userId);
  const { minor_unit: minorUnit } = getBaseCurrency(sqlite);
  const left = [...saved];
  const ofSaved = (itemId: string) => {
    const at = left.findIndex((line) => line.itemId === itemId);
    // More lines of an item than there were: the last cost goes on.
    return at >= 0 ? left.splice(at, 1)[0].unitCost : saved.findLast((line) => line.itemId === itemId)?.unitCost;
  };
  const ofLinked = (line: GoodsReceiptInput["lines"][number]) => (linked.find((source) => source.itemId === line.itemId
    && ((line.purchaseOrderLineId && source.purchaseOrderLineId === line.purchaseOrderLineId) || (line.purchaseInvoiceLineId && source.purchaseInvoiceLineId === line.purchaseInvoiceLineId)))
    ?? linked.find((source) => source.itemId === line.itemId))?.unitCost;
  return {
    ...input,
    lines: input.lines.map((line) => ({
      ...line,
      unitCost: line.itemId ? ofSaved(line.itemId) ?? ofLinked(line) ?? minorToInput(costOfItem(sqlite, line.itemId), minorUnit) : NO_COST,
    })),
  };
}

function costOfItem(sqlite: Database.Database, itemId: string) {
  const price = sqlite.prepare("SELECT purchase_price_minor FROM inventory_items WHERE id = ?").pluck().get(itemId) as number | null | undefined;
  if (price) return price;
  const { quantityMicros, valueMinor } = getStockBalance(sqlite, itemId);
  return quantityMicros > 0 && valueMinor > 0 ? unitCostMinorForValue(valueMinor, quantityMicros) : 0;
}
