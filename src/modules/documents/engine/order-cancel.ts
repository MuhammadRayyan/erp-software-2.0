import "server-only";

import type Database from "better-sqlite3";
import { andList, shortList } from "@/lib/and-list";
import type { DocumentLink } from "@/lib/document-links";
import { quantityMicrosToInput } from "@/modules/accounting/calculations/money";
import { getOrderFulfilment, SALES_FULFILMENT, type FulfilmentSide } from "@/modules/documents/engine/order-fulfilment";
import { takenFromQuote } from "@/modules/documents/engine/order-takes-quote";
import { notFullyCredited } from "@/modules/documents/engine/order-invoicing";

/** Why an order isn't cancelled. `completes`: it is marked as completed instead, which leaves what was made from it as it is. */
export type CancelBlock = { text: string; links: DocumentLink[]; completes: boolean };

type Made = { id: string; number: string; status: string; path: string };

/**
 * An order of which goods came or were invoiced did happen, so it is completed
 * and not cancelled. A draft made from it only has to go first.
 */
export function orderCancelBlock(sqlite: Database.Database, side: FulfilmentSide, orderId: string): CancelBlock | null {
  const { order } = side;
  const sales = side === SALES_FULFILMENT;
  const base = sales ? "sales" : "purchases";
  // An invoice credited in full no longer counts (the order is open again), so it doesn't hold the order either.
  const invoices = (sqlite.prepare(`SELECT si.id, si.${order.invoiceNumber} AS number, si.document_status AS status FROM ${order.invoices} si
    WHERE si.${order.invoiceOrder} = ? AND si.document_status <> 'void' AND ${notFullyCredited(order)} ORDER BY si.created_at, si.rowid`).all(orderId) as Omit<Made, "path">[])
    .map((row) => ({ ...row, path: `${base}/invoices/${row.id}` }));
  const goods = (sqlite.prepare(`SELECT id, ${side.documentNumber} AS number, document_status AS status FROM ${side.documents}
    WHERE ${side.documentOrder} = ? AND document_status <> 'void' ORDER BY date, created_at, rowid`).all(orderId) as Omit<Made, "path">[])
    .map((row) => ({ ...row, path: `${base}/${sales ? "delivery-notes" : "goods-receipts"}/${row.id}` }));
  // What the order took over from its quote goes back there.
  const returns = new Set(takenFromQuote(sqlite, sales ? "sales" : "purchases", orderId).map((document) => document.id));
  const made: Made[] = [...invoices, ...goods].filter((document) => !returns.has(document.id));
  if (!made.length) return null;
  const linksOf = (documents: readonly Made[]): DocumentLink[] => documents.map(({ number, path }) => ({ number, path }));
  const names = (documents: readonly Made[]) => shortList(documents.map((document) => document.number));

  const posted = made.filter((document) => document.status === "posted");
  if (!posted.length) {
    const several = made.length > 1;
    return { text: `${names(made)} ${several ? "are drafts" : made[0].status === "draft" ? "is a draft" : "is waiting for approval and was"} made from this order. ${made.some((document) => document.status !== "draft") ? "Take it back and delete" : "Delete"} ${several ? "them" : "it"} first.`, links: linksOf(made), completes: false };
  }

  const cameIn = goods.filter((document) => posted.includes(document));
  const billed = invoices.filter((document) => posted.includes(document));
  const { doneByLine, surplusMicros } = getOrderFulfilment(sqlite, side, orderId);
  const lines = sqlite.prepare(`SELECT quantity_micros FROM ${order.orderLines} WHERE ${order.orderLineOrder} = ?`).pluck().all(orderId) as number[];
  const doneMicros = [...doneByLine.values()].reduce((sum, micros) => sum + micros, surplusMicros);
  const verb = sales ? "delivered" : "received";
  // Pieces of one line can be counted together; those of several lines may be metres and hours.
  const quantity = doneMicros > 0 && lines.length === 1 ? `${quantityMicrosToInput(doneMicros)} of ${quantityMicrosToInput(lines[0])} were ${verb}${cameIn.length ? ` (${names(cameIn)})` : ""}` : cameIn.length ? `${names(cameIn)} ${cameIn.length > 1 ? "were" : "was"} ${verb}` : "";
  const parts = [quantity, billed.length ? `${names(billed)} ${billed.length > 1 ? "were" : "was"} ${sales ? "invoiced" : "billed"}` : ""].filter(Boolean);
  const status = sqlite.prepare(`SELECT ${order.orderStatus} FROM ${order.orders} WHERE id = ?`).pluck().get(orderId) as string;
  const completes = status === order.open;
  return {
    text: `${andList(parts)} on this order, so it isn't cancelled. ${completes ? `If nothing more is expected, mark it as completed; ${posted.length > 1 ? "they stay" : `${posted[0].number} stays`}.` : "It is completed already."}`,
    links: linksOf(posted), completes,
  };
}
