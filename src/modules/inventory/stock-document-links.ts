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
  /** Statuses it can be linked in; null: any. */
  allowed: readonly string[] | null;
  /** Said as "Choose a sales order for the selected customer." */
  label: string;
};

export function assertLinkedDocument(sqlite: Database.Database, link: LinkedDocument) {
  const row = sqlite.prepare(`SELECT ${link.party} AS party, ${link.status} AS status FROM ${link.table} WHERE id = ?`).get(link.id) as { party: string; status: string } | undefined;
  const who = link.party === "customer_id" ? "customer" : "supplier";
  if (!row || row.party !== link.partyId) throw new Error(`Choose a ${link.label} for the selected ${who}.`);
  if (link.allowed && !link.allowed.includes(row.status)) throw new Error(`This ${link.label} is ${row.status.replaceAll("_", " ")} and can't be linked.`);
}

/**
 * A quote can be linked while it is open. The one the delivery note (goods
 * receipt) `documentId` has already stays, also once it is revised or
 * cancelled: the goods went out on it.
 */
export function assertLinkedQuote(
  sqlite: Database.Database,
  link: Pick<LinkedDocument, "id" | "table" | "party" | "partyId" | "label">,
  document: { table: "delivery_notes" | "goods_receipts"; column: "sales_quote_id" | "purchase_quote_id"; id: string | undefined },
) {
  const kept = document.id && sqlite.prepare(`SELECT 1 FROM ${document.table} WHERE id = ? AND ${document.column} = ?`).get(document.id, link.id);
  assertLinkedDocument(sqlite, { ...link, status: "document_status", allowed: kept ? null : ["draft", "sent", "accepted"] });
}

/**
 * An invoice is linked once it is posted. One made from the delivery note
 * (goods receipt) `documentId` is on it while still a draft, and stays.
 */
export function assertLinkedInvoice(
  sqlite: Database.Database,
  link: Pick<LinkedDocument, "id" | "table" | "party" | "partyId" | "label">,
  document: { table: "delivery_notes" | "goods_receipts"; column: "sales_invoice_id" | "purchase_invoice_id"; id: string | undefined },
) {
  const kept = document.id && sqlite.prepare(`SELECT 1 FROM ${document.table} WHERE id = ? AND ${document.column} = ?`).get(document.id, link.id);
  assertLinkedDocument(sqlite, { ...link, status: "document_status", allowed: kept ? ["draft", "pending_approval", "posted"] : ["posted"] });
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

/** The projects a posted document has already: they may be cancelled since (`validateProjectReferences`). */
export function postedProjectIds(sqlite: Database.Database, table: "delivery_notes" | "goods_receipts", documentId: string | undefined): string[] {
  if (!documentId) return [];
  const line = table === "delivery_notes" ? { table: "delivery_note_lines", parent: "delivery_note_id" } : { table: "goods_receipt_lines", parent: "goods_receipt_id" };
  return sqlite.prepare(`SELECT project_id FROM ${table} WHERE id = @id AND document_status = 'posted' AND project_id IS NOT NULL
    UNION SELECT l.project_id FROM ${line.table} l INNER JOIN ${table} d ON d.id = l.${line.parent} WHERE d.id = @id AND d.document_status = 'posted' AND l.project_id IS NOT NULL`).pluck().all({ id: documentId }) as string[];
}
