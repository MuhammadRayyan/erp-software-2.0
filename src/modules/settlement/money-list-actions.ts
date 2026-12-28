"use server";

import { revalidatePath } from "next/cache";
import { MONEY_KINDS, MONEY_LISTS, type MoneyKind, type MoneyListName } from "@/components/documents/settlement-document-config";
import { getBusinessDb } from "@/core/db/business";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, isRedirectError } from "@/lib/action-result";
import { deleteDraftBankTransaction, voidBankTransaction } from "@/modules/banking/bank-transaction-service";
import { batchDeleteDraftReceiptsAction, batchVoidReceiptsAction } from "@/modules/receipts/actions";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import { batchDeleteDraftSupplierPaymentsAction, batchVoidSupplierPaymentsAction } from "@/modules/supplier-payments/actions";
import { batchDeleteDraftRefundsAction, batchVoidRefundsAction } from "./refund-actions";

type Batch = (businessId: string, ids: string[]) => Promise<BatchActionResult>;
type Command = "void" | "deleteDraft";

const bankTransactions = (run: (businessId: string, userId: string, id: string) => void): Batch => async (businessId, ids) => {
  const { user } = await requirePermission(businessId, "banking", "delete");
  const number = getBusinessDb(businessId, user.id).sqlite.prepare("SELECT transaction_number AS n FROM bank_transactions WHERE id = ?");
  const result = runBatch(ids, (id) => run(businessId, user.id, id), (id) => (number.get(id) as { n: string } | undefined)?.n);
  revalidatePath(`/b/${businessId}/banking`, "layout");
  return result;
};
const OTHER: Record<Command, Batch> = { void: bankTransactions(voidBankTransaction), deleteDraft: bankTransactions(deleteDraftBankTransaction) };

/** Each kind's own command, which checks its own permission. */
const COMMANDS: Record<MoneyListName, Record<MoneyKind, Record<Command, Batch>>> = {
  receipts: {
    customer: { void: batchVoidReceiptsAction, deleteDraft: batchDeleteDraftReceiptsAction },
    supplier: { void: async (businessId, ids) => batchVoidRefundsAction(businessId, "supplier", ids), deleteDraft: async (businessId, ids) => batchDeleteDraftRefundsAction(businessId, "supplier", ids) },
    other: OTHER,
  },
  payments: {
    customer: { void: async (businessId, ids) => batchVoidRefundsAction(businessId, "customer", ids), deleteDraft: async (businessId, ids) => batchDeleteDraftRefundsAction(businessId, "customer", ids) },
    supplier: { void: batchVoidSupplierPaymentsAction, deleteDraft: batchDeleteDraftSupplierPaymentsAction },
    other: OTHER,
  },
};

/** Voids posted documents or deletes drafts of the Receipts or Payments list, whatever kinds are among them. */
export async function batchMoneyDocumentsAction(
  businessId: string,
  list: MoneyListName,
  command: Command,
  documents: { kind: MoneyKind; id: string }[],
): Promise<BatchActionResult> {
  const total: BatchActionResult = { successCount: 0, failedCount: 0, errors: [] };
  if (!Object.hasOwn(COMMANDS, list) || !["void", "deleteDraft"].includes(command)) throw new Error("Unknown command.");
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
