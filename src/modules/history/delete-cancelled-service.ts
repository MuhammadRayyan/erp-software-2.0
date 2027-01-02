import "server-only";

import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import type { PermissionScope } from "@/core/permissions/module-access";
import { shortList } from "@/lib/and-list";
import { shownNumber } from "@/lib/document-name";
import { LinkedError, type DocumentLink } from "@/lib/document-links";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { returnChequesOfCopy } from "@/modules/banking/invoice-cheques";
import { logDeliveries, releaseDeliveries, type Delivery } from "@/modules/documents/engine/invoice-deliveries";
import { PURCHASE_FULFILMENT, SALES_FULFILMENT } from "@/modules/documents/engine/order-fulfilment";
import { PURCHASE_PROFORMA_SIDE, SALES_PROFORMA_SIDE, unlinkProformasOfInvoice } from "@/modules/proformas/proforma-engine";
import type { CancelledType } from "./deletable";
import { HISTORY_DOCUMENTS, keepVersion } from "./history-service";

/**
 * Cancelled invoices, notes, delivery notes, goods receipts and stock
 * adjustments can go for good: they count nowhere any more. The history keeps
 * the whole document (Settings → Activity log → Deleted documents) and its
 * number is not given out again, so a gap in the numbers can be explained.
 *
 * It stays when the other side has it (emailed, sent as an e-invoice), when
 * another document is made for it, or when it left the books or the stock on
 * a later day than its own: its two entries carry the days in between.
 */

type Sqlite = Database.Database;
type Lock = { text: string; links?: DocumentLink[] };

const SCOPES: Record<CancelledType, PermissionScope> = {
  sales_invoice: "sales", sales_credit_note: "sales", delivery_note: "delivery-notes",
  purchase_invoice: "purchases", debit_note: "purchases", goods_receipt: "goods-receipts",
  stock_adjustment: "inventory",
};

/** Made for it, and naming it: table, its column, number column, page, and whether its status says it is gone too. */
const MADE_FOR: Partial<Record<CancelledType, readonly (readonly [table: string, column: string, number: string, path: string])[]>> = {
  sales_invoice: [["sales_credit_notes", "source_invoice_id", "credit_note_number", "sales/credit-notes"]],
  purchase_invoice: [["debit_notes", "purchase_invoice_id", "debit_note_number", "purchases/debit-notes"]],
  sales_credit_note: [["(SELECT r.id, r.refund_number, l.credit_note_id FROM customer_refund_lines l INNER JOIN customer_refunds r ON r.id = l.refund_id)", "credit_note_id", "refund_number", "sales/refunds"]],
  debit_note: [["(SELECT r.id, r.refund_number, l.debit_note_id FROM supplier_refund_lines l INNER JOIN supplier_refunds r ON r.id = l.refund_id)", "debit_note_id", "refund_number", "purchases/refunds"]],
};

/** Why a cancelled document has to stay; null when it can go. */
export function cancelledDeleteLock(sqlite: Sqlite, type: CancelledType, id: string, number: string): Lock | null {
  const has = (sql: string) => Boolean(sqlite.prepare(`SELECT 1 FROM ${sql} LIMIT 1`).get(id));
  // A delivery note is proof of delivery, not a tax document: having emailed it holds nothing.
  if (["sales_invoice", "sales_credit_note", "debit_note"].includes(type)
    && sqlite.prepare("SELECT 1 FROM sent_emails WHERE related_entity_id = ? AND replace(related_entity_type, '-', '_') = ? AND status IN ('sent', 'delivered') LIMIT 1").get(id, type)) {
    return { text: `${number} was emailed, so the other side may have it. It stays as cancelled.` };
  }
  if (has("einvoice_submissions s INNER JOIN einvoice_documents d ON d.id = s.document_id WHERE d.source_id = ?")) return { text: `${number} was sent as an e-invoice. It stays as cancelled.` };
  const made = (MADE_FOR[type] ?? []).flatMap(([table, column, numberColumn, path]) =>
    (sqlite.prepare(`SELECT DISTINCT id, ${numberColumn} AS number FROM ${table} WHERE ${column} = ?`).all(id) as { id: string; number: string }[]).map((row) => ({ number: shownNumber(row.number), path: `${path}/${row.id}` })));
  if (made.length) return { text: `${shortList(made.map((link) => link.number))} ${made.length === 1 ? "is" : "are"} made for ${number}. Delete ${made.length === 1 ? "it" : "them"} first.`, links: made };
  if (has("journal_entries WHERE source_id = ?") || has("tax_entries WHERE source_id = ?")) return { text: `${number} was taken out of the books on a later day than its own. It stays, so that the days in between keep their figures.` };
  // Out and back on one day, for the same value, leave no trace in any figure: those go with it (`deleteCancelledDocument`).
  if (has(`(SELECT 1 FROM inventory_movements WHERE source_id = ? GROUP BY item_id, location_id, COALESCE(project_id, '')
      HAVING SUM(quantity_delta_micros) <> 0 OR SUM(value_delta_minor) <> 0 OR MIN(date) <> MAX(date))`)) {
    return { text: `${number} moved stock that came back on another day or at another value. It stays, so that the days in between keep their figures.` };
  }
  return null;
}

/** Takes it off everything that names it; what was delivered stays delivered. */
function releaseLinks(sqlite: Sqlite, actor: { businessId: string; userId: string }, type: CancelledType, id: string, number: string): (() => void)[] {
  if (type !== "sales_invoice" && type !== "purchase_invoice") return [];
  const sales = type === "sales_invoice";
  const side = sales ? SALES_FULFILMENT : PURCHASE_FULFILMENT;
  const table = sales ? "sales_invoices" : "purchase_invoices";
  unlinkProformasOfInvoice(sqlite, sales ? SALES_PROFORMA_SIDE : PURCHASE_PROFORMA_SIDE, id);
  const released: Delivery[] = releaseDeliveries(sqlite, side, id, "deleted");
  const replacesId = sqlite.prepare(`SELECT replaces_invoice_id FROM ${table} WHERE id = ?`).pluck().get(id) as string | null;
  returnChequesOfCopy(actor.businessId, actor.userId, sqlite, sales ? "sales_invoice_id" : "purchase_invoice_id", { id, number, replacesId });
  // Its corrected copy stands on its own from now on.
  sqlite.prepare(`UPDATE ${table} SET replaces_invoice_id = NULL WHERE replaces_invoice_id = ?`).run(id);
  return [() => logDeliveries(actor.businessId, actor.userId, side, released, (note) => `Took ${note} off deleted ${HISTORY_DOCUMENTS[type].label.toLowerCase()} ${number}`)];
}

export function deleteCancelledDocument(businessId: string, userId: string, type: CancelledType, id: string) {
  assertMutationPermission(businessId, userId, SCOPES[type], "delete");
  const spec: { label: string; table: string; number: string; children?: readonly (readonly [string, string])[] } = HISTORY_DOCUMENTS[type];
  const { label, table, number: numberColumn } = spec;
  const lines = spec.children?.find(([name]) => name.endsWith("_lines"));
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  const after = sqlite.transaction(() => {
    const document = sqlite.prepare(`SELECT ${numberColumn} AS number, document_status AS status FROM ${table} WHERE id = ?`).get(id) as { number: string; status: string } | undefined;
    if (!document) throw new Error(`${label} not found.`);
    if (document.status !== "void") throw new Error(`Only a cancelled ${label.toLowerCase()} can be deleted. Cancel ${document.number} first.`);
    const lock = cancelledDeleteLock(sqlite, type, id, document.number);
    if (lock) throw new LinkedError(lock.text, lock.links ?? []);
    keepVersion(sqlite, { type, id, action: "deleted", userId });
    const then = releaseLinks(sqlite, { businessId, userId }, type, id, document.number);
    sqlite.prepare("DELETE FROM einvoice_documents WHERE source_type = ? AND source_id = ?").run(type, id);
    sqlite.prepare(`DELETE FROM custom_field_values WHERE entity_id = @id${lines ? ` OR entity_id IN (SELECT id FROM ${lines[0]} WHERE ${lines[1]} = @id)` : ""}`).run({ id });
    sqlite.prepare("DELETE FROM document_template_choices WHERE document_type = ? AND document_id = ?").run(type.replaceAll("_", "-"), id);
    // A stock adjustment takes no files.
    if (type !== "stock_adjustment") files = detachDocumentAttachmentsInTransaction(sqlite, type, id);
    sqlite.prepare("DELETE FROM inventory_movements WHERE source_id = ?").run(id);
    sqlite.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    recordActivity(businessId, { userId, action: "deleted", entityType: type, entityId: id, entityNumber: document.number, summary: `Deleted cancelled ${label.toLowerCase()} ${document.number}`, sqlite });
    return then;
  }).immediate();
  for (const step of after) step();
  removeStoredFiles(paths.attachments, files);
}

export type DeletedDocument = { type: string; id: string; number: string; label: string; party: string; totalMinor: number | null; currencyCode: string | null; date: string | null; deletedAt: string; userName: string };

/** The documents deleted after they were posted, newest first, of the modules this person may see. Each opens its history, which nobody can shorten. */
export function listDeletedDocuments(businessId: string, userId: string, modules: ReadonlySet<string>, { search = "", limit = 200 }: { search?: string; limit?: number } = {}): { rows: DeletedDocument[]; more: boolean } {
  const { sqlite } = getBusinessDb(businessId, userId);
  const types = Object.entries(HISTORY_DOCUMENTS).filter(([, spec]) => modules.has(spec.module)).map(([type]) => type);
  const money = "COALESCE(json_extract(h.snapshot_json, '$.header.total_minor'), json_extract(h.snapshot_json, '$.header.amount_minor'))";
  const rows = sqlite.prepare(`
    SELECT h.document_type AS type, h.document_id AS id, h.document_number AS number, h.created_at AS deletedAt, h.user_name AS userName,
      ${money} AS totalMinor, json_extract(h.snapshot_json, '$.header.currency_code') AS currencyCode,
      COALESCE(json_extract(h.snapshot_json, '$.header.invoice_date'), json_extract(h.snapshot_json, '$.header.debit_note_date'), json_extract(h.snapshot_json, '$.header.date')) AS date,
      COALESCE(json_extract(h.snapshot_json, '$.header.customer_id'), json_extract(h.snapshot_json, '$.header.supplier_id')) AS partyId,
      json_extract(h.snapshot_json, '$.names') AS names
    FROM document_history h
    WHERE h.action = 'deleted' AND h.document_type IN (SELECT value FROM json_each(@types))
      AND (@search = '' OR lower(h.document_number || ' ' || COALESCE(json_extract(h.snapshot_json, '$.names'), '')) LIKE @pattern ESCAPE '\\')
    ORDER BY h.created_at DESC, h.rowid DESC LIMIT @limit
  `).all({ types: JSON.stringify(types), search, pattern: `%${search.toLowerCase().replace(/[\\%_]/g, "\\$&")}%`, limit: limit + 1 }) as (Omit<DeletedDocument, "label" | "party"> & { partyId: string | null; names: string | null })[];
  return {
    rows: rows.slice(0, limit).map(({ partyId, names, ...row }) => ({
      ...row, label: HISTORY_DOCUMENTS[row.type as keyof typeof HISTORY_DOCUMENTS].label,
      party: partyId ? ((JSON.parse(names ?? "{}") as Record<string, string>)[partyId] ?? "") : "",
    })),
    more: rows.length > limit,
  };
}
