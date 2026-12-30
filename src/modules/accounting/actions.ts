"use server";

import { closeBooksAgain, getFinancialLockDate, openBooks, setFinancialLockDate } from "./services/financial-lock-service";
import { revalidatePath } from "next/cache";
import { isDateOnly } from "@/core/dates";
import { z } from "zod";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import { accountGroupInputSchema, accountGroupRenameSchema, accountInputSchema } from "./account-input";
import { invoiceNumberingInputSchema } from "./numbering-input";
import {
  createAccount,
  deleteAccount,
  updateAccount,
} from "./services/account-service";
import { createAccountGroup, deleteAccountGroup, renameAccountGroup, reorderChart } from "./services/account-group-service";
import { updateInvoiceNumbering } from "./services/accounting-settings-service";
import { createTaxCode, deleteTaxCode, updateTaxCode } from "./services/tax-code-service";
import { taxCodeInputSchema } from "./tax-code-input";


export async function saveAccountAction(
  businessId: string,
  accountId: string | null,
  input: unknown,
): Promise<ActionResult> {
  try {
    const { user } = await requireSavePermission(businessId, "accounting", accountId, "draft");
    const parsed = accountInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the account fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    }
    if (accountId) updateAccount(businessId, user.id, accountId, parsed.data);
    else createAccount(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/accounting/chart-of-accounts`);
    // A bank or cash account goes by the same name.
    revalidatePath(`/b/${businessId}/banking/accounts`, "layout");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The account could not be saved.") };
  }
}

export async function deleteAccountAction(businessId: string, accountId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "delete");
    deleteAccount(businessId, user.id, accountId);
    revalidatePath(`/b/${businessId}/accounting/chart-of-accounts`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The account could not be deleted.") };
  }
}

/** Creates a group (`groupId` null: name and section) or renames one (name). */
export async function saveAccountGroupAction(
  businessId: string,
  groupId: string | null,
  input: unknown,
): Promise<ActionResult<{ id: string }>> {
  try {
    if (groupId) {
      const { user } = await requirePermission(businessId, "accounting", "edit");
      const parsed = accountGroupRenameSchema.safeParse(input);
      if (!parsed.success) return { error: "Check the group name.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
      renameAccountGroup(businessId, user.id, groupId, parsed.data);
      revalidatePath(`/b/${businessId}/accounting/chart-of-accounts`);
      return { id: groupId };
    }
    const { user } = await requirePermission(businessId, "accounting", "create");
    const parsed = accountGroupInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the group fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const id = createAccountGroup(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/accounting/chart-of-accounts`);
    return { id };
  } catch (error) {
    return { error: actionErrorMessage(error, "The group could not be saved.") };
  }
}

export async function deleteAccountGroupAction(businessId: string, groupId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "delete");
    deleteAccountGroup(businessId, user.id, groupId);
    revalidatePath(`/b/${businessId}/accounting/chart-of-accounts`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The group could not be deleted.") };
  }
}

const reorderChartSchema = z.object({
  groups: z.array(z.string().min(1)).max(500).optional(),
  accounts: z.object({ groupId: z.string().min(1), ids: z.array(z.string().min(1)).max(5000) }).optional(),
});

/** Saves a new order of one section's groups and/or one group's accounts. */
export async function reorderChartAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "edit");
    const parsed = reorderChartSchema.safeParse(input);
    if (!parsed.success) return { error: "The new order could not be read." };
    reorderChart(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/accounting/chart-of-accounts`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The new order could not be saved.") };
  }
}

export async function saveTaxCodeAction(
  businessId: string,
  taxCodeId: string | null,
  input: unknown,
): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = taxCodeInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the tax code fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    }
    if (taxCodeId) updateTaxCode(businessId, user.id, taxCodeId, parsed.data);
    else createTaxCode(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings/tax`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The tax code could not be saved.") };
  }
}

export async function deleteTaxCodeAction(businessId: string, taxCodeId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    deleteTaxCode(businessId, user.id, String(taxCodeId));
    revalidatePath(`/b/${businessId}/settings/tax`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The tax code could not be deleted.") };
  }
}

export async function updateInvoiceNumberingAction(
  businessId: string,
  input: unknown,
): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = invoiceNumberingInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the numbering fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    }
    updateInvoiceNumbering(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}/settings/numbering`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Numbering could not be updated.") };
  }
}

/** `reason` is asked for when months open for good: the lock date moves back or goes. */
export async function updateFinancialLockDateAction(businessId: string, lockDate: string | null, reason = ""): Promise<ActionResult> {
  return changeLock(businessId, "Financial lock date could not be updated.", (userId) => {
    const current = getFinancialLockDate(businessId, userId);
    if (current && (!lockDate || lockDate < current) && !reason.trim()) throw new Error("Enter a reason.");
    setFinancialLockDate(businessId, userId, lockDate, reason);
  });
}

export async function openBooksAction(businessId: string, input: { from: string; reason: string; onlyMe: boolean; days: number }): Promise<ActionResult> {
  return changeLock(businessId, "The books could not be opened.", (userId) => openBooks(businessId, userId, input));
}

export async function closeBooksAgainAction(businessId: string): Promise<ActionResult> {
  return changeLock(businessId, "The books could not be closed.", (userId) => closeBooksAgain(businessId, userId));
}

/** Each of these asserts that the caller is a business administrator. */
async function changeLock(businessId: string, failed: string, run: (userId: string) => void): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "post");
    run(user.id);
    revalidatePath(`/b/${businessId}/settings`, "layout");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, failed) };
  }
}

export async function saveOpeningBalancesAction(
  businessId: string,
  date: string,
  balances: { accountId: string; debitMinor: number; creditMinor: number }[],
): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    if (!date || !isDateOnly(date)) {
      return { error: "Please choose a valid opening balance date (YYYY-MM-DD)." };
    }
    const { saveOpeningBalances } = await import("./services/opening-balances-service");
    saveOpeningBalances(businessId, user.id, date, balances.map(({ accountId, debitMinor, creditMinor }) => ({ accountId, debitMinor, creditMinor })));
    revalidatePath(`/b/${businessId}/settings/opening-balances`);
    revalidatePath(`/b/${businessId}/accounting/chart-of-accounts`);
    revalidatePath(`/b/${businessId}/reports`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Opening balances could not be saved.") };
  }
}

export async function recodeLinesAction(
  businessId: string,
  payload: {
    lines: Array<{
      lineId: string;
      sourceType: "sales_invoice" | "purchase_invoice" | "bank_transaction" | "manual_journal";
      sourceId: string;
    }>;
    action:
      | { type: "account"; targetAccountId: string }
      | { type: "project"; targetProjectId: string | null }
      | { type: "taxCode"; targetTaxCodeId: string };
  },
): Promise<ActionResult<{ message: string }>> {
  try {
    const { user } = await requirePermission(businessId, "accounting", "post");
    const { recodeSelectedLines } = await import("./services/find-and-recode-service");
    const result = recodeSelectedLines(businessId, user.id, payload);
    revalidatePath(`/b/${businessId}/accounting/find-and-recode`);
    revalidatePath(`/b/${businessId}/accounting/journal`);
    revalidatePath(`/b/${businessId}/reports`);
    return { message: result.message };
  } catch (error) {
    return { error: actionErrorMessage(error, "Lines could not be recoded.") };
  }
}
