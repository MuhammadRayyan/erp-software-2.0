import "server-only";
import { goodsMicrosSql, goodsWorth, goodsWorthSql, type GoodsWorthRow } from "@/modules/documents/line-part";

import type Database from "better-sqlite3";
import { convertToBase } from "@/modules/currency/conversion";
import { getBaseCurrency } from "@/modules/currency/currency";
import { onInventorySql } from "./billed-goods";

/** A posted bill's line and what it put on the inventory account, in the base currency. `worthMinor`: what its goods cost in all, more than that on a part of the agreement (`goodsWorth`). */
export type BillLine = { id: string; itemId: string | null; quantityMicros: number; valueMinor: number; worthMinor: number };

/**
 * The Purchase Invoice debits Inventory with each item line's base-currency
 * net amount plus any non-recoverable VAT. Stock received against that line
 * must carry the same value, or Cost of Sales and the GL Inventory balance
 * drift from the stock subledger (foreign currency, discounts, rounding).
 * A bill that is still a draft has posted nothing, so it gives no cost yet;
 * nor does a line that was booked as a cost (`billed-goods`).
 */
export function postedBillLines(sqlite: Database.Database, billId: string): BillLine[] {
  const baseMinorUnit = getBaseCurrency(sqlite).minor_unit;
  const rows = sqlite.prepare(`
    SELECT pil.id, pil.item_id, ${goodsMicrosSql("pil")} AS quantity_micros, pil.net_amount_minor, pil.tax_amount_minor,
      pi.exchange_rate_to_base, c.minor_unit AS currency_minor_unit,
      COALESCE(tc.is_recoverable, 1) AS is_recoverable, ${goodsWorthSql("pil", "pi")}
    FROM purchase_invoice_lines pil
    INNER JOIN purchase_invoices pi ON pi.id = pil.purchase_invoice_id
    LEFT JOIN currencies c ON c.code = pi.currency_code
    LEFT JOIN tax_codes tc ON tc.id = pil.tax_code_id
    WHERE pi.id = ? AND pi.document_status = 'posted' AND pil.quantity_micros > 0 AND ${onInventorySql("pil")}
    ORDER BY pil.position
  `).all(billId) as ({
    id: string;
    item_id: string | null;
    quantity_micros: number;
    net_amount_minor: number;
    tax_amount_minor: number;
    exchange_rate_to_base: string;
    currency_minor_unit: number | null;
    is_recoverable: number;
  } & GoodsWorthRow)[];
  return rows.map((row) => {
    const currencyMinorUnit = row.currency_minor_unit ?? baseMinorUnit;
    const rate = row.exchange_rate_to_base || "1";
    const baseNet = convertToBase(row.net_amount_minor, currencyMinorUnit, baseMinorUnit, rate);
    const baseNonRecoverableTax = row.is_recoverable ? 0 : convertToBase(row.tax_amount_minor, currencyMinorUnit, baseMinorUnit, rate);
    const valueMinor = baseNet + baseNonRecoverableTax;
    return { id: row.id, itemId: row.item_id, quantityMicros: row.quantity_micros, valueMinor, worthMinor: goodsWorth(valueMinor, row) };
  });
}
