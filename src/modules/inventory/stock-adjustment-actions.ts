"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSavePermission, requirePermission } from "@/core/permissions/require-module";
import { stockAdjustmentInputSchema } from "./stock-adjustment-input";
import { deleteStockAdjustment, saveStockAdjustment, voidStockAdjustment, type InventoryDocumentIntent } from "./stock-adjustment-service";
import { inventoryErrorMessage } from "./inventory-error";

export async function saveStockAdjustmentAction(
  businessId: string,
  adjustmentId: string | null,
  input: unknown,
  intent: InventoryDocumentIntent
) {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "inventory", adjustmentId, intent);
    const parsed = stockAdjustmentInputSchema.safeParse(input);
    if (!parsed.success) {
      return { error: "Check the stock adjustment fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    }
    id = saveStockAdjustment(businessId, user.id, parsed.data, intent, adjustmentId ?? undefined);
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock adjustment could not be saved.") };
  }
  revalidatePath(`/b/${businessId}/inventory/adjustments`);
  if (adjustmentId) revalidatePath(`/b/${businessId}/inventory/adjustments/${adjustmentId}`);
  revalidatePath(`/b/${businessId}/inventory/adjustments/${id}`);
  redirect(`/b/${businessId}/inventory/adjustments/${id}?notice=${intent === "post" ? "Stock adjustment posted" : "Draft saved"}`);
}

export async function voidStockAdjustmentAction(businessId: string, adjustmentId: string) {
  try {
    const { user } = await requirePermission(businessId, "inventory", "delete");
    voidStockAdjustment(businessId, user.id, adjustmentId);
    revalidatePath(`/b/${businessId}/inventory/adjustments`);
    revalidatePath(`/b/${businessId}/inventory/adjustments/${adjustmentId}`);
    return {};
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock adjustment could not be voided.") };
  }
}

export async function deleteStockAdjustmentAction(businessId: string, adjustmentId: string) {
  try {
    const { user } = await requirePermission(businessId, "inventory", "delete");
    deleteStockAdjustment(businessId, user.id, adjustmentId);
    revalidatePath(`/b/${businessId}/inventory/adjustments`);
    return {};
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock adjustment could not be deleted.") };
  }
}
