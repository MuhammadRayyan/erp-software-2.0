import { scopeOfOtherMoney } from "@/modules/banking/other-money-rights";
import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { LinkedError } from "@/lib/document-links";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { voidManualJournal } from "@/modules/accounting/services/manual-journal-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { voidBankTransaction } from "@/modules/banking/bank-transaction-service";
import { voidBankTransfer } from "@/modules/banking/bank-transfer-service";
import { voidReceipt } from "@/modules/receipts/receipt-service";
import { voidRefund } from "@/modules/settlement/refund-service";
import { hasOldVoid, moneyDeleteLock, oldVoidText, type MoneyType } from "@/modules/settlement/settlement-edit-lock";
import { voidSupplierPayment } from "@/modules/supplier-payments/supplier-payment-service";
import { HISTORY_DOCUMENTS, keepVersion } from "./history-service";
import type { DeletableType } from "./deletable";

/**
 * Money that was recorded wrongly can go for good: receipts, payments, refunds,
 * other money, transfers and journal entries. Nobody else holds their number,
 * as a customer does that of an invoice or credit note, which stay and are
 * marked void. The history keeps the whole document.
 */
const TAKE_OUT: Record<DeletableType, (businessId: string, userId: string, id: string) => void> = {
  receipt: voidReceipt,
  supplier_payment: voidSupplierPayment,
  customer_refund: (businessId, userId, id) => voidRefund(businessId, userId, "customer", id),
  supplier_refund: (businessId, userId, id) => voidRefund(businessId, userId, "supplier", id),
  bank_transaction: voidBankTransaction,
  bank_transfer: voidBankTransfer,
  manual_journal: voidManualJournal,
};

const isMoney = (type: DeletableType): type is MoneyType => ["receipt", "supplier_payment", "customer_refund", "supplier_refund"].includes(type);

export function deletePostedDocument(businessId: string, userId: string, type: DeletableType, id: string) {
  const { label, table, number: numberColumn } = HISTORY_DOCUMENTS[type];
  const scope = type === "bank_transaction" ? scopeOfOtherMoney(businessId, userId, id) : HISTORY_DOCUMENTS[type].module;
  assertMutationPermission(businessId, userId, scope, "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  sqlite.transaction(() => {
    const document = sqlite.prepare(`SELECT ${numberColumn} AS number, document_status AS status FROM ${table} WHERE id = ?`).get(id) as { number: string; status: string } | undefined;
    if (!document) throw new Error(`${label} not found.`);
    if (!["posted", "void"].includes(document.status)) throw new Error("This one is still a draft. Use Delete draft.");
    if (document.status === "void" && hasOldVoid(sqlite, id)) throw new Error(oldVoidText(document.number));
    if (isMoney(type)) {
      // What its page says before the click.
      const { date, currencyCode } = sqlite.prepare(`SELECT date, currency_code AS currencyCode FROM ${table} WHERE id = ?`).get(id) as { date: string; currencyCode: string };
      const lock = moneyDeleteLock(sqlite, type, { id, number: document.number, date, documentStatus: document.status, currencyCode });
      if (lock) throw new LinkedError(lock.text, lock.links ?? []);
    }
    keepVersion(sqlite, { type, id, action: "deleted", userId });
    const last = sqlite.prepare("SELECT COALESCE(MAX(rowid), 0) FROM activity_logs").pluck().get() as number;
    // It leaves the books by the rules of a void: closed months, refunds, reconciliations and the rest.
    if (document.status === "posted") TAKE_OUT[type](businessId, userId, id);
    if (type === "receipt" || type === "supplier_payment") sqlite.prepare(`UPDATE post_dated_cheques SET ${type === "receipt" ? "receipt_id" : "supplier_payment_id"} = NULL WHERE ${type === "receipt" ? "receipt_id" : "supplier_payment_id"} = ?`).run(id);
    sqlite.prepare("DELETE FROM custom_field_values WHERE entity_id = ?").run(id);
    files = detachDocumentAttachmentsInTransaction(sqlite, type, id);
    sqlite.prepare(`DELETE FROM ${table} WHERE id = ?`).run(id);
    // One entry in the log, not "voided" and then "deleted".
    const logged = sqlite.prepare("UPDATE activity_logs SET action = 'deleted', summary = replace(summary, 'Voided', 'Deleted') WHERE rowid > ? AND entity_id = ? AND action = 'voided'").run(last, id).changes;
    if (!logged) recordActivity(businessId, { userId, action: "deleted", entityType: type, entityId: id, entityNumber: document.number, summary: `Deleted cancelled ${label.toLowerCase()} ${document.number}`, sqlite });
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}
