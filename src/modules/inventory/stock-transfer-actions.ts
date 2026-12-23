"use server";

import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import type { ActionResult } from "@/lib/action-result";
import { inventoryErrorMessage } from "./inventory-error";
import { stockTransferInputSchema } from "./stock-transfer-input";
import { createStockTransfer, deleteStockTransfer } from "./stock-transfer-service";

export async function createStockTransferAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requireSavePermission(businessId, "inventory", null, "post");
    const parsed = stockTransferInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the transfer fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    createStockTransfer(businessId, user.id, parsed.data);
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The stock could not be transferred.") };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}

export async function deleteStockTransferAction(businessId: string, transferId: string): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "inventory", "delete");
    deleteStockTransfer(businessId, user.id, transferId);
  } catch (error) {
    return { error: inventoryErrorMessage(error, "The transfer could not be deleted.") };
  }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}
