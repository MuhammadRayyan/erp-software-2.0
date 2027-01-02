"use server";

import { openSaved } from "@/lib/open-saved";
import { documentNotice } from "@/lib/saved-notice";
import { recordStatus } from "@/modules/documents/engine/document-action-helpers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requireSavePermission, requirePermission, requireDeleteDraftPermission } from "@/core/permissions/require-module";
import { stockAdjustmentInputSchema } from "./stock-adjustment-input";
import { deleteStockAdjustment, postDraftStockAdjustment, saveStockAdjustment, voidStockAdjustment, type InventoryDocumentIntent } from "./stock-adjustment-service";
import { inventoryErrorMessage } from "./inventory-error";

export async function saveStockAdjustmentAction(
  businessId: string,
  adjustmentId: string | null,
  input: unknown,
  intent: InventoryDocumentIntent
) {
  let id: string;
  let before: string | undefined;
  try {
    const { user } = await requireSavePermission(businessId, "inventory", adjustmentId, intent);
    const parsed = stockAdjustmentInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the stock adjustment fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    }
    before = recordStatus(businessId, user.id, "stock_adjustments", adjustmentId);
    id = saveStockAdjustment(businessId, user.id, parsed.data, intent, adjustmentId ?? undefined);
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock adjustment could not be saved.") };
  }
  revalidatePath(`/b/${businessId}/inventory/adjustments`);
  if (adjustmentId) revalidatePath(`/b/${businessId}/inventory/adjustments/${adjustmentId}`);
  revalidatePath(`/b/${businessId}/inventory/adjustments/${id}`);
  return openSaved(businessId, { path: `/b/${businessId}/inventory/adjustments/${id}`, notice: documentNotice("Stock adjustment", before, intent === "post" ? "posted" : "draft"), created: !adjustmentId });
}

/** Posts a draft from its page or its list. */
export async function postStockAdjustmentAction(businessId: string, adjustmentId: string) {
  try {
    const { user } = await requirePermission(businessId, "inventory", "post");
    postDraftStockAdjustment(businessId, user.id, adjustmentId);
    revalidatePath(`/b/${businessId}/inventory/adjustments`);
    revalidatePath(`/b/${businessId}/inventory/adjustments/${adjustmentId}`);
    return {};
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock adjustment could not be posted.") };
  }
}

export async function voidStockAdjustmentAction(businessId: string, adjustmentId: string, day?: string) {
  try {
    const { user } = await requirePermission(businessId, "inventory", "delete");
    voidStockAdjustment(businessId, user.id, adjustmentId, { day });
    revalidatePath(`/b/${businessId}/inventory/adjustments`);
    revalidatePath(`/b/${businessId}/inventory/adjustments/${adjustmentId}`);
    return {};
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock adjustment could not be cancelled.") };
  }
}

export async function deleteStockAdjustmentAction(businessId: string, adjustmentId: string) {
  try {
    const { user } = await requireDeleteDraftPermission(businessId, "inventory", adjustmentId);
    deleteStockAdjustment(businessId, user.id, adjustmentId);
    revalidatePath(`/b/${businessId}/inventory/adjustments`);
    return {};
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock adjustment could not be deleted.") };
  }
}
