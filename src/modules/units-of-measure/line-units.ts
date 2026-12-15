import { sql } from "drizzle-orm";
import type Database from "better-sqlite3";
import type { getBusinessDb } from "@/core/db/business";

type Db = ReturnType<typeof getBusinessDb>["db"];

/** Every document line table and the column that links it to its document. */
export const LINE_TABLES = {
  sales_invoice_lines: "invoice_id",
  sales_credit_note_lines: "credit_note_id",
  sales_quote_lines: "quote_id",
  sales_order_lines: "order_id",
  purchase_quote_lines: "quote_id",
  purchase_order_lines: "purchase_order_id",
  purchase_invoice_lines: "purchase_invoice_id",
  debit_note_lines: "debit_note_id",
  delivery_note_lines: "delivery_note_id",
  goods_receipt_lines: "goods_receipt_id",
  sales_proforma_lines: "proforma_id",
  purchase_proforma_lines: "proforma_id",
} as const;
export type LineTable = keyof typeof LINE_TABLES;

const assignSql = (table: LineTable) => `
  UPDATE ${table} SET unit_id = COALESCE(
    (SELECT i.unit_id FROM inventory_items i WHERE i.id = ${table}.item_id),
    (SELECT u.id FROM units_of_measure u WHERE u.is_default = 1)
  )
  WHERE ${LINE_TABLES[table]} = ? AND unit_id IS NULL`;

/**
 * Sets the unit of measure on a document's lines: the item's unit, or the
 * business default unit for free-text lines. Runs after the lines are inserted,
 * inside the caller's transaction.
 */
export function assignLineUnitsSql(sqlite: Database.Database, table: LineTable, parentId: string) {
  sqlite.prepare(assignSql(table)).run(parentId);
}

/** Drizzle-handle variant of assignLineUnitsSql. */
export function assignLineUnits(db: Db, table: LineTable, _parentColumn: string, parentId: string) {
  const [before] = assignSql(table).split("?");
  db.run(sql`${sql.raw(before)}${parentId}`);
}
