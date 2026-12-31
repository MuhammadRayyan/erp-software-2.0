import type Database from "better-sqlite3";
import { bookedStockDifferences, isCoverDifference, mergedStockDifferences, repostPurchaseInvoice, stockDifferenceEntries } from "@/modules/accounting/services/purchase-invoice-posting-service";
import { settleDebitedGoods } from "@/modules/accounting/services/debit-note-posting-service";
import { isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { debitedGoodsOfBill } from "@/modules/debit-notes/debited-goods";
import { REFUND_OR_CANCEL } from "@/lib/undo-words";
import { onInventorySql } from "./billed-goods";
import { formatQuantityMicros } from "./inventory-format";
import { billsOfAgreement, coverDifferences, flowOf } from "./paper-goods";
import { goodsMicrosSql, goodsTogether, namesAllPiecesSql } from "@/modules/documents/line-part";
import { agreedLines } from "@/modules/documents/engine/invoice-agreement";
import { PURCHASE_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { purchaseDocumentNameSql } from "@/modules/documents/engine/purchase-document-name";

type Sqlite = Database.Database;

type Group = { orderId: string | null; billed: number; cost: number; stock: number; paper: number; bill: string | null; receipt: string | null; /** Billed for part of its amount only. */ short: boolean };

/** An item's posted bills and goods receipts, those of one flow (`flowOf`) together. */
function groupsOf(sqlite: Sqlite, itemId: string): Group[] {
  type Bill = { invoiceId: string; name: string; orderId: string | null; stock: number; micros: number; allPieces: number; minor: number; never: number };
  const bills = (sqlite.prepare(`SELECT si.id AS invoiceId, ${purchaseDocumentNameSql("si")} AS name, si.purchase_order_id AS orderId, ${onInventorySql("l")} AS stock, ${goodsMicrosSql("l")} AS micros, ${namesAllPiecesSql("l")} AS allPieces, l.net_amount_minor + l.document_discount_net_minor AS minor
      FROM purchase_invoice_lines l INNER JOIN purchase_invoices si ON si.id = l.purchase_invoice_id
      WHERE l.item_id = ? AND si.document_status = 'posted' ORDER BY si.invoice_date, si.created_at`).all(itemId) as Omit<Bill, "never">[]).map((bill) => ({ ...bill, never: 0 }));
  // Goods that a debit note says never came are not waited for.
  for (const [billId, [first]] of Map.groupBy(bills.filter((bill) => bill.stock), (bill) => bill.invoiceId)) {
    first.never = debitedGoodsOfBill(sqlite, billId).reduce((sum, line) => sum + (line.itemId === itemId ? line.neverMicros : 0), 0);
  }
  const receipts = sqlite.prepare(`SELECT gr.id, gr.receipt_number AS number, si.id AS billId, COALESCE(gr.purchase_order_id, si.purchase_order_id) AS orderId, (SELECT COALESCE(q.root_quote_id, q.id) FROM purchase_quotes q WHERE q.id = gr.purchase_quote_id) AS quote, SUM(l.quantity_micros) AS micros,
        EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = 'goods_receipt' AND m.source_id = gr.id AND m.source_line_id = l.id) AS moved
      FROM goods_receipt_lines l INNER JOIN goods_receipts gr ON gr.id = l.goods_receipt_id
      LEFT JOIN purchase_invoices si ON si.id = gr.purchase_invoice_id AND si.document_status = 'posted'
      WHERE l.item_id = ? AND gr.document_status = 'posted' GROUP BY gr.id, 7 ORDER BY gr.date, gr.created_at`).all(itemId) as { id: string; number: string; billId: string | null; orderId: string | null; quote: string | null; micros: number; moved: number }[];
  const flows = new Map([...new Set(bills.map((bill) => bill.invoiceId))].map((id) => [id, flowOf(sqlite, id)]));
  const keyOf = (billId: string) => flows.get(billId)!.orderId ?? flows.get(billId)!.agreement ?? billId;
  const quotes = new Set(bills.map((bill) => keyOf(bill.invoiceId)));
  const cameFor = Map.groupBy(receipts, (receipt) => receipt.orderId ?? (receipt.billId ? keyOf(receipt.billId) : receipt.quote && quotes.has(receipt.quote) ? receipt.quote : receipt.id));
  const billedFor = Map.groupBy(bills, (bill) => keyOf(bill.invoiceId));
  const sum = (rows: readonly { micros: number }[]) => rows.reduce((total, row) => total + row.micros, 0);
  return [...new Set([...billedFor.keys(), ...cameFor.keys()])].map((key): Group => {
    const own = billedFor.get(key) ?? [];
    const came = cameFor.get(key) ?? [];
    const flow = own.length ? flows.get(own[0].invoiceId)! : null;
    const agreedLinesOf = flow?.agreement ? agreedLines(sqlite, PURCHASE_FULFILMENT, [flow.agreement]).filter((line) => line.itemId === itemId).map((line) => ({ micros: line.quantityMicros, minor: line.netMinor }))
      : sqlite.prepare("SELECT quantity_micros AS micros, net_amount_minor + document_discount_net_minor AS minor FROM purchase_order_lines WHERE purchase_order_id = ? AND item_id = ?").all(key, itemId) as { micros: number; minor: number }[];
    const minor = (rows: readonly { minor: number }[]) => rows.reduce((total, row) => total + row.minor, 0);
    const onStock = own.filter((bill) => bill.stock);
    const inStock = came.filter((receipt) => receipt.moved);
    return {
      orderId: came[0]?.orderId ?? own[0]?.orderId ?? null,
      billed: goodsTogether(onStock, sum(agreedLinesOf)) - onStock.reduce((total, bill) => total + bill.never, 0),
      cost: goodsTogether(own.filter((bill) => !bill.stock), sum(agreedLinesOf)),
      stock: sum(inStock), paper: sum(came) - sum(inStock),
      bill: onStock.at(-1)?.name ?? null, receipt: inStock.at(-1)?.number ?? null,
      short: onStock.some((bill) => bill.allPieces) && BigInt(minor(own)) * 1000n < BigInt(minor(agreedLinesOf)) * 995n,
    };
  });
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
      return `${of(group.billed - came)} on purchase invoice ${group.bill} are still to receive. Receive them first. If they were never ${item.what ?? "for stock"}, use ${REFUND_OR_CANCEL} on that invoice, change the item, then post the copy.`;
    }
    if (group.stock && came > group.billed) return `${of(came - group.billed)} on goods receipt ${group.receipt} are not on a purchase invoice yet. Bill them first.`;
    if (group.short) return `${item.name} is billed in part on purchase invoice ${group.bill}. Bill the rest first.`;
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
  // The parts of one quote or pro forma share what came, as the bills of an order do; also when the last part was just voided.
  const parts = billIds.flatMap((id) => billsOfAgreement(sqlite, id).billIds);
  const bills = sqlite.prepare(`SELECT pi.id, pi.invoice_date AS date FROM purchase_invoices pi WHERE pi.document_status = 'posted' AND (pi.id IN (SELECT value FROM json_each(@bills)) OR pi.id IN (SELECT value FROM json_each(@parts))
      OR pi.purchase_order_id IN (SELECT value FROM json_each(@orders)) OR pi.purchase_order_id IN (SELECT purchase_order_id FROM purchase_invoices WHERE id IN (SELECT value FROM json_each(@bills))))
      AND EXISTS (SELECT 1 FROM purchase_invoice_lines l WHERE l.purchase_invoice_id = pi.id AND l.item_id IS NOT NULL AND ${onInventorySql("l")})`)
    .all({ bills: JSON.stringify(billIds), parts: JSON.stringify(parts), orders: JSON.stringify(orderIds) }) as { id: string; date: string }[];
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
