import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { RETURNED_TO_SUPPLIER } from "@/modules/inventory/stock-adjustment-reasons";

export type GoodsInStock = { itemId: string; name: string; quantity: string; /** The stock adjustment that takes them out, filled in. */ adjustment: string };

/**
 * A debit note gives the money for goods back, not the goods: what it debits of
 * a purchase invoice's items on the account of stock adjustments is still in
 * stock until an adjustment takes it out (one with this note's number in its
 * notes). Nothing for items that aren't in stock.
 */
export function goodsStillInStock(businessId: string, userId: string, noteId: string): GoodsInStock[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const rows = sqlite.prepare(`
    SELECT i.id AS itemId, i.name, n.debit_note_number AS number, SUM(l.quantity_micros) AS micros,
      CASE WHEN COUNT(DISTINCT COALESCE(l.project_id, n.project_id, '')) = 1 THEN MAX(COALESCE(l.project_id, n.project_id, '')) ELSE '' END AS projectId,
      (SELECT COALESCE(SUM(m.quantity_delta_micros), 0) FROM inventory_movements m WHERE m.item_id = i.id) AS stockMicros,
      (SELECT m.location_id FROM inventory_movements m WHERE m.item_id = i.id GROUP BY m.location_id ORDER BY SUM(m.quantity_delta_micros) DESC LIMIT 1) AS locationId,
      (SELECT COALESCE(-SUM(sa.quantity_delta_micros), 0) FROM stock_adjustments sa WHERE sa.item_id = i.id AND sa.document_status = 'posted'
        AND instr(' ' || replace(replace(replace(COALESCE(sa.notes, ''), char(10), ' '), ',', ' '), '.', ' ') || ' ', ' ' || n.debit_note_number || ' ') > 0) AS takenMicros
    FROM debit_notes n
    INNER JOIN debit_note_lines l ON l.debit_note_id = n.id
    INNER JOIN inventory_items i ON i.id = l.item_id
    WHERE n.id = ? AND n.document_status = 'posted' AND l.expense_account_id = (SELECT inventory_adjustment_account_id FROM business_accounting_settings WHERE id = 'default')
    GROUP BY i.id ORDER BY MIN(l.position)
  `).all(noteId) as { itemId: string; name: string; number: string; micros: number; projectId: string; stockMicros: number; locationId: string | null; takenMicros: number }[];
  return rows.flatMap((row) => {
    const left = Math.min(row.micros - row.takenMicros, row.stockMicros);
    if (left <= 0) return [];
    const quantity = quantityMicrosToInput(left);
    const query = new URLSearchParams({ itemId: row.itemId, quantity: `-${quantity}`, reason: RETURNED_TO_SUPPLIER, notes: row.number, ...(row.locationId ? { locationId: row.locationId } : {}), ...(row.projectId ? { projectId: row.projectId } : {}) });
    return [{ itemId: row.itemId, name: row.name, quantity, adjustment: `/b/${businessId}/inventory/adjustments/new?${query}` }];
  });
}
