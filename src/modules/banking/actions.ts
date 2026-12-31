"use server";

import { openSaved } from "@/lib/open-saved";
import { CHANGES_SAVED, documentNotice, recordNotice } from "@/lib/saved-notice";
import { recordStatus } from "@/modules/documents/engine/document-action-helpers";
import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireUser } from "@/core/auth/session";
import { otherMoneyScope, scopeOfOtherMoney } from "./other-money-rights";
import { requireSavePermission, requirePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { bankAccountInputSchema } from "./bank-account-input";
import { accountWithSameName, saveBankAccount, setBankAccountsActive } from "./bank-account-service";
import type { BatchActionResult } from "@/modules/shared/batch";
import { bankTransactionInputSchema } from "./bank-transaction-input";
import { deleteDraftBankTransaction, postDraftBankTransaction, saveBankTransaction } from "./bank-transaction-service";
import { bankTransferInputSchema } from "./bank-transfer-input";
import { createBankTransfer, updateBankTransfer } from "./bank-transfer-service";
import { csvMappingSchema } from "./csv-import";
import { confirmStatementMatch, confirmStatementMatches, ignoreStatementLine, resetStatementLine, watchBankMatch } from "./matching-service";
import { MATCH_SOURCE_TYPES, type MatchSourceRef, type MatchSourceType } from "./matching-types";
import { completeReconciliation, deleteOpenReconciliations, startReconciliation, tickEntries, undoReconciliation } from "./reconciliation-service";
import { accountEntryFilters, listBankEntries, type BankEntry } from "./bank-entries";
import { reconciliationInputSchema } from "./reconciliation-input";
import { deleteStatementImport, importBankStatement, listStatementLines, previewBankStatement, type StatementLineRow } from "./statement-service";
import type { StatementPreview } from "./statement-file";
import { documentListParsers, type DocumentListQuery } from "@/lib/list-query-params";
import {
  bankRuleInputSchema,
  createBankRule,
  updateBankRule,
  deleteBankRule,
  toggleBankRuleActive,
  applyBankRule,
  batchApplyBankRules,
  type BankRuleRun,
} from "./bank-rule-service";
import { checkEInvoicesAgain } from "@/modules/einvoicing/outbox/refresh";

export type BankingActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

export async function saveBankAccountAction(
  businessId: string, bankAccountId: string | null, input: unknown, /** Asked already: a second account with the same name is meant. */ sure = false,
): Promise<BankingActionResult & { /** Nothing is saved yet: another account has this name. */ sameName?: string }> {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "banking", bankAccountId, "draft");
    const parsed = bankAccountInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the account fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const sameName = sure ? null : accountWithSameName(businessId, user.id, parsed.data, bankAccountId ?? undefined);
    if (sameName) return { sameName };
    id = saveBankAccount(businessId, user.id, parsed.data, bankAccountId ?? undefined);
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
  let openedLines: string;
  try {
    const parsed = bankTransactionInputSchema.safeParse(input);
    const { id: userId } = await requireUser();
    const { user } = await requireSavePermission(businessId, otherMoneyScope(businessId, userId, parsed.data?.type ?? "money_in", transactionId), transactionId, intent);
    if (!parsed.success) return { error: "Check the bank transaction fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors as Record<string, string[]> };
    type = parsed.data.type;
    before = recordStatus(businessId, user.id, "bank_transactions", transactionId);
    const bankMatch = watchBankMatch(businessId, user.id, "bank_transaction", transactionId ?? "");
    id = saveBankTransaction(businessId, user.id, parsed.data, intent, transactionId ?? undefined);
    openedLines = bankMatch();
  } catch (error) { return { error: actionErrorMessage(error, "The bank transaction could not be saved.") }; }
  refreshMoney(businessId);
  return openSaved(businessId, {
    path: `/b/${businessId}/banking/transactions/${id}`,
    notice: [documentNotice(type === "money_in" ? "Receipt" : "Payment", before, before === "posted" || intent === "post" ? "posted" : "draft"), openedLines].filter(Boolean).join(". "),
    created: !transactionId,
  });
}

/** Money moved: the accounts and what is matched there, the lists that hold it and the overview, also on the way back from a form. */
function refreshMoney(businessId: string) {
  revalidatePath(`/b/${businessId}/banking`, "layout");
  revalidatePath(`/b/${businessId}/sales/receipts`);
  revalidatePath(`/b/${businessId}/purchases/payments`);
  revalidatePath(`/b/${businessId}/overview`);
}

/** Posts a draft from its page. */
export async function postDraftBankTransactionAction(businessId: string, transactionId: string): Promise<{ error?: string }> {
  try {
    const { id: userId } = await requireUser();
    const { user } = await requirePermission(businessId, scopeOfOtherMoney(businessId, userId, transactionId), "post");
    postDraftBankTransaction(businessId, user.id, transactionId);
  } catch (error) { return { error: actionErrorMessage(error, "The bank transaction could not be posted.") }; }
  refreshMoney(businessId);
  return {};
}

export async function deleteDraftBankTransactionAction(businessId: string, transactionId: string) {
  try {
    const { id: userId } = await requireUser();
    const { user } = await requireDeleteDraftPermission(businessId, scopeOfOtherMoney(businessId, userId, transactionId), transactionId);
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
  refreshMoney(businessId);
  return openSaved(businessId, { path: `/b/${businessId}/banking/transfers/${id}`, notice: "Transfer posted", created: true });
}

export async function updateBankTransferAction(businessId: string, transferId: string, input: unknown): Promise<BankingActionResult> {
  let openedLines: string;
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    const parsed = bankTransferInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the transfer fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const bankMatch = watchBankMatch(businessId, user.id, "bank_transfer", transferId);
    updateBankTransfer(businessId, user.id, transferId, parsed.data);
    openedLines = bankMatch();
  } catch (error) { return { error: actionErrorMessage(error, "The transfer could not be saved.") }; }
  refreshMoney(businessId);
  return openSaved(businessId, { path: `/b/${businessId}/banking/transfers/${transferId}`, notice: [CHANGES_SAVED, openedLines].filter(Boolean).join(". ") });
}

/** Reads a statement file without keeping anything of it. Without `mapping` the app chooses the columns. */
export async function previewStatementAction(
  businessId: string, bankAccountId: string, fileName: string, csvText: string, mapping?: unknown,
): Promise<{ error?: string; preview?: StatementPreview }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "create");
    const parsed = mapping === undefined ? undefined : csvMappingSchema.safeParse(mapping);
    if (parsed && !parsed.success) return { error: "Choose the date, the description and the amount, or both money in and money out." };
    return { preview: previewBankStatement(businessId, user.id, bankAccountId, fileName, csvText, parsed?.data) };
  } catch (error) { return { error: actionErrorMessage(error, "The file could not be read.") }; }
}

export async function importStatementAction(
  businessId: string, bankAccountId: string, fileName: string, csvText: string, mapping: unknown,
): Promise<BankingActionResult & { importedCount?: number; duplicateCount?: number }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "create");
    const parsedMapping = csvMappingSchema.safeParse(mapping);
    if (!parsedMapping.success) return { error: "Choose the date, the description and the amount, or both money in and money out." };
    const result = importBankStatement(businessId, user.id, bankAccountId, fileName, csvText, parsedMapping.data);
    revalidatePath(`/b/${businessId}/banking/accounts/${bankAccountId}`);
    return { importedCount: result.importedCount, duplicateCount: result.duplicateCount };
  } catch (error) { return { error: actionErrorMessage(error, "The statement could not be imported.") }; }
}

export async function deleteStatementImportAction(businessId: string, bankAccountId: string, importId: string): Promise<{ error?: string; deletedCount?: number; keptCount?: number }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "delete");
    const result = deleteStatementImport(businessId, user.id, bankAccountId, importId);
    revalidatePath(`/b/${businessId}/banking/accounts/${bankAccountId}`);
    return result;
  } catch (error) { return { error: actionErrorMessage(error, "The import could not be deleted.") }; }
}

/** Every imported line the filters match, for the CSV (the page holds one page). */
export async function exportStatementLinesAction(businessId: string, bankAccountId: string, state: unknown): Promise<{ rows?: StatementLineRow[]; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "export");
    const query = Object.fromEntries(Object.entries((state ?? {}) as object).filter(([key, value]) => Object.hasOwn(documentListParsers, key) && typeof value === "string"));
    return { rows: listStatementLines(businessId, user.id, bankAccountId, query as DocumentListQuery) };
  } catch (error) { return { error: actionErrorMessage(error, "The list couldn't be exported. Try again.") }; }
}

const filtersFrom = (state: unknown) => Object.fromEntries(Object.entries((state ?? {}) as object).filter(([, value]) => typeof value === "string")) as Record<string, string>;

/** Every entry of an account that matches its list's filters, for the CSV. */
export async function exportBankEntriesAction(businessId: string, bankAccountId: string, state: unknown): Promise<{ rows?: BankEntry[]; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "export");
    return { rows: listBankEntries(businessId, user.id, accountEntryFilters(bankAccountId, filtersFrom(state) as DocumentListQuery)) };
  } catch (error) { return { error: actionErrorMessage(error, "The list couldn't be exported. Try again.") }; }
}

export async function matchStatementLineAction(
  businessId: string, accountId: string, lineId: string, sourceType: MatchSourceType, sourceId: string,
) {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    confirmStatementMatch(businessId, user.id, lineId, sourceType, sourceId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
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
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
    return {};
  }
  catch (error) { return { error: actionErrorMessage(error, "The statement line could not be ignored.") }; }
}

export async function resetStatementLineAction(businessId: string, accountId: string, lineId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    resetStatementLine(businessId, user.id, lineId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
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

/** Start again: the account's open reconciliation goes. */
export async function deleteOpenReconciliationAction(businessId: string, accountId: string) {
  try {
    const { user } = await requirePermission(businessId, "banking", "create");
    deleteOpenReconciliations(businessId, user.id, accountId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The reconciliation could not be deleted.") }; }
}

export async function undoReconciliationAction(businessId: string, accountId: string, reconciliationId: string): Promise<{ error?: string; notYet?: string[] }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "post");
    const notYet = undoReconciliation(businessId, user.id, accountId, reconciliationId);
    // Receipts, payments and refunds in it can change again.
    revalidatePath(`/b/${businessId}`, "layout");
    return { notYet };
  } catch (error) { return { error: actionErrorMessage(error, "The reconciliation could not be undone.") }; }
}

/** `notYet`: entries from before the first statement that the bank had not paid by then. */
export async function tickEntriesAction(businessId: string, accountId: string, reconciliationId: string, journalEntryIds: unknown, ticked: boolean): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    tickEntries(businessId, user.id, accountId, reconciliationId, z.array(z.string()).max(5000).parse(journalEntryIds), ticked === true);
    return {};
  } catch (error) { return { error: actionErrorMessage(error, "The tick could not be saved.") }; }
}

export async function completeReconciliationAction(businessId: string, accountId: string, reconciliationId: string, notYet: unknown = []) {
  try {
    const { user } = await requirePermission(businessId, "banking", "post");
    completeReconciliation(businessId, user.id, accountId, reconciliationId, z.array(z.string()).max(200).parse(notYet));
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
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
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
    return { transactionId: result.transactionId };
  } catch (error) {
    return { error: actionErrorMessage(error, "The bank rule could not be applied.") };
  }
}

export async function batchApplyBankRulesAction(
  businessId: string,
  accountId: string,
): Promise<{ error?: string; run?: Omit<BankRuleRun, "matchedLines"> }> {
  try {
    const { user } = await requirePermission(businessId, "banking", "edit");
    const { appliedCount, leftAlone, refused } = batchApplyBankRules(businessId, user.id, accountId);
    revalidatePath(`/b/${businessId}/banking/accounts/${accountId}`, "layout");
    return { run: { appliedCount, leftAlone, refused } };
  } catch (error) {
    return { error: actionErrorMessage(error, "The bank rules could not be applied.") };
  }
}

