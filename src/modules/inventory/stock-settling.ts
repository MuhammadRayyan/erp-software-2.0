import type Database from "better-sqlite3";
import { bookedStockDifferences, isCoverDifference, mergedStockDifferences, repostPurchaseInvoice, stockDifferenceEntries } from "@/modules/accounting/services/purchase-invoice-posting-service";
import { settleDebitedGoods } from "@/modules/accounting/services/debit-note-posting-service";
import { isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { debitedGoodsOfBill } from "@/modules/debit-notes/debited-goods";
import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import { onInventorySql } from "./billed-goods";
import { formatQuantityMicros } from "./inventory-format";
import { coverDifferences } from "./paper-goods";

type Sqlite = Database.Database;

type Group = { key: string; orderId: string | null; billed: number; cost: number; stock: number; paper: number; bill: string | null; receipt: string | null };

/** An item's posted bills and goods receipts, those of one order together. */
function groupsOf(sqlite: Sqlite, itemId: string): Group[] {
  const bills = sqlite.prepare(`SELECT si.id, si.internal_number AS number, si.purchase_order_id AS orderId, ${onInventorySql("l")} AS stock, SUM(l.quantity_micros) AS micros
      FROM purchase_invoice_lines l INNER JOIN purchase_invoices si ON si.id = l.purchase_invoice_id
      WHERE l.item_id = ? AND si.document_status = 'posted' GROUP BY si.id, 4 ORDER BY si.invoice_date, si.created_at`).all(itemId) as { id: string; number: string; orderId: string | null; stock: number; micros: number }[];
  const receipts = sqlite.prepare(`SELECT gr.id, gr.receipt_number AS number, si.id AS billId, COALESCE(gr.purchase_order_id, si.purchase_order_id) AS orderId, SUM(l.quantity_micros) AS micros,
        EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = 'goods_receipt' AND m.source_id = gr.id AND m.source_line_id = l.id) AS moved
      FROM goods_receipt_lines l INNER JOIN goods_receipts gr ON gr.id = l.goods_receipt_id
      LEFT JOIN purchase_invoices si ON si.id = gr.purchase_invoice_id AND si.document_status = 'posted'
      WHERE l.item_id = ? AND gr.document_status = 'posted' GROUP BY gr.id, 6 ORDER BY gr.date, gr.created_at`).all(itemId) as { id: string; number: string; billId: string | null; orderId: string | null; micros: number; moved: number }[];
  const groups = new Map<string, Group>();
  const group = (key: string, orderId: string | null) => {
    if (!groups.has(key)) groups.set(key, { key, orderId, billed: 0, cost: 0, stock: 0, paper: 0, bill: null, receipt: null });
    return groups.get(key)!;
  };
  for (const bill of bills) {
    const of = group(bill.orderId ?? bill.id, bill.orderId);
    if (!bill.stock) { of.cost += bill.micros; continue; }
    // Goods that a debit note says never came are not waited for.
    of.billed += bill.micros - debitedGoodsOfBill(sqlite, bill.id).reduce((sum, line) => sum + (line.itemId === itemId ? line.neverMicros : 0), 0);
    of.bill = bill.number;
  }
  for (const receipt of receipts) {
    const of = group(receipt.orderId ?? receipt.billId ?? receipt.id, receipt.orderId);
    if (receipt.moved) { of.stock += receipt.micros; of.receipt = receipt.number; } else of.paper += receipt.micros;
  }
  return [...groups.values()];
}

/**
 * Why "Track stock" of an item has to stay on although nothing is in stock, or
 * null: its goods are on the inventory account and still to come, came and are
 * not billed, or an order has more of them to come.
 */
export function openStock(sqlite: Sqlite, itemId: string, item: { name: string; unit: string | null; what?: string }): string | null {
  const of = (micros: number) => `${formatQuantityMicros(micros)} ${item.unit ?? ""} of ${item.name}`;
  for (const group of groupsOf(sqlite, itemId)) {
    if (!group.billed && !group.stock) continue;
    const came = group.stock + Math.max(0, group.paper - group.cost);
    if (group.billed > came) {
      return `${of(group.billed - came)} on purchase invoice ${group.bill} are still to receive. Receive them first. If they were never ${item.what ?? "for stock"}, use ${CANCEL_OR_CORRECT} on that invoice, change the item, then post the copy.`;
    }
    if (group.stock && came > group.billed) return `${of(came - group.billed)} on goods receipt ${group.receipt} are not on a purchase invoice yet. Bill them first.`;
    const order = group.orderId ? sqlite.prepare(`SELECT o.order_number AS number, SUM(l.quantity_micros) AS micros FROM purchase_orders o INNER JOIN purchase_order_lines l ON l.purchase_order_id = o.id
      WHERE o.id = ? AND l.item_id = ? AND o.status = 'issued'`).get(group.orderId, itemId) as { number: string | null; micros: number | null } : null;
    const left = (order?.micros ?? 0) - group.stock - group.paper;
    if (order?.number && left > 0) return `Purchase order ${order.number} still has ${of(left)} to come. Receive and bill them first, or close the order.`;
  }
  return null;
}

export type StockChange = { /** Goods receipts came, went or changed their bill: one that is on none can be what a debit note's bill brought. */ received?: boolean; itemIds?: readonly (string | null | undefined)[]; billIds?: readonly (string | null | undefined)[]; orderIds?: readonly (string | null | undefined)[] };

const known = (ids: StockChange["billIds"]) => [...new Set((ids ?? []).filter((id): id is string => Boolean(id)))];

/**
 * Call last, inside the transaction that posted, changed or voided a bill, a
 * goods receipt, a delivery note, a debit note or a stock adjustment.
 *
 *  - The bills and those of the orders are posted again when what their goods
 *    cost without going into stock has changed (`coverDifferences`). A bill of
 *    the order in a closed period stays as it is.
 *  - An item whose stock is tracked no more, and that has some again or goods on
 *    the inventory account, is tracked again: else the rest would stay there.
 */
export function settleStock(sqlite: Sqlite, actor: { businessId: string; userId: string }, changed: StockChange) {
  const billIds = known(changed.billIds);
  const orderIds = known(changed.orderIds);
  const bills = sqlite.prepare(`SELECT pi.id, pi.invoice_date AS date FROM purchase_invoices pi WHERE pi.document_status = 'posted' AND (pi.id IN (SELECT value FROM json_each(@bills))
      OR pi.purchase_order_id IN (SELECT value FROM json_each(@orders)) OR pi.purchase_order_id IN (SELECT purchase_order_id FROM purchase_invoices WHERE id IN (SELECT value FROM json_each(@bills))))
      AND EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = pi.id AND l.item_id IS NOT NULL AND ${onInventorySql("l")})`)
    .all({ bills: JSON.stringify(billIds), orders: JSON.stringify(orderIds) }) as { id: string; date: string }[];
  const reposted: string[] = [];
  for (const bill of bills) {
    const booked = bookedStockDifferences(sqlite, bill.id);
    const others = booked.filter((entry) => !isCoverDifference(entry));
    const due = mergedStockDifferences([...others, ...stockDifferenceEntries(sqlite, bill.id, coverDifferences(sqlite, bill.id, others))]);
    const amounts = (entries: typeof booked) => JSON.stringify(entries.map((entry) => `${entry.description}|${entry.costAccountId}|${entry.inventoryAccountId}|${entry.amountMinor}`).sort());
    if (amounts(due) === amounts(booked) || (!billIds.includes(bill.id) && isDateLocked(sqlite, bill.date))) continue;
    repostPurchaseInvoice(sqlite, bill.id, due);
    reposted.push(bill.id);
  }
  // What a debit note says never came may have come on paper.
  if (reposted.length || changed.received) settleDebitedGoods(sqlite, actor, { billIds: reposted, itemIds: changed.received ? known(changed.itemIds) : [] });
  const items = sqlite.prepare(`SELECT i.id, i.name, i.sku, (SELECT u.code FROM units_of_measure u WHERE u.id = i.unit_id) AS unit, COALESCE((SELECT SUM(m.quantity_delta_micros) FROM inventory_movements m WHERE m.item_id = i.id), 0) AS micros
      FROM inventory_items i WHERE i.track_stock = 0 AND i.item_type <> 'S' AND (i.id IN (SELECT value FROM json_each(@items)) OR i.id IN (SELECT l.item_id FROM purchase_invoice_lines l WHERE l.purchase_invoice_id IN (SELECT value FROM json_each(@bills))))
        AND EXISTS (SELECT 1 FROM inventory_movements m WHERE m.item_id = i.id UNION ALL SELECT 1 FROM purchase_invoice_lines l WHERE l.item_id = i.id AND ${onInventorySql("l")})`)
    .all({ items: JSON.stringify(known(changed.itemIds)), bills: JSON.stringify(billIds) }) as { id: string; name: string; sku: string | null; unit: string | null; micros: number }[];
  for (const item of items) {
    if (!item.micros && !openStock(sqlite, item.id, item)) continue;
    sqlite.prepare("UPDATE inventory_items SET track_stock = 1, updated_at = ? WHERE id = ?").run(new Date().toISOString(), item.id);
    recordActivity(actor.businessId, { userId: actor.userId, action: "updated", entityType: "inventory_item", entityId: item.id, entityNumber: item.sku || item.name, summary: `Track stock on again for "${item.name}": some of it is in stock or on the inventory account`, sqlite });
  }
}
