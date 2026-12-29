import "server-only";

import { getBusinessDb } from "@/core/db/business";
import { assertMutationPermission } from "@/core/permissions/mutation-permissions";
import { voidManualJournal } from "@/modules/accounting/services/manual-journal-service";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { detachDocumentAttachmentsInTransaction, removeStoredFiles } from "@/modules/attachments/document-attachment-service";
import { voidBankTransaction } from "@/modules/banking/bank-transaction-service";
import { voidBankTransfer } from "@/modules/banking/bank-transfer-service";
import { voidReceipt } from "@/modules/receipts/receipt-service";
import { voidRefund } from "@/modules/settlement/refund-service";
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

export function deletePostedDocument(businessId: string, userId: string, type: DeletableType, id: string) {
  const { label, table, number: numberColumn, module } = HISTORY_DOCUMENTS[type];
  assertMutationPermission(businessId, userId, module, "delete");
  const { sqlite, paths } = getBusinessDb(businessId, userId);
  let files: string[] = [];
  sqlite.transaction(() => {
    const document = sqlite.prepare(`SELECT ${numberColumn} AS number, document_status AS status FROM ${table} WHERE id = ?`).get(id) as { number: string; status: string } | undefined;
    if (!document) throw new Error(`${label} not found.`);
    if (!["posted", "void"].includes(document.status)) throw new Error("This one is still a draft. Use Delete draft.");
    if (document.status === "void" && sqlite.prepare("SELECT 1 FROM journal_entries WHERE source_id = ? LIMIT 1").get(id)) {
      throw new Error(`${document.number} was voided when a void was still an entry of its own. It stays, so that the months in between keep their figures.`);
    }
    if (type === "receipt" || type === "supplier_payment") assertNoRefundLeft(sqlite, type, id);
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
    if (!logged) recordActivity(businessId, { userId, action: "deleted", entityType: type, entityId: id, entityNumber: document.number, summary: `Deleted void ${label.toLowerCase()} ${document.number}`, sqlite });
  }).immediate();
  removeStoredFiles(paths.attachments, files);
}

/** A refund that was voided before refunds could be deleted still names what it paid back. */
function assertNoRefundLeft(sqlite: ReturnType<typeof getBusinessDb>["sqlite"], type: "receipt" | "supplier_payment", id: string) {
  const [lines, refunds, column] = type === "receipt" ? ["customer_refund_lines", "customer_refunds", "receipt_id"] : ["supplier_refund_lines", "supplier_refunds", "supplier_payment_id"];
  const refund = sqlite.prepare(`SELECT r.refund_number FROM ${lines} l INNER JOIN ${refunds} r ON r.id = l.refund_id WHERE l.${column} = ? LIMIT 1`).pluck().get(id) as string | undefined;
  if (refund) throw new Error(`Refund ${refund} was taken from it. Delete that refund first.`);
}
