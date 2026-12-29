"use server";

import { openSaved } from "@/lib/open-saved";
import { CHANGES_SAVED, documentNotice, recordNotice } from "@/lib/saved-notice";
import { recordStatus } from "@/modules/documents/engine/document-action-helpers";
import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSavePermission, requirePermission } from "@/core/permissions/require-module";
import { bankAccountFormSchema } from "./bank-account-input";
import { saveBankAccount, setBankAccountsActive } from "./bank-account-service";
import type { BatchActionResult } from "@/modules/shared/batch";
import { bankTransactionInputSchema } from "./bank-transaction-input";
import { deleteDraftBankTransaction, postDraftBankTransaction, saveBankTransaction, voidBankTransaction } from "./bank-transaction-service";
import { bankTransferInputSchema } from "./bank-transfer-input";
import { createBankTransfer, updateBankTransfer, voidBankTransfer } from "./bank-transfer-service";
import { csvMappingSchema } from "./csv-import";
import { confirmStatementMatch, confirmStatementMatches, ignoreStatementLine, resetStatementLine } from "./matching-service";
import { MATCH_SOURCE_TYPES, type MatchSourceRef, type MatchSourceType } from "./matching-types";
import { completeReconciliation, startReconciliation } from "./reconciliation-service";
import { reconciliationInputSchema } from "./reconciliation-input";
import { importBankStatement } from "./statement-service";
import {
  bankRuleInputSchema,
  createBankRule,
  updateBankRule,
  deleteBankRule,
  toggleBankRuleActive,
  applyBankRule,
  batchApplyBankRules,
} from "./bank-rule-service";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

export type BankingActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

export async function saveBankAccountAction(
  businessId: string, bankAccountId: string | null, input: unknown,
): Promise<BankingActionResult> {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "banking", bankAccountId, "draft");
    const parsed = bankAccountFormSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the account fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    id = saveBankAccount(businessId, user.id, parsed.data, bankAccountId ?? undefined, { requireIban: true });
    if (bankAccountId) checkEInvoicesAgain(businessId, user.id);
  } catch (error) { return { error: actionErrorMessage(error, "The account could not be saved.") }; }
  revalidatePath(`/b/${businessId}/banking/accounts`);
  return openSaved(businessId, { path: `/b/${businessId}/banking/accounts/${id}`, notice: recordNotice("Account", !bankAccountId), created: !bankAccountId });
}

export async function batchSetBankAccountsActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "banking", "edit");
  const result = setBankAccountsActive(businessId, user.id, ids, active);
  revalidatePath(`/b/${businessId}/banking/accounts`);
  return result;
}

export async function saveBankTransactionAction(
  businessId: string, transactionId: string | null, intent: "draft" | "post", input: unknown,
): Promise<BankingActionResult> {
  let id: string;
  let type: "money_in" | "money_out";
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "banking", transactionId, intent);
    const parsed = bankTransactionInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the bank transaction fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
    type = parsed.data.type;
    before = recordStatus(businessId, user.id, "bank_transactions", transactionId);
    id = saveBankTransaction(businessId, user.id, parsed.data, intent, transactionId ?? undefined);
  } catch (error) { return { error: actionErrorMessage(error, "The bank transaction could not be saved.") }; }
  // The account and its bank lines, and the list that has it.
  revalidatePath(`/b/${businessId}/banking`, "layout");
  revalidatePath(`/b/${businessId}/sales/receipts`);
  revalidatePath(`/b/${businessId}/purchases/payments`);
  return openSaved(businessId, {
    path: `/b/${businessId}/banking/transactions/${id}`,
    notice: documentNotice(type === "money_in" ? "Receipt" : "Payment", before, before === "posted" || intent === "post" ? "posted" : "draft"),
    created: !transactionId,
  });
}

/** Posts a draft from its page. */
export async function postDraftBankTransactionAction(businessId: string, transactionId: string): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "post");
    postDraftBankTransaction(businessId, user.id, transactionId);
  } catch (error) { return { error: actionErrorMessage(error, "The bank transaction could not be posted.") }; }
  revalidatePath(`/b/${businessId}/banking`, "layout");
  revalidatePath(`/b/${businessId}/sales/receipts`);
  revalidatePath(`/b/${businessId}/purchases/payments`);
  return {};
}

export async function voidBankTransactionAction(businessId: string, transactionId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "delete");
    voidBankTransaction(businessId, user.id, transactionId);
    revalidatePath(`/b/${businessId}/banking`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The bank transaction could not be voided.") }; }
}

export async function deleteDraftBankTransactionAction(businessId: string, transactionId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "delete");
    deleteDraftBankTransaction(businessId, user.id, transactionId);
    revalidatePath(`/b/${businessId}/banking`, "layout");
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The draft could not be deleted.") }; }
}

export async function createBankTransferAction(businessId: string, input: unknown): Promise<BankingActionResult> {
  let id: string;
  try {
    const { user } = await requirePermission(businessId, "banking", "create");
    const parsed = bankTransferInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the transfer fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    id = createBankTransfer(businessId, user.id, parsed.data);
  } catch (error) { return { error: actionErrorMessage(error, "The transfer could not be posted.") }; }
  return openSaved(businessId, { path: `/b/${businessId}/banking/transfers/${id}`, notice: "Transfer posted", created: true });
}

export async function updateBankTransferAction(businessId: string, transferId: string, input: unknown): Promise<BankingActionResult> {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    const parsed = bankTransferInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the transfer fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    updateBankTransfer(businessId, user.id, transferId, parsed.data);
  } catch (error) { return { error: actionErrorMessage(error, "The transfer could not be saved.") }; }
  revalidatePath(`/b/${businessId}/banking`, "layout");
  return openSaved(businessId, { path: `/b/${businessId}/banking/transfers/${transferId}`, notice: CHANGES_SAVED });
}

export async function voidBankTransferAction(businessId: string, transferId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "delete");
    voidBankTransfer(businessId, user.id, transferId);
    return {};
  }
  catch (error) { return { error: actionErrorMessage(error, "The transfer could not be voided.") }; }
}

export async function importStatementAction(
  businessId: string, bankAccountId: string, fileName: string, csvText: string, mapping: unknown,
): Promise<BankingActionResult & { importedCount?: number; duplicateCount?: number }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "create");
    const parsedMapping = csvMappingSchema.safeParse(mapping);
    if (!parsedMapping.success) return { error: "Choose the date, description and amount columns, or both money in and money out." };
    const result = importBankStatement(businessId, user.id, bankAccountId, fileName, csvText, parsedMapping.data);
    revalidatePath(`/b/${businessId}/banking/accounts/${bankAccountId}`);
    return { importedCount: result.importedCount, duplicateCount: result.duplicateCount };
  } catch (error) { return { error: actionErrorMessage(error, "The statement could not be imported.") }; }
}

export async function matchStatementLineAction(
  businessId: string, accountId: string, lineId: string, sourceType: MatchSourceType, sourceId: string,
) {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    confirmStatementMatch(businessId, user.id, lineId, sourceType, sourceId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The match could not be confirmed.") }; }
}

const matchSourcesSchema = z.array(z.object({
  sourceType: z.enum(MATCH_SOURCE_TYPES),
  sourceId: z.string().min(1),
})).min(1).max(100);

/** Matches one statement line to one or more book entries (reconciliation workspace). */
export async function matchStatementLineToManyAction(
  businessId: string, accountId: string, lineId: string, sources: MatchSourceRef[],
) {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    const parsed = matchSourcesSchema.safeParse(sources);
    if (!parsed.success) return { error: "Select the transactions to match." };
    confirmStatementMatches(businessId, user.id, lineId, parsed.data);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The match could not be confirmed.") }; }
}

export async function ignoreStatementLineAction(businessId: string, accountId: string, lineId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    ignoreStatementLine(businessId, user.id, lineId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`);
    return {};
  }
  catch (error) { return { error: actionErrorMessage(error, "The statement line could not be ignored.") }; }
}

export async function resetStatementLineAction(businessId: string, accountId: string, lineId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    resetStatementLine(businessId, user.id, lineId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`);
    return {};
  }
  catch (error) { return { error: actionErrorMessage(error, "The statement line could not be reset.") }; }
}

export async function startReconciliationAction(
  businessId: string, accountId: string, input: unknown,
): Promise<BankingActionResult> {
  let id: string;
  try {
    const { user } = await requirePermission(businessId, "banking", "create");
    const parsed = reconciliationInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the reconciliation fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    id = startReconciliation(businessId, user.id, accountId, parsed.data);
  } catch (error) { return { error: actionErrorMessage(error, "The reconciliation could not be started.") }; }
  redirect(`/b/${businessId}/banking/accounts/${accountId}/reconcile?reconciliationId=${id}`);
}

export async function completeReconciliationAction(businessId: string, accountId: string, reconciliationId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "post");
    completeReconciliation(businessId, user.id, accountId, reconciliationId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The reconciliation could not be completed.") }; }
}

export async function saveBankRuleAction(
  businessId: string,
  ruleId: string | null,
  input: unknown,
): Promise<BankingActionResult & { id?: string }> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = bankRuleInputSchema.safeParse(input);
    if (!parsed.success) {
      return {
        error: "Check the bank rule fields.",
        fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]>,
      };
    }
    if (ruleId) {
      updateBankRule(businessId, user.id, ruleId, parsed.data);
      revalidatePath(`/b/${businessId}/settings/bank-rules`);
      revalidatePath(`/b/${businessId}/banking`);
      return { id: ruleId };
    } else {
      const id = createBankRule(businessId, user.id, parsed.data);
      revalidatePath(`/b/${businessId}/settings/bank-rules`);
      revalidatePath(`/b/${businessId}/banking`);
      return { id };
    }
  } catch (error) {
    return { error: actionErrorMessage(error, "The bank rule could not be saved.") };
  }
}

export async function deleteBankRuleAction(
  businessId: string,
  ruleId: string,
): Promise<BankingActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    deleteBankRule(businessId, user.id, ruleId);
    revalidatePath(`/b/${businessId}/settings/bank-rules`);
    revalidatePath(`/b/${businessId}/banking`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The bank rule could not be deleted.") };
  }
}

export async function toggleBankRuleActiveAction(
  businessId: string,
  ruleId: string,
  isActive: boolean,
): Promise<BankingActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    toggleBankRuleActive(businessId, user.id, ruleId, isActive);
    revalidatePath(`/b/${businessId}/settings/bank-rules`);
    revalidatePath(`/b/${businessId}/banking`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not update bank rule status.") };
  }
}

export async function applyBankRuleAction(
  businessId: string,
  accountId: string,
  ruleId: string,
  statementLineId: string,
): Promise<BankingActionResult & { transactionId?: string }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    const result = applyBankRule(businessId, user.id, ruleId, statementLineId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`);
    return { transactionId: result.transactionId };
  } catch (error) {
    return { error: actionErrorMessage(error, "The bank rule could not be applied.") };
  }
}

export async function batchApplyBankRulesAction(
  businessId: string,
  accountId: string,
): Promise<BankingActionResult & { appliedCount?: number }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    const result = batchApplyBankRules(businessId, user.id, accountId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`);
    return { appliedCount: result.appliedCount };
  } catch (error) {
    return { error: actionErrorMessage(error, "The bank rules could not be applied.") };
  }
}

