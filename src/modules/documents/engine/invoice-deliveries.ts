import "server-only";

import type Database from "better-sqlite3";
import { PURCHASE_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";

/**
 * An invoice's delivery notes (a bill's goods receipts) when the invoice is
 * edited. One that moved stock locks the invoice until it is void. The others
 * (drafts, void ones, free text only, or without "Update stock") don't, so
 * their links follow the edit: its lines get new ids when it is saved.
 */

type Sqlite = Database.Database;
type InvoiceLine = { id: string; item_id: string | null; description: string };

const WORDS = {
  delivery_notes: { source: "delivery_note", label: "delivery note", invoice: "sales invoice", party: "customer", partyColumn: "customer_id" },
  goods_receipts: { source: "goods_receipt", label: "goods receipt", invoice: "purchase invoice", party: "supplier", partyColumn: "supplier_id" },
} as const;

/** Why the invoice can't be edited because of its deliveries, or null. */
export function deliveryEditLock(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string): string | null {
  const words = WORDS[side.documents];
  const row = sqlite.prepare(`SELECT d.${side.documentNumber} AS number FROM ${side.documents} d
      WHERE d.${side.documentInvoice} = ? AND d.document_status <> 'void'
        AND EXISTS (SELECT 1 FROM inventory_movements m WHERE m.source_type = '${words.source}' AND m.source_id = d.id)
      ORDER BY d.date, d.created_at, d.rowid LIMIT 1`).get(invoiceId) as { number: string } | undefined;
  return row ? `This ${words.invoice} can't be edited: ${words.label} ${row.number} moved its stock. Void the ${words.label} first.` : null;
}

/** Refuses giving the invoice to another customer (supplier) while a delivery note (goods receipt) that is not void names the old one. */
export function assertDeliveriesKeepParty(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, partyId: string) {
  const words = WORDS[side.documents];
  const row = sqlite.prepare(`SELECT ${side.documentNumber} AS number FROM ${side.documents}
      WHERE ${side.documentInvoice} = ? AND document_status <> 'void' AND ${words.partyColumn} <> ? ORDER BY date, created_at, rowid LIMIT 1`).get(invoiceId, partyId) as { number: string } | undefined;
  if (row) throw new Error(`Cannot change the ${words.party}: ${words.label} ${row.number} belongs to this invoice. Void or delete it first.`);
}

function invoiceLines(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string) {
  return sqlite.prepare(`SELECT id, item_id, description FROM ${side.order.invoiceLines} WHERE ${side.order.invoiceLineInvoice} = ? ORDER BY position`).all(invoiceId) as InvoiceLine[];
}

/**
 * The new line each old one became: the same item and wording (same place
 * first), then the same item, then the same place for a reworded free-text
 * line. An item split over fewer lines shares the one that is left; a line
 * that is gone maps to nothing.
 */
export function matchEditedLines(before: readonly InvoiceLine[], after: readonly InvoiceLine[]): Map<string, string> {
  const matched = new Map<string, string>();
  const taken = new Set<string>();
  const same = (a: InvoiceLine, b: InvoiceLine) => a.item_id === b.item_id && a.description === b.description;
  const rules: ((old: InvoiceLine, position: number) => InvoiceLine | undefined)[] = [
    (old, position) => (after[position] && same(old, after[position]) ? after[position] : undefined),
    (old) => after.find((line) => !taken.has(line.id) && same(old, line)),
    (old) => (old.item_id ? after.find((line) => !taken.has(line.id) && line.item_id === old.item_id) : undefined),
    (old, position) => (!old.item_id && after[position] && !after[position].item_id && !taken.has(after[position].id) ? after[position] : undefined),
    (old) => (old.item_id ? after.find((line) => line.item_id === old.item_id) : undefined),
  ];
  for (const rule of rules) {
    before.forEach((old, position) => {
      if (matched.has(old.id)) return;
      const line = rule(old, position);
      if (!line) return;
      matched.set(old.id, line.id);
      taken.add(line.id);
    });
  }
  return matched;
}

/**
 * Lets go of the invoice's lines before an edit deletes them. The function it
 * returns, called once the new lines are in, links the delivery lines to them.
 */
export function holdDeliveryLines(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string): () => void {
  const column = side === PURCHASE_FULFILMENT ? "purchase_invoice_line_id" : "sales_invoice_line_id";
  const linked = sqlite.prepare(`SELECT dl.id, dl.${column} AS line_id FROM ${side.documentLines} dl
      INNER JOIN ${side.order.invoiceLines} il ON il.id = dl.${column} WHERE il.${side.order.invoiceLineInvoice} = ?`).all(invoiceId) as { id: string; line_id: string }[];
  if (!linked.length) return () => undefined;
  const before = invoiceLines(sqlite, side, invoiceId);
  const link = sqlite.prepare(`UPDATE ${side.documentLines} SET ${column} = ? WHERE id = ?`);
  for (const line of linked) link.run(null, line.id);
  return () => {
    const matched = matchEditedLines(before, invoiceLines(sqlite, side, invoiceId));
    for (const line of linked) link.run(matched.get(line.line_id) ?? null, line.id);
  };
}

/**
 * The invoice moved to another order, or to none: its delivery notes (goods
 * receipts) on the old one go with it, or the goods would count on an order the
 * invoice has left. Void ones stay as they were.
 */
export function moveDeliveriesToOrder(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string, previousOrderId: string | null, orderId: string | null) {
  if (!previousOrderId || previousOrderId === orderId) return;
  const where = `${side.documentInvoice} = ? AND ${side.documentOrder} = ? AND document_status <> 'void'`;
  if (side === PURCHASE_FULFILMENT) {
    // Found again by item when the receipt is saved.
    sqlite.prepare(`UPDATE goods_receipt_lines SET purchase_order_line_id = NULL WHERE goods_receipt_id IN (SELECT id FROM goods_receipts WHERE ${where})`).run(invoiceId, previousOrderId);
  }
  sqlite.prepare(`UPDATE ${side.documents} SET ${side.documentOrder} = ? WHERE ${where}`).run(orderId, invoiceId, previousOrderId);
}
