import type Database from "better-sqlite3";

/**
 * The documents a delivery note or goods receipt is linked to. Any of a quote,
 * an order and an invoice can be linked, together or alone, as long as they
 * are the same customer's (supplier's) and not cancelled. There are no
 * quantity limits: more can be delivered or received than ordered, as in Manager.
 */
type LinkedDocument = {
  id: string;
  table: "sales_quotes" | "sales_orders" | "sales_invoices" | "purchase_quotes" | "purchase_orders" | "purchase_invoices";
  party: "customer_id" | "supplier_id";
  partyId: string;
  status: "document_status" | "status";
  /** Statuses it can be linked in. */
  allowed: readonly string[];
  /** Said as "Choose a sales order for the selected customer." */
  label: string;
};

export function assertLinkedDocument(sqlite: Database.Database, link: LinkedDocument) {
  const row = sqlite.prepare(`SELECT ${link.party} AS party, ${link.status} AS status FROM ${link.table} WHERE id = ?`).get(link.id) as { party: string; status: string } | undefined;
  const who = link.party === "customer_id" ? "customer" : "supplier";
  if (!row || row.party !== link.partyId) throw new Error(`Choose a ${link.label} for the selected ${who}.`);
  if (!link.allowed.includes(row.status)) throw new Error(`This ${link.label} is ${row.status.replaceAll("_", " ")} and can't be linked.`);
}

/** An invoice of another order can't be linked beside this one: the goods would count on both. */
export function assertInvoiceOfOrder(sqlite: Database.Database, table: "sales_invoices" | "purchase_invoices", invoiceId: string | undefined, orderId: string | undefined) {
  if (!invoiceId || !orderId) return;
  const column = table === "sales_invoices" ? "sales_order_id" : "purchase_order_id";
  const row = sqlite.prepare(`SELECT ${column} AS orderId FROM ${table} WHERE id = ?`).get(invoiceId) as { orderId: string | null } | undefined;
  if (row?.orderId && row.orderId !== orderId) throw new Error("The invoice belongs to another order. Choose the order it was made from, or leave the order empty.");
}

/**
 * The source line each document line stands for: the one it names when that
 * line is still on the source with the same item, else the source's line for
 * the same item (source lines get new ids when the source is edited), else none.
 */
export function matchSourceLines<Line extends { itemId: string | null }>(
  sqlite: Database.Database,
  source: { table: "sales_invoice_lines" | "purchase_order_lines" | "purchase_invoice_lines"; parent: "invoice_id" | "purchase_order_id" | "purchase_invoice_id"; id: string },
  lines: readonly Line[],
  key: keyof Line,
) {
  const rows = source.id
    ? (sqlite.prepare(`SELECT id, item_id FROM ${source.table} WHERE ${source.parent} = ? ORDER BY position`).all(source.id) as { id: string; item_id: string | null }[])
    : [];
  const itemOf = new Map(rows.map((row) => [row.id, row.item_id]));
  for (const line of lines) {
    const named = line[key] as string | null;
    const kept = named && itemOf.has(named) && (itemOf.get(named) ?? null) === (line.itemId || null);
    if (!kept) (line[key] as string | null) = (line.itemId && rows.find((row) => row.item_id === line.itemId)?.id) || null;
  }
}
