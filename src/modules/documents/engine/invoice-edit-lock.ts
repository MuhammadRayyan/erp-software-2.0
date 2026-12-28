import "server-only";

import type Database from "better-sqlite3";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import { deliveryEditLock, deliveryWords } from "@/modules/documents/engine/invoice-deliveries";
import type { FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { isVatSourceLocked } from "@/modules/tax/tax-lock-service";

/**
 * What a posted sales or purchase invoice can't change any more. A closed
 * period, a finalized VAT return and stock its deliveries moved hold what is in
 * the ledger, the return and the stock; the due date, reference, wording and
 * files are in none of them, so those can always change. (An e-invoice that was
 * sent locks everything: source-mutability.ts.)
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

/** Why only the due date, reference and wording can be changed and what to do for the rest, or null. For the form. */
export const invoiceEditLock = (sqlite: Sqlite, side: FulfilmentSide, invoice: EditedInvoice) =>
  deliveryEditLock(sqlite, side, invoice.id) ?? periodEditLock(sqlite, side, invoice);

type GoodsLine = { itemId?: string | null; quantityMicros: number; netAmountMinor: number };
const goodsOf = (lines: readonly GoodsLine[]) => JSON.stringify(lines.map((line) => [line.itemId || null, line.quantityMicros, line.netAmountMinor]));

/**
 * Refuses an edit of a posted invoice that changes what is held.
 * `postingChanged`: the ledger or VAT would (`postingFingerprint`). Stock also
 * holds the quantities and the order, which its deliveries count on. Returns
 * whether the period is closed: its VAT rows and settlement then stay untouched.
 */
export function assertInvoiceEditable(
  sqlite: Sqlite,
  side: FulfilmentSide,
  invoice: EditedInvoice,
  change: { postingChanged: boolean; before: readonly GoodsLine[]; after: readonly GoodsLine[]; orderChanged: boolean },
): boolean {
  const stock = deliveryEditLock(sqlite, side, invoice.id);
  if (stock && (change.postingChanged || change.orderChanged || goodsOf(change.before) !== goodsOf(change.after))) throw new Error(stock);
  const period = periodEditLock(sqlite, side, invoice);
  if (period && change.postingChanged) throw new Error(period);
  return period !== null;
}
