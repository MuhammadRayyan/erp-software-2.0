import { getBusinessDb } from "@/core/db/business";
import { notFullyCredited, PURCHASE_ORDER_SIDE } from "@/modules/documents/engine/order-invoicing";

/** Suppliers in the UAE (or without a country) that have no TRN, with how many purchase invoices claim 5% VAT from them, optionally within dates. Those abroad are in `listVatFromAbroad`. */
export function listSuppliersWithoutTrn(businessId: string, userId: string, period?: { from: string; to: string }): { id: string; name: string; bills: number }[] {
  return getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT s.id, s.name, COUNT(DISTINCT si.id) AS bills
    FROM suppliers s
    INNER JOIN purchase_invoices si ON si.supplier_id = s.id AND si.document_status = 'posted' AND ${notFullyCredited(PURCHASE_ORDER_SIDE)}
    WHERE TRIM(COALESCE(s.trn, '')) = '' AND COALESCE(s.country_code, '') IN ('', 'AE')
      AND EXISTS (SELECT 1 FROM tax_entries te WHERE te.source_type = 'purchase_invoice' AND te.source_id = si.id AND te.vat_category = 'standard' AND te.recoverable_vat_minor > 0
        ${period ? "AND te.tax_date BETWEEN @from AND @to" : ""})
    GROUP BY s.id ORDER BY bills DESC, s.name
  `).all(period ?? {}) as { id: string; name: string; bills: number }[];
}
