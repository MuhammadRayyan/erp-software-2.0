"use server";

import { revalidatePath } from "next/cache";
import { requireMutationPermission } from "@/core/permissions/require-module";
import { z } from "zod";
import { pdcInputSchema, type PdcInput } from "./pdc-input";

function getErrorMessage(error: unknown, fallback: string) {
  return error instanceof Error ? error.message : fallback;
}
import { bouncePdc, cancelPdc, clearPdc, createPdc, deletePdc, depositPdc, updatePdc } from "./pdc-service";

function revalidateCheque(businessId: string, pdcId?: string) {
  revalidatePath(`/b/${businessId}/banking/pdcs`);
  if (pdcId) revalidatePath(`/b/${businessId}/banking/pdcs/${pdcId}`);
  revalidatePath(`/b/${businessId}/overview`);
}

export async function createPdcAction(
  businessId: string,
  input: PdcInput,
): Promise<{ id?: string; error?: string; fieldErrors?: Record<string, string[] | undefined> }> {
  const parsed = pdcInputSchema.safeParse(input);
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "create");
    const id = createPdc(businessId, user.id, input);
    revalidateCheque(businessId);
    return { id };
  } catch (error) {
    return { error: getErrorMessage(error, "Failed to register cheque.") };
  }
}

export async function depositPdcAction(businessId: string, pdcId: string, depositDate?: string) {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "edit");
    depositPdc(businessId, user.id, pdcId, depositDate);
    revalidateCheque(businessId, pdcId);
    return { ok: true };
  } catch (error) {
    return { error: getErrorMessage(error, "Failed to mark cheque as deposited.") };
  }
}

export async function clearPdcAction(businessId: string, pdcId: string, clearingDate?: string) {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "approve");
    clearPdc(businessId, user.id, pdcId, clearingDate);
    revalidateCheque(businessId, pdcId);
    // Clearing posts a receipt / supplier payment and settles invoices.
    for (const path of ["banking/accounts", "sales/receipts", "sales/invoices", "purchases/payments", "purchases/invoices", "customers", "suppliers"]) {
      revalidatePath(`/b/${businessId}/${path}`, "layout");
    }
    return { ok: true };
  } catch (error) {
    return { error: getErrorMessage(error, "Failed to clear cheque.") };
  }
}

export async function bouncePdcAction(
  businessId: string,
  pdcId: string,
  bounceReason: string,
  bounceDate?: string,
) {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "approve");
    bouncePdc(businessId, user.id, pdcId, bounceReason, bounceDate);
    revalidateCheque(businessId, pdcId);
    return { ok: true };
  } catch (error) {
    return { error: getErrorMessage(error, "Failed to record bounced cheque.") };
  }
}

export async function cancelPdcAction(businessId: string, pdcId: string) {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "edit");
    cancelPdc(businessId, user.id, pdcId);
    revalidateCheque(businessId, pdcId);
    return { ok: true };
  } catch (error) {
    return { error: getErrorMessage(error, "Failed to cancel cheque.") };
  }
}

export async function updatePdcAction(
  businessId: string,
  pdcId: string,
  input: PdcInput,
): Promise<{ id?: string; error?: string; fieldErrors?: Record<string, string[] | undefined> }> {
  const parsed = pdcInputSchema.safeParse(input);
  if (!parsed.success) return { fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "edit");
    updatePdc(businessId, user.id, pdcId, input);
    revalidateCheque(businessId, pdcId);
    return { id: pdcId };
  } catch (error) {
    return { error: getErrorMessage(error, "Failed to save cheque.") };
  }
}

export async function deletePdcAction(businessId: string, pdcId: string) {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "delete");
    deletePdc(businessId, user.id, pdcId);
    revalidateCheque(businessId);
    return { ok: true };
  } catch (error) {
    return { error: getErrorMessage(error, "Failed to delete cheque.") };
  }
}
