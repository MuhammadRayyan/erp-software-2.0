import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission, assertSavePermission } from "@/core/permissions/mutation-permissions";
import { hasActionPermission } from "@/core/permissions/permissions";
import { deliveryWords, canBeInvoiced, logDeliveries, logOnInvoice, putOnInvoice, takeOffInvoice, type Delivery } from "@/modules/documents/engine/invoice-deliveries";
import { listInvoiceNotes, notesCancelling, PURCHASE_NOTES, SALES_NOTES } from "@/modules/documents/engine/invoice-notes";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { revalueReceiptsFromBill } from "@/modules/inventory/goods-receipt-service";
import { buildLikePattern } from "@/modules/shared/list-query-helpers";

/**
 * Adding delivery notes to a sales invoice that is there already (goods
 * receipts to a bill), and taking them off again. Only the link changes: the
 * invoice's lines, amounts, VAT and journal stay, so it also works on one that
 * was paid or sent as an e-invoice. The exception is stock received before a
 * posted bill: it takes the bill's cost, as when the bill is posted, or the
 * receipt is refused.
 */

type Sqlite = Database.Database;

const KINDS = {
  "delivery-note": { side: SALES_FULFILMENT, module: "sales", scope: "delivery-notes", notes: SALES_NOTES },
  "goods-receipt": { side: PURCHASE_FULFILMENT, module: "purchases", scope: "goods-receipts", notes: PURCHASE_NOTES },
} as const;
export type DeliveryLinkKind = keyof typeof KINDS;

/** The most a search shows; older ones are found by searching. */
const SHOWN = 50;

export type LinkableDelivery = { id: string; number: string; date: string; orderNumber: string | null; /** Its subject, else its first line. */ about: string; projectName: string | null };

type LinkInvoice = { id: string; number: string; partyId: string; orderId: string | null; orderNumber: string | null; status: string };

/** The invoice, when its deliveries can be changed (`adding`: not on one that is cancelled). */
function loadInvoice(sqlite: Sqlite, kind: DeliveryLinkKind, invoiceId: string, adding: boolean): LinkInvoice {
  const { side, notes } = KINDS[kind];
  const words = deliveryWords(side);
  const o = side.order;
  const invoice = sqlite.prepare(`SELECT si.id, si.${o.invoiceNumber} AS number, si.${words.partyColumn} AS partyId, si.${o.invoiceOrder} AS orderId, o.order_number AS orderNumber,
      si.document_status AS status, si.total_minor AS totalMinor
    FROM ${o.invoices} si LEFT JOIN ${o.orders} o ON o.id = si.${o.invoiceOrder} WHERE si.id = ?`).get(invoiceId) as (LinkInvoice & { totalMinor: number }) | undefined;
  if (!invoice) throw new Error(`This ${words.invoice} was not found.`);
  if (invoice.status === "void") throw new Error(`This ${words.invoice} is void.`);
  if (invoice.status === "pending_approval") throw new Error(`This ${words.invoice} is waiting for approval. Change its ${words.label}s once it is approved.`);
  if (adding && invoice.status === "posted") {
    const [cancelledBy] = notesCancelling(listInvoiceNotes(sqlite, notes, invoiceId), invoice.totalMinor);
    if (cancelledBy) throw new Error(`This ${words.invoice} is cancelled by ${notes.label.toLowerCase()} ${cancelledBy.number}.`);
  }
  return invoice;
}

/** What the invoice's page offers this person: the services below check the same again. */
export function deliveryLinkRights(businessId: string, userId: string, kind: DeliveryLinkKind, invoice: { documentStatus: string; cancelled: boolean }): { add: boolean; remove: boolean } {
  const { module, scope } = KINDS[kind];
  const posted = invoice.documentStatus === "posted";
  const change = (posted || invoice.documentStatus === "draft")
    && hasActionPermission(businessId, userId, module, "edit")
    && (!posted || hasActionPermission(businessId, userId, module, "post"))
    && hasActionPermission(businessId, userId, scope, "view");
  return { add: change && !invoice.cancelled, remove: change };
}

/** Posted deliveries of the invoice's party that are on no invoice (or only on a void one) and not of another order, newest first. */
export function listLinkableDeliveries(businessId: string, userId: string, kind: DeliveryLinkKind, invoiceId: string, search = ""): { rows: LinkableDelivery[]; more: boolean } {
  const { side, module, scope } = KINDS[kind];
  assertMutationPermission(businessId, userId, module, "view");
  assertMutationPermission(businessId, userId, scope, "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  const invoice = loadInvoice(sqlite, kind, invoiceId, true);
  const lines = (column: string) => `(SELECT ${column} FROM ${side.documentLines} l WHERE l.${side.documentLineParent} = d.id ORDER BY l.position LIMIT 1)`;
  const pattern = buildLikePattern(search);
  const rows = sqlite.prepare(`SELECT d.id, d.${side.documentNumber} AS number, d.date, o.order_number AS orderNumber, COALESCE(NULLIF(d.subject, ''), ${lines("l.description")}, '') AS about, p.name AS projectName
    FROM ${side.documents} d
    LEFT JOIN ${side.order.orders} o ON o.id = d.${side.documentOrder}
    LEFT JOIN projects p ON p.id = COALESCE(d.project_id, ${lines("l.project_id")})
    WHERE d.${deliveryWords(side).partyColumn} = @party AND ${canBeInvoiced(side, "d")}
      AND (@order IS NULL OR d.${side.documentOrder} IS NULL OR d.${side.documentOrder} = @order)
      ${pattern ? `AND (lower(CONCAT_WS(' ', d.${side.documentNumber}, d.reference, d.subject, o.order_number, p.name)) LIKE @pattern ESCAPE '\\'
        OR EXISTS (SELECT 1 FROM ${side.documentLines} l WHERE l.${side.documentLineParent} = d.id AND lower(l.description) LIKE @pattern ESCAPE '\\'))` : ""}
    ORDER BY d.date DESC, d.created_at DESC, d.rowid DESC LIMIT ${SHOWN + 1}`)
    .all({ party: invoice.partyId, order: invoice.orderId, ...(pattern ? { pattern } : {}) }) as LinkableDelivery[];
  return { rows: rows.slice(0, SHOWN).map((row) => ({ ...row, about: row.about.split("\n")[0] })), more: rows.length > SHOWN };
}

/** Puts posted deliveries on the invoice, all of them or none. Asks the rights editing the invoice asks (a posted one: "post" too), and to see the deliveries. */
export function addDeliveriesToInvoice(businessId: string, userId: string, kind: DeliveryLinkKind, invoiceId: string, deliveryIds: readonly string[]) {
  const { side, module, scope } = KINDS[kind];
  assertSavePermission(businessId, userId, module, invoiceId);
  assertMutationPermission(businessId, userId, scope, "view");
  const words = deliveryWords(side);
  const ids = [...new Set(deliveryIds)];
  if (!ids.length) throw new Error(`Tick a ${words.label} first.`);
  const { sqlite } = getBusinessDb(businessId, userId);
  let invoice!: LinkInvoice;
  let added: Delivery[] = [];
  let revaluations: ReturnType<typeof revalueReceiptsFromBill> = [];
  sqlite.transaction(() => {
    invoice = loadInvoice(sqlite, kind, invoiceId, true);
    if (invoice.status === "posted") assertMutationPermission(businessId, userId, module, "post");
    const orderOf = sqlite.prepare(`SELECT d.${side.documentNumber} AS number, o.id, o.order_number AS orderNumber FROM ${side.documents} d INNER JOIN ${side.order.orders} o ON o.id = d.${side.documentOrder} WHERE d.id = ?`);
    added = ids.map((id) => {
      const order = orderOf.get(id) as { number: string; id: string; orderNumber: string } | undefined;
      if (order && invoice.orderId && order.id !== invoice.orderId) {
        throw new Error(`${words.title} ${order.number} belongs to order ${order.orderNumber}, and this ${words.invoice} to order ${invoice.orderNumber}.`);
      }
      return putOnInvoice(sqlite, side, id, { id: invoiceId, partyId: invoice.partyId }, true);
    });
    if (kind === "goods-receipt" && invoice.status === "posted") {
      revaluations = revalueReceiptsFromBill(sqlite, invoiceId, ids);
      const kept = revaluations.find((entry) => entry.kept);
      if (kept) throw new Error(`${words.title} ${kept.number} can't be added: its stock can't take the cost on this ${words.invoice}, because ${kept.kept}.`);
    }
  }).immediate();

  logOnInvoice(businessId, userId, side, invoiceId, "added", added.map((delivery) => delivery.number), revaluations.length ? { stockValue: revaluations } : undefined);
  logDeliveries(businessId, userId, side, added, (delivery) => `Added ${delivery} to ${words.invoice} ${invoice.number}`, { invoiceId });
  return added;
}

/** Takes one delivery off the invoice; one whose stock follows the invoice is refused. Same rights as adding. */
export function removeDeliveryFromInvoice(businessId: string, userId: string, kind: DeliveryLinkKind, invoiceId: string, deliveryId: string) {
  const { side, module, scope } = KINDS[kind];
  assertSavePermission(businessId, userId, module, invoiceId);
  assertMutationPermission(businessId, userId, scope, "view");
  const { sqlite } = getBusinessDb(businessId, userId);
  let invoice!: LinkInvoice;
  let removed!: Delivery;
  sqlite.transaction(() => {
    invoice = loadInvoice(sqlite, kind, invoiceId, false);
    if (invoice.status === "posted") assertMutationPermission(businessId, userId, module, "post");
    removed = takeOffInvoice(sqlite, side, deliveryId, invoiceId);
  }).immediate();

  logOnInvoice(businessId, userId, side, invoiceId, "removed", [removed.number]);
  logDeliveries(businessId, userId, side, [removed], (delivery) => `Took ${delivery} off ${deliveryWords(side).invoice} ${invoice.number}`, { invoiceId });
  return removed;
}
