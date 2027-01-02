import "server-only";

import { hasMovedStock } from "@/modules/documents/engine/stock-document-engine";
import { getBusinessDb } from "@/core/db/business";
import { formatDate } from "@/core/format";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { isDateLocked } from "@/modules/accounting/services/financial-lock-service";
import { voidDayOf } from "@/modules/accounting/services/void-day-service";
import { scopeOfOtherMoney } from "@/modules/banking/other-money-rights";
import { HISTORY_DOCUMENTS } from "./history-service";
import type { VoidDayType, VoidDayView } from "./void-day-types";

const DATE_COLUMNS: Partial<Record<VoidDayType, string>> = { sales_invoice: "invoice_date", purchase_invoice: "invoice_date", debit_note: "debit_note_date" };
const VAT_TYPES: readonly VoidDayType[] = ["sales_invoice", "purchase_invoice", "sales_credit_note", "debit_note", "bank_transaction"];

/** For the window that voids or deletes something posted: the day it leaves the books, and why it isn't its own. Null: it is in no month. */
export function getVoidDay(businessId: string, userId: string, type: VoidDayType, id: string, cameBack = false): VoidDayView | null {
  const scope = type === "bank_transaction" ? scopeOfOtherMoney(businessId, userId, id) : HISTORY_DOCUMENTS[type].module;
  assertMutationPermission(businessId, userId, type === "delivery_note" ? "delivery-notes" : type === "goods_receipt" ? "goods-receipts" : scope, "delete");
  const { sqlite } = getBusinessDb(businessId, userId);
  if ((type === "delivery_note" || type === "goods_receipt") && !hasMovedStock(sqlite, type, id)) return null;
  const row = sqlite.prepare(`SELECT ${DATE_COLUMNS[type] ?? "date"} AS date, ${VAT_TYPES.includes(type) ? "tax_date" : "NULL"} AS taxDate FROM ${HISTORY_DOCUMENTS[type].table} WHERE id = ?`)
    .get(id) as { date: string; taxDate: string | null } | undefined;
  if (!row) throw new Error(`${HISTORY_DOCUMENTS[type].label} not found.`);
  const { day, ownDay, own, latest } = voidDayOf(sqlite, { type, id, ...row }, cameBack);
  const why = isDateLocked(sqlite, row.date) ? "is in a closed month" : "is in a finished VAT return";
  return { day, earliest: ownDay, latest, own, why: own || cameBack ? null : `${formatDate(ownDay)} ${why}, so it stays there and comes out on this day.` };
}
