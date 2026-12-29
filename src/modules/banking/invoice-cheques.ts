import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { hasActionPermission } from "@/core/permissions/permissions";
import { recordActivity } from "@/modules/activity-log/activity-log-service";

/**
 * The cheques registered for an invoice or bill: shown on its page and where it
 * is paid, and moved when a corrected copy takes its place. A cheque that is
 * still held or deposited settles its invoice when it clears, so it goes to the
 * copy; until the copy is posted, clearing leaves the money as the customer's
 * (supplier's) credit.
 */

type Sqlite = Database.Database;
type InvoiceColumn = "sales_invoice_id" | "purchase_invoice_id";
type Cheque = { id: string; number: string };

export const openChequesOf = (sqlite: Sqlite, column: InvoiceColumn, invoiceId: string) => sqlite.prepare(`
  SELECT id, pdc_number AS number FROM post_dated_cheques WHERE ${column} = ? AND status IN ('held', 'deposited') ORDER BY maturity_date, pdc_number
`).all(invoiceId) as Cheque[];

/** A cheque that will settle its invoice when it clears. `href`: its page, for who may see it. */
export type HeldCheque = { id: string; chequeNumber: string; date: string; amountMinor: number; currencyCode: string; status: "held" | "deposited"; href: string | null };

/** The cheques held (or given) for invoices and not cleared yet, by invoice: of one of them, or of all in one query. */
export function listHeldCheques(businessId: string, userId: string, column: InvoiceColumn, invoiceId?: string): Map<string, HeldCheque[]> {
  const rows = getBusinessDb(businessId, userId).sqlite.prepare(`
    SELECT ${column} AS invoiceId, id, cheque_number AS chequeNumber, maturity_date AS date, amount_minor AS amountMinor, currency_code AS currencyCode, status
    FROM post_dated_cheques WHERE status IN ('held', 'deposited') AND ${invoiceId ? `${column} = ?` : `${column} IS NOT NULL`} ORDER BY maturity_date, pdc_number
  `).all(...(invoiceId ? [invoiceId] : [])) as (Omit<HeldCheque, "href"> & { invoiceId: string })[];
  const visible = rows.length > 0 && hasActionPermission(businessId, userId, "banking", "view");
  const cheques = new Map<string, HeldCheque[]>();
  for (const { invoiceId: on, ...cheque } of rows) {
    cheques.set(on, [...(cheques.get(on) ?? []), { ...cheque, href: visible ? `/b/${businessId}/banking/pdcs/${cheque.id}` : null }]);
  }
  return cheques;
}

function move(businessId: string, userId: string, sqlite: Sqlite, column: InvoiceColumn, cheques: readonly Cheque[], toId: string | null, how: string) {
  const update = sqlite.prepare(`UPDATE post_dated_cheques SET ${column} = ?, updated_at = ? WHERE id = ?`);
  for (const { id, number } of cheques) {
    update.run(toId, new Date().toISOString(), id);
    recordActivity(businessId, { userId, action: "updated", entityType: "post_dated_cheque", entityId: id, entityNumber: number, summary: `Moved cheque ${number} ${how}`, sqlite });
  }
}

/** Call inside the transaction that makes the copy. */
export function handChequesToCopy(businessId: string, userId: string, sqlite: Sqlite, column: InvoiceColumn, original: { id: string; number: string }, copy: { id: string; number: string }) {
  move(businessId, userId, sqlite, column, openChequesOf(sqlite, column, original.id), copy.id, `from ${original.number} to its corrected copy ${copy.number}`);
}

/** Before a draft copy is deleted: every cheque on it, cleared ones too, goes back to the invoice it replaced. */
export function returnChequesOfCopy(businessId: string, userId: string, sqlite: Sqlite, column: InvoiceColumn, copy: { id: string; number: string; replacesId: string | null }) {
  const cheques = sqlite.prepare(`SELECT id, pdc_number AS number FROM post_dated_cheques WHERE ${column} = ?`).all(copy.id) as Cheque[];
  move(businessId, userId, sqlite, column, cheques, copy.replacesId, `off deleted draft ${copy.number}`);
}
