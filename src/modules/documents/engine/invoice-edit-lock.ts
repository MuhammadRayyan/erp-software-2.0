import { CANCEL_OR_CORRECT } from "@/lib/undo-words";
import "server-only";

import type Database from "better-sqlite3";
import type { DocumentLink } from "@/lib/document-links";
import { closedPeriodText } from "@/modules/accounting/services/financial-lock-service";
import type { PostingChange } from "@/modules/accounting/services/posting-amendment-service";
import { deliveryEditLock, deliveryWords } from "@/modules/documents/engine/invoice-deliveries";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { isVatSourceLocked } from "@/modules/tax/tax-lock-service";

/**
 * What a posted sales or purchase invoice can't change any more. The form greys
 * those fields and says why; the save asks the same function.
 *
 * A closed period holds everything in the ledger. A finalized VAT return holds
 * what is in the return: the party, dates, amounts and VAT; accounts and
 * projects are not in it. The due date, reference, wording and files are in
 * neither, so those can always change. Stock its deliveries moved holds the
 * goods and the order: a delivery note takes its cost from the stock, not from
 * the sales invoice, so there it holds only the items and their quantities.
 * (An e-invoice that was sent locks everything: source-mutability.ts.)
 */

type Sqlite = Database.Database;
type EditedInvoice = { id: string; documentStatus: string; invoiceDate: string; taxDate: string };

/** Groups of fields. `lines`: quantities, prices, discounts, VAT and which lines there are. `goods`: the items and their quantities. */
export type HeldField = "party" | "invoice" | "dates" | "lines" | "goods" | "accounts" | "projects" | "order";
export type EditLock = { /** Why, and what to do. */ text: string; links?: readonly DocumentLink[]; held: readonly HeldField[] };

const LEDGER_FIELDS = ["party", "dates", "lines", "goods", "accounts", "projects"] as const satisfies readonly HeldField[];
/** What a VAT return is made from. */
export const VAT_FIELDS = ["party", "dates", "lines", "goods"] as const satisfies readonly HeldField[];

/** The period a posted document is in holds it: closed, or in a finalized VAT return. */
export function periodLock(
  sqlite: Sqlite,
  document: { id: string; source: string; date: string; taxDate: string },
  words: { free: string; party: string; closed: string; vat: string },
): EditLock | null {
  const closed = closedPeriodText(sqlite, document.date);
  if (closed) return { text: `${closed} Only the ${words.free} can be changed.${words.closed}`, held: LEDGER_FIELDS };
  if (!isVatSourceLocked(sqlite, document.source, document.id, document.taxDate)) return null;
  return { text: `Its VAT return is finalized, so the ${words.party}, dates, amounts and VAT stay. To change those, ${words.vat}.`, held: VAT_FIELDS };
}

const invoicePeriodLock = (sqlite: Sqlite, side: FulfilmentSide, invoice: EditedInvoice) =>
  invoice.documentStatus !== "posted" ? null : periodLock(sqlite, { id: invoice.id, source: deliveryWords(side).invoiceSource, date: invoice.invoiceDate, taxDate: invoice.taxDate }, {
    free: "due date, reference and wording",
    party: side === SALES_FULFILMENT ? "customer" : "supplier",
    closed: ` For the rest, use ${CANCEL_OR_CORRECT}.`,
    vat: `reopen the VAT period or use ${CANCEL_OR_CORRECT}`,
  });

/** Stock holds the goods and the order, which its deliveries count on, and for a bill also what it posted: its price is what they cost. */
function stockLock(sqlite: Sqlite, side: FulfilmentSide, invoiceId: string): EditLock | null {
  const text = deliveryEditLock(sqlite, side, invoiceId);
  return text ? { text, held: side === SALES_FULFILMENT ? ["goods", "order"] : [...LEDGER_FIELDS, "order"] } : null;
}

/** What can't be changed any more and what to do about it, or null. For the form. */
export function invoiceEditLock(sqlite: Sqlite, side: FulfilmentSide, invoice: EditedInvoice): EditLock | null {
  const period = invoicePeriodLock(sqlite, side, invoice);
  const stock = stockLock(sqlite, side, invoice.id);
  if (!period || !stock) return period ?? stock;
  const [first, second] = side === SALES_FULFILMENT ? [period, stock] : [stock, period];
  // A finalized return leaves accounts and projects open, which is no news where the goods are held as well.
  const both = side === SALES_FULFILMENT && !period.held.includes("accounts") ? `${first.text} ${second.text}` : first.text;
  return { text: both, held: [...new Set([...first.held, ...second.held])] };
}

type GoodsLine = { itemId?: string | null; quantityMicros: number; netAmountMinor: number };
/** A bill's price is what its goods cost in stock, so there the amounts count too. */
const goodsOf = (side: FulfilmentSide, lines: readonly GoodsLine[]) =>
  JSON.stringify(side === SALES_FULFILMENT
    ? lines.filter((line) => line.itemId).map((line) => `${line.itemId} ${line.quantityMicros}`).sort()
    : lines.map((line) => [line.itemId || null, line.quantityMicros, line.netAmountMinor]));

/** Refuses a change in the books that the period holds. */
export function assertPeriodAllows(lock: EditLock | null, change: PostingChange) {
  if (lock && change !== "none" && (change === "figures" || lock.held.includes("accounts"))) throw new Error(lock.text);
}

/** Refuses an edit of a posted invoice that changes what is held. Returns whether its period holds anything. */
export function assertInvoiceEditable(
  sqlite: Sqlite,
  side: FulfilmentSide,
  invoice: EditedInvoice,
  change: { posting: PostingChange; before: readonly GoodsLine[]; after: readonly GoodsLine[]; orderChanged: boolean },
): boolean {
  const stock = deliveryEditLock(sqlite, side, invoice.id);
  if (stock && ((side === PURCHASE_FULFILMENT && change.posting !== "none") || change.orderChanged || goodsOf(side, change.before) !== goodsOf(side, change.after))) throw new Error(stock);
  const period = invoicePeriodLock(sqlite, side, invoice);
  assertPeriodAllows(period, change.posting);
  return period !== null;
}
