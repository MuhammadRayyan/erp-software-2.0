"use server";

import { revalidatePath } from "next/cache";
import { requireMutationPermission } from "@/core/permissions/require-module";
import { z } from "zod";
import { pdcInputSchema, type PdcInput } from "./pdc-input";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { bouncePdc, cancelPdc, chequeWithSameNumber, clearPdc, createPdc, deletePdc, depositPdc, reopenPdc, updatePdc } from "./pdc-service";

function revalidateCheque(businessId: string, pdcId?: string) {
  revalidatePath(`/b/${businessId}/banking/pdcs`);
  if (pdcId) revalidatePath(`/b/${businessId}/banking/pdcs/${pdcId}`);
  revalidatePath(`/b/${businessId}/overview`);
}

export async function createPdcAction(
  businessId: string,
  input: PdcInput,
  /** Asked already: a second cheque with this number is meant. */
  sure = false,
): Promise<ActionResult<{ id?: string; sameNumber?: string }>> {
  const parsed = pdcInputSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the cheque fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "create");
    const sameNumber = sure ? null : chequeWithSameNumber(businessId, user.id, parsed.data);
    if (sameNumber) return { sameNumber };
    const id = createPdc(businessId, user.id, input);
    revalidateCheque(businessId);
    return { id };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to register cheque.") };
  }
}

export async function depositPdcAction(businessId: string, pdcId: string, depositDate?: string): Promise<ActionResult> {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "edit");
    depositPdc(businessId, user.id, pdcId, depositDate);
    revalidateCheque(businessId, pdcId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to mark cheque as deposited.") };
  }
}

export async function reopenPdcAction(businessId: string, pdcId: string): Promise<ActionResult> {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "edit");
    reopenPdc(businessId, user.id, pdcId);
    revalidateCheque(businessId, pdcId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The cheque could not be taken back.") };
  }
}

export async function clearPdcAction(businessId: string, pdcId: string, clearingDate?: string): Promise<ActionResult> {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "approve");
    clearPdc(businessId, user.id, pdcId, clearingDate);
    revalidateCheque(businessId, pdcId);
    // Clearing posts a receipt / supplier payment and settles invoices.
    for (const path of ["banking/accounts", "sales/receipts", "sales/invoices", "purchases/payments", "purchases/invoices", "customers", "suppliers"]) {
      revalidatePath(`/b/${businessId}/${path}`, "layout");
    }
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The cheque could not be recorded as paid.") };
  }
}

export async function bouncePdcAction(
  businessId: string,
  pdcId: string,
  bounceReason: string,
  bounceDate?: string,
): Promise<ActionResult> {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "approve");
    bouncePdc(businessId, user.id, pdcId, bounceReason, bounceDate);
    revalidateCheque(businessId, pdcId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The cheque could not be recorded as returned.") };
  }
}

export async function cancelPdcAction(businessId: string, pdcId: string): Promise<ActionResult> {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "edit");
    cancelPdc(businessId, user.id, pdcId);
    revalidateCheque(businessId, pdcId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to cancel cheque.") };
  }
}

export async function updatePdcAction(
  businessId: string,
  pdcId: string,
  input: PdcInput,
  /** Asked already: a second cheque with this number is meant. */
  sure = false,
): Promise<ActionResult<{ id?: string; sameNumber?: string }>> {
  const parsed = pdcInputSchema.safeParse(input);
  if (!parsed.success) return { error: "Check the cheque fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "edit");
    const sameNumber = sure ? null : chequeWithSameNumber(businessId, user.id, parsed.data, pdcId);
    if (sameNumber) return { sameNumber };
    updatePdc(businessId, user.id, pdcId, input);
    revalidateCheque(businessId, pdcId);
    return { id: pdcId };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to save cheque.") };
  }
}

export async function deletePdcAction(businessId: string, pdcId: string): Promise<ActionResult> {
  try {
    const { user } = await requireMutationPermission(businessId, "banking", "delete");
    deletePdc(businessId, user.id, pdcId);
    revalidateCheque(businessId);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to delete cheque.") };
  }
}
