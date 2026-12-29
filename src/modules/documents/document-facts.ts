import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { userNames } from "@/modules/shared/user-names";

/** Where each kind of document keeps its lines; money has none, and no project. */
const SOURCES = {
  "sales-quote": { table: "sales_quotes", lines: "sales_quote_lines", parent: "quote_id" },
  "sales-order": { table: "sales_orders", lines: "sales_order_lines", parent: "order_id" },
  "sales-proforma": { table: "sales_proformas", lines: "sales_proforma_lines", parent: "proforma_id" },
  "sales-invoice": { table: "sales_invoices", lines: "sales_invoice_lines", parent: "invoice_id" },
  "sales-credit-note": { table: "sales_credit_notes", lines: "sales_credit_note_lines", parent: "credit_note_id" },
  "delivery-note": { table: "delivery_notes", lines: "delivery_note_lines", parent: "delivery_note_id" },
  "sales-receipt": { table: "receipts" },
  "customer-refund": { table: "customer_refunds" },
  "purchase-quote": { table: "purchase_quotes", lines: "purchase_quote_lines", parent: "quote_id" },
  "purchase-order": { table: "purchase_orders", lines: "purchase_order_lines", parent: "purchase_order_id" },
  "purchase-proforma": { table: "purchase_proformas", lines: "purchase_proforma_lines", parent: "proforma_id" },
  "purchase-invoice": { table: "purchase_invoices", lines: "purchase_invoice_lines", parent: "purchase_invoice_id" },
  "debit-note": { table: "debit_notes", lines: "debit_note_lines", parent: "debit_note_id" },
  "goods-receipt": { table: "goods_receipts", lines: "goods_receipt_lines", parent: "goods_receipt_id" },
  "supplier-payment": { table: "supplier_payments" },
  "supplier-refund": { table: "supplier_refunds" },
} as const satisfies Record<string, { table: string; lines?: string; parent?: string }>;

export type FactKind = keyof typeof SOURCES;

export type DocumentFactsData = {
  /** The customer's PO number, the bank's reference: what the other side calls it. */
  reference: string | null;
  /** Of its lines; a line without one has the document's. */
  projects: { id: string; name: string }[];
  /** Null when the person is gone. */
  madeBy: string | null;
};

/** What every document page says about its document beside its own figures. */
export function documentFacts(businessId: string, userId: string, kind: FactKind, id: string): DocumentFactsData {
  const { sqlite } = getBusinessDb(businessId, userId);
  const source: { table: string; lines?: string; parent?: string } = SOURCES[kind];
  const row = sqlite.prepare(`SELECT reference, created_by FROM ${source.table} WHERE id = ?`).get(id) as { reference: string | null; created_by: string | null } | undefined;
  const projects = source.lines
    ? sqlite.prepare(`
        SELECT id, name FROM projects WHERE id IN (
          SELECT COALESCE(l.project_id, d.project_id) FROM ${source.lines} l JOIN ${source.table} d ON d.id = l.${source.parent} WHERE d.id = ?
        ) ORDER BY name
      `).all(id) as { id: string; name: string }[]
    : [];
  return { reference: row?.reference?.trim() || null, projects, madeBy: userNames([row?.created_by]).get(row?.created_by ?? "") ?? null };
}
