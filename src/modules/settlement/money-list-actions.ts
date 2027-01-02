"use server";

import { revalidatePath } from "next/cache";
import { MONEY_KINDS, MONEY_LISTS, type MoneyKind, type MoneyListName } from "@/components/documents/settlement-document-config";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, isRedirectError } from "@/lib/action-result";
import { deleteDraftBankTransaction } from "@/modules/banking/bank-transaction-service";
import { batchDeleteDraftReceiptsAction } from "@/modules/receipts/actions";
import { batchDeletePostedAction } from "@/modules/history/actions";
import type { DeletableType } from "@/modules/history/deletable";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { batchDeleteDraftSupplierPaymentsAction } from "@/modules/supplier-payments/actions";
import { batchDeleteDraftRefundsAction } from "./refund-actions";

type Batch = (businessId: string, ids: string[]) => Promise<BatchActionResult>;
type Command = "deletePosted" | "deleteDraft";

const posted = (type: DeletableType): Batch => async (businessId, ids) => batchDeletePostedAction(businessId, type, ids);

const bankTransactions = (run: (businessId: string, userId: string, id: string) => void): Batch => async (businessId, ids) => {
  const { user } = await requirePermission(businessId, "banking", "delete");
  const number = getBusinessDb(businessId, user.id).sqlite.prepare("SELECT transaction_number AS n FROM bank_transactions WHERE id = ?");
  const result = runBatch(ids, (id) => run(businessId, user.id, id), (id) => (number.get(id) as { n: string } | undefined)?.n);
  revalidatePath(`/b/${businessId}/banking`, "layout");
  return result;
};
const OTHER: Record<Command, Batch> = { deletePosted: posted("bank_transaction"), deleteDraft: bankTransactions(deleteDraftBankTransaction) };

/** Each kind's own command, which checks its own permission. */
const COMMANDS: Record<MoneyListName, Record<MoneyKind, Record<Command, Batch>>> = {
  receipts: {
    customer: { deletePosted: posted("receipt"), deleteDraft: batchDeleteDraftReceiptsAction },
    supplier: { deletePosted: posted("supplier_refund"), deleteDraft: async (businessId, ids) => batchDeleteDraftRefundsAction(businessId, "supplier", ids) },
    other: OTHER,
  },
  payments: {
    customer: { deletePosted: posted("customer_refund"), deleteDraft: async (businessId, ids) => batchDeleteDraftRefundsAction(businessId, "customer", ids) },
    supplier: { deletePosted: posted("supplier_payment"), deleteDraft: batchDeleteDraftSupplierPaymentsAction },
    other: OTHER,
  },
};

/** Deletes posted documents or drafts of the Receipts or Payments list, whatever kinds are among them. */
export async function batchMoneyDocumentsAction(
  businessId: string,
  list: MoneyListName,
  command: Command,
  documents: { kind: MoneyKind; id: string }[],
): Promise<BatchActionResult> {
  const total: BatchActionResult = { successCount: 0, failedCount: 0, errors: [] };
  if (!Object.hasOwn(COMMANDS, list) || !["deletePosted", "deleteDraft"].includes(command)) throw new Error("Unknown command.");
  for (const { value: kind } of MONEY_KINDS) {
    const ids = documents.filter((document) => document.kind === kind).map((document) => document.id);
    if (!ids.length) continue;
    try {
      const result = await COMMANDS[list][kind][command](businessId, ids);
      total.successCount += result.successCount;
      total.failedCount += result.failedCount;
      total.errors.push(...result.errors);
    } catch (error) {
      if (isRedirectError(error)) throw error;
      // One kind the person may not change does not hold back the others.
      const message = actionErrorMessage(error, "You don't have access to do this.");
      total.failedCount += ids.length;
      total.errors.push(...ids.map((id) => ({ id, error: message })));
    }
  }
  revalidatePath(`/b/${businessId}${MONEY_LISTS[list].basePath}`);
  return total;
}
