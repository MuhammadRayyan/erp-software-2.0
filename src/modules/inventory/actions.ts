"use server";

import { openSaved } from "@/lib/open-saved";
import { recordNotice } from "@/lib/saved-notice";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import { inventoryItemInputSchema } from "./inventory-item-input";
import { saveInventoryItem, setInventoryItemsActive } from "./inventory-item-service";
import { inventoryLocationInputSchema } from "./inventory-location-input";
import { deleteInventoryLocation, saveInventoryLocation, setInventoryLocationsActive } from "./inventory-location-service";
import { actionFieldErrors } from "@/lib/action-result";
import type { BatchActionResult } from "@/modules/shared/batch";
import { inventoryErrorMessage } from "./inventory-error";

export type InventoryActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

export async function saveInventoryItemAction(businessId: string, itemId: string | null, input: unknown): Promise<InventoryActionResult> {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "inventory", itemId, "draft");
    const parsed = inventoryItemInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the item fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    id = saveInventoryItem(businessId, user.id, parsed.data, itemId ?? undefined);
  } catch (error) { return { error: inventoryErrorMessage(error, "The inventory item could not be saved."), fieldErrors: actionFieldErrors(error) }; }
  revalidatePath(`/b/${businessId}/inventory/items`);
  revalidatePath(`/b/${businessId}/inventory/adjustments`);
  if (itemId) revalidatePath(`/b/${businessId}/inventory/items/${itemId}`);
  revalidatePath(`/b/${businessId}/inventory/items/${id}`);
  return openSaved(businessId, { path: `/b/${businessId}/inventory/items/${id}`, notice: recordNotice("Item", !itemId), created: !itemId && `item:${id}` });
}

export async function setInventoryItemsActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "inventory", "edit");
  const result = setInventoryItemsActive(businessId, user.id, ids, active);
  revalidatePath(`/b/${businessId}/inventory/items`);
  return result;
}

export async function setInventoryLocationsActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "inventory", "edit");
  const result = setInventoryLocationsActive(businessId, user.id, ids, active);
  revalidatePath(`/b/${businessId}`, "layout");
  return result;
}

export async function saveInventoryLocationAction(businessId: string, locationId: string | null, input: unknown): Promise<InventoryActionResult> {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "inventory", locationId, "draft");
    const parsed = inventoryLocationInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the location fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    id = saveInventoryLocation(businessId, user.id, parsed.data, locationId ?? undefined);
  } catch (error) { return { error: inventoryErrorMessage(error, "The inventory location could not be saved.") }; }
  // A second location makes Location show on every stock page.
  revalidatePath(`/b/${businessId}`, "layout");
  return openSaved(businessId, { path: `/b/${businessId}/inventory/locations/${id}`, notice: recordNotice("Location", !locationId), created: !locationId });
}

export async function deleteInventoryLocationAction(businessId: string, locationId: string): Promise<InventoryActionResult> {
  try {
    const { user } = await requirePermission(businessId, "inventory", "delete");
    deleteInventoryLocation(businessId, user.id, locationId);
  } catch (error) { return { error: inventoryErrorMessage(error, "The inventory location could not be deleted.") }; }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}
