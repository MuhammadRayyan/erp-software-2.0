import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { goodsAreSettled } from "@/modules/accounting/services/debit-note-posting-service";
import { RETURNED_TO_SUPPLIER } from "@/modules/inventory/stock-adjustment-reasons";
import { debitedGoodsOfBill } from "./debited-goods";

export type GoodsInStock = {
  itemId: string; name: string; quantity: string;
  /** Debited below the invoice's price: they may have stayed and become cheaper, so it is a question. */ asked: boolean;
  /** Their lines can go to the cost of sales as they are ("They stay"). */ canStay: boolean;
  /** The stock adjustment that takes them out, filled in. */ adjustment: string;
};

/**
 * A debit note gives the money for goods back, not the goods: what it debits of
 * a purchase invoice's items on the account of stock adjustments is still in
 * stock until an adjustment takes it out (one with this note's number in its
 * notes). Nothing for goods that never came (`debitedGoodsOfBill`).
 */
export function goodsStillInStock(businessId: string, userId: string, noteId: string): GoodsInStock[] {
  const { sqlite } = getBusinessDb(businessId, userId);
  const note = sqlite.prepare("SELECT purchase_invoice_id AS billId, debit_note_number AS number FROM debit_notes WHERE id = ? AND document_status = 'posted' AND purchase_invoice_id IS NOT NULL").get(noteId) as { billId: string; number: string } | undefined;
  const goods = note ? debitedGoodsOfBill(sqlite, note.billId).filter((line) => line.noteId === noteId) : [];
  if (!note || !goods.length || !goodsAreSettled(sqlite, noteId)) return [];
  const items = new Map((sqlite.prepare(`
    SELECT i.id AS itemId, i.name,
      CASE WHEN COUNT(DISTINCT COALESCE(l.project_id, n.project_id, '')) = 1 THEN MAX(COALESCE(l.project_id, n.project_id, '')) ELSE '' END AS projectId,
      (SELECT COALESCE(SUM(m.quantity_delta_micros), 0) FROM inventory_movements m WHERE m.item_id = i.id) AS stockMicros,
      (SELECT m.location_id FROM inventory_movements m WHERE m.item_id = i.id GROUP BY m.location_id ORDER BY SUM(m.quantity_delta_micros) DESC LIMIT 1) AS locationId,
      (SELECT COALESCE(-SUM(sa.quantity_delta_micros), 0) FROM stock_adjustments sa WHERE sa.item_id = i.id AND sa.document_status = 'posted'
        AND instr(' ' || replace(replace(replace(COALESCE(sa.notes, ''), char(10), ' '), ',', ' '), '.', ' ') || ' ', ' ' || n.debit_note_number || ' ') > 0) AS takenMicros
    FROM debit_notes n INNER JOIN debit_note_lines l ON l.debit_note_id = n.id INNER JOIN inventory_items i ON i.id = l.item_id
    WHERE n.id = ? GROUP BY i.id`).all(noteId) as { itemId: string; name: string; projectId: string; stockMicros: number; locationId: string | null; takenMicros: number }[]).map((item) => [item.itemId, item]));
  return [...Map.groupBy(goods, (line) => line.itemId)].flatMap(([itemId, lines]) => {
    const item = items.get(itemId)!;
    const came = lines.filter((line) => !line.lowered).reduce((sum, line) => sum + line.quantityMicros - line.neverMicros, 0);
    const cheaper = Math.min(lines.filter((line) => line.lowered).reduce((sum, line) => sum + line.quantityMicros, 0), Math.max(...lines.map((line) => line.receivedMicros)));
    const left = Math.min((came || cheaper) - item.takenMicros, item.stockMicros);
    if (left <= 0) return [];
    const quantity = quantityMicrosToInput(left);
    const query = new URLSearchParams({ itemId, quantity: `-${quantity}`, reason: RETURNED_TO_SUPPLIER, notes: note.number, ...(item.locationId ? { locationId: item.locationId } : {}), ...(item.projectId ? { projectId: item.projectId } : {}) });
    // Not once some were taken out, nor while the line also has goods that never came: those have to stay off the inventory account.
    const canStay = item.takenMicros <= 0 && lines.every((line) => !line.neverMicros);
    return [{ itemId, name: item.name, quantity, asked: !came, canStay, adjustment: `/b/${businessId}/inventory/adjustments/new?${query}` }];
  });
}
