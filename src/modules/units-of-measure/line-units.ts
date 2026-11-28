import { sql } from "drizzle-orm";
import type { getBusinessDb } from "@/core/db/business";

type Db = ReturnType<typeof getBusinessDb>["db"];

/**
 * Sets the unit of measure on a document's lines: the item's unit, or the
 * business default unit for free-text lines. Runs after the lines are inserted,
 * inside the caller's transaction.
 */
export function assignLineUnits(db: Db, table: "sales_invoice_lines" | "sales_credit_note_lines", parentColumn: "invoice_id" | "credit_note_id", parentId: string) {
  db.run(sql`
    UPDATE ${sql.identifier(table)} SET unit_id = COALESCE(
      (SELECT i.unit_id FROM inventory_items i WHERE i.id = ${sql.identifier(table)}.item_id),
      (SELECT u.id FROM units_of_measure u WHERE u.is_default = 1)
    )
    WHERE ${sql.identifier(parentColumn)} = ${parentId} AND unit_id IS NULL
  `);
}
