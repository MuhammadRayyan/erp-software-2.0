import "server-only";

import type Database from "better-sqlite3";
import { formatDate } from "@/core/format";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { firstOpenDay } from "@/modules/accounting/services/void-day-service";
import { codesReachVat, isVatDateLocked } from "@/modules/tax/tax-lock-service";

/**
 * A purchase invoice that arrives after its month was closed or its VAT return
 * finished. It keeps the supplier's date (`supplier_invoice_date`) and is
 * booked, VAT included, on the first open day (`invoice_date` and `tax_date`),
 * so ledger, ageing, statement and VAT return have it on one day.
 *
 * Input VAT belongs in the first return after the tax invoice was received, or
 * the one after it (Federal Decree-Law 8 of 2017, article 55, as amended to
 * 3 December 2025; FTA clarification VATP017). When that is longer ago, or the
 * business owes the VAT itself (a supplier abroad), a voluntary disclosure may
 * be due, which the window says.
 */
type Sqlite = Database.Database;

/** The day on the paper, in SQL. */
export const supplierDateSql = (alias: string) => `COALESCE(${alias}.supplier_invoice_date, ${alias}.invoice_date)`;

export type LateBill = { day: string; why: string; advice?: string };

/** When the books can't take a purchase invoice of this date: the day they do, and why. */
export function lateBill(sqlite: Sqlite, date: string, taxCodeIds: readonly string[]): LateBill | null {
  const vat = codesReachVat(sqlite, taxCodeIds);
  const day = firstOpenDay(sqlite, date, vat);
  if (day === date) return null;
  const vatDone = vat && isVatDateLocked(sqlite, date);
  const why = [closedPeriodText(sqlite, date), vatDone ? `The VAT return for ${formatDate(date)} is finalized.` : null].filter(Boolean).join(" ");
  const advice = vatDone && (owedByBuyer(sqlite, taxCodeIds) || beforePreviousReturn(sqlite, date, day)) ? "Ask your tax adviser about its VAT: the finished return may need a correction." : undefined;
  return { day, why, ...(advice ? { advice } : {}) };
}

/** VAT the business declares itself belongs to the date of the supply, not to the day the paper arrives. */
const owedByBuyer = (sqlite: Sqlite, taxCodeIds: readonly string[]) =>
  Boolean(sqlite.prepare("SELECT 1 FROM tax_codes WHERE id IN (SELECT value FROM json_each(?)) AND vat_category IN ('reverse_charge', 'import') LIMIT 1").get(JSON.stringify(taxCodeIds)));

/** Older than the return before the one it is booked in: whoever had the paper that long can't claim it now. */
function beforePreviousReturn(sqlite: Sqlite, date: string, day: string): boolean {
  const current = sqlite.prepare("SELECT start_date FROM vat_periods WHERE start_date <= ? AND end_date >= ? LIMIT 1").pluck().get(day, day) as string | undefined;
  const previous = sqlite.prepare("SELECT start_date FROM vat_periods WHERE end_date < ? ORDER BY end_date DESC LIMIT 1").pluck().get(current ?? day) as string | undefined;
  return Boolean(previous && date < previous);
}
