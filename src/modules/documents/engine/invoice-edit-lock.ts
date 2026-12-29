import "server-only";

import type Database from "better-sqlite3";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { deliveryEditLock, deliveryWords } from "@/modules/documents/engine/invoice-deliveries";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { isVatSourceLocked } from "@/modules/tax/tax-lock-service";

/**
 * What a posted sales or purchase invoice can't change any more. A closed
 * period, a finalized VAT return and stock its deliveries moved hold what is in
 * the ledger, the return and the stock; the due date, reference, wording and
 * files are in none of them, so those can always change. A delivery note takes
 * its cost from the stock, not from the sales invoice, so there it holds only
 * the items, their quantities and the order. (An e-invoice that was sent locks
 * everything: source-mutability.ts.)
 */

type Sqlite = Database.Database;
type EditedInvoice = { id: string; documentStatus: string; invoiceDate: string; taxDate: string };

const OPEN_FIELDS = "Only the due date, reference and wording can be changed.";

function periodEditLock(sqlite: Sqlite, side: FulfilmentSide, invoice: EditedInvoice): string | null {
  if (invoice.documentStatus !== "posted") return null;
  const closed = closedPeriodText(sqlite, invoice.invoiceDate);
  if (closed) return `${closed} ${OPEN_FIELDS} For the rest, use Cancel or correct.`;
  if (!isVatSourceLocked(sqlite, deliveryWords(side).invoiceSource, invoice.id, invoice.taxDate)) return null;
  return `This VAT period is finalized. ${OPEN_FIELDS} For the rest, reopen the VAT period or use Cancel or correct.`;
}

/** What can't be changed any more and what to do about it, or null. For the form. */
export const invoiceEditLock = (sqlite: Sqlite, side: FulfilmentSide, invoice: EditedInvoice) =>
  side === SALES_FULFILMENT
    ? periodEditLock(sqlite, side, invoice) ?? deliveryEditLock(sqlite, side, invoice.id)
    : deliveryEditLock(sqlite, side, invoice.id) ?? periodEditLock(sqlite, side, invoice);

type GoodsLine = { itemId?: string | null; quantityMicros: number; netAmountMinor: number };
/** A bill's price is what its goods cost in stock, so there the amounts count too. */
const goodsOf = (side: FulfilmentSide, lines: readonly GoodsLine[]) =>
  JSON.stringify(side === SALES_FULFILMENT
    ? lines.filter((line) => line.itemId).map((line) => `${line.itemId} ${line.quantityMicros}`).sort()
    : lines.map((line) => [line.itemId || null, line.quantityMicros, line.netAmountMinor]));

/**
 * Refuses an edit of a posted invoice that changes what is held.
 * `postingChanged`: the ledger or VAT would (`postingFingerprint`). Stock holds
 * the goods and the order, which its deliveries count on, and for a bill also
 * what it posted. Returns
 * whether the period is closed: its VAT rows and settlement then stay untouched.
 */
export function assertInvoiceEditable(
  sqlite: Sqlite,
  side: FulfilmentSide,
  invoice: EditedInvoice,
  change: { postingChanged: boolean; before: readonly GoodsLine[]; after: readonly GoodsLine[]; orderChanged: boolean },
): boolean {
  const stock = deliveryEditLock(sqlite, side, invoice.id);
  if (stock && ((side === PURCHASE_FULFILMENT && change.postingChanged) || change.orderChanged || goodsOf(side, change.before) !== goodsOf(side, change.after))) throw new Error(stock);
  const period = periodEditLock(sqlite, side, invoice);
  if (period && change.postingChanged) throw new Error(period);
  return period !== null;
}
