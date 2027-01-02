import type Database from "better-sqlite3";

/**
 * A customer, supplier or project made inactive (cancelled) since stays usable
 * where it is already: on the document that is saved again, and on one made
 * from a document that has it (an order from its quote, an invoice from its
 * order or delivery note). Only a document that starts from nothing needs
 * active ones.
 */
const TABLES = {
  sales_quotes: { party: "customer_id", lines: "sales_quote_lines", parent: "quote_id" },
  sales_orders: { party: "customer_id", lines: "sales_order_lines", parent: "order_id" },
  sales_proformas: { party: "customer_id", lines: "sales_proforma_lines", parent: "proforma_id" },
  sales_invoices: { party: "customer_id", lines: "sales_invoice_lines", parent: "invoice_id" },
  delivery_notes: { party: "customer_id", lines: "delivery_note_lines", parent: "delivery_note_id" },
  purchase_quotes: { party: "supplier_id", lines: "purchase_quote_lines", parent: "quote_id" },
  purchase_orders: { party: "supplier_id", lines: "purchase_order_lines", parent: "purchase_order_id" },
  purchase_proformas: { party: "supplier_id", lines: "purchase_proforma_lines", parent: "proforma_id" },
  purchase_invoices: { party: "supplier_id", lines: "purchase_invoice_lines", parent: "purchase_invoice_id" },
  goods_receipts: { party: "supplier_id", lines: "goods_receipt_lines", parent: "goods_receipt_id" },
} as const;

export type KeptFrom = readonly [table: keyof typeof TABLES, id: string | null | undefined];

export function keptRecords(sqlite: Database.Database, documents: readonly KeptFrom[]): { partyIds: string[]; projectIds: string[]; currencyCodes: string[] } {
  const partyIds: string[] = [];
  const projectIds: string[] = [];
  const currencyCodes: string[] = [];
  for (const [table, id] of documents) {
    if (!id) continue;
    const { party, lines, parent } = TABLES[table];
    const header = sqlite.prepare(`SELECT ${party} AS party, project_id AS project, ${table === "goods_receipts" ? "NULL" : "currency_code"} AS currency FROM ${table} WHERE id = ?`).get(id) as { party: string; project: string | null; currency: string | null } | undefined;
    if (!header) continue;
    partyIds.push(header.party);
    if (header.currency) currencyCodes.push(header.currency);
    if (header.project) projectIds.push(header.project);
    projectIds.push(...sqlite.prepare(`SELECT DISTINCT project_id FROM ${lines} WHERE ${parent} = ? AND project_id IS NOT NULL`).pluck().all(id) as string[]);
  }
  return { partyIds, projectIds, currencyCodes };
}
