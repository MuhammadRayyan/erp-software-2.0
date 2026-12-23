"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission, requireSavePermission } from "@/core/permissions/require-module";
import { inventoryItemInputSchema } from "./inventory-item-input";
import { saveInventoryItem } from "./inventory-item-service";
import { inventoryLocationInputSchema } from "./inventory-location-input";
import { deleteInventoryLocation, saveInventoryLocation } from "./inventory-location-service";
import { inventoryErrorMessage } from "./inventory-error";

export type InventoryActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

export async function saveInventoryItemAction(businessId: string, itemId: string | null, input: unknown): Promise<InventoryActionResult> {
  let id: string;
  try {
    const { user } = await requireSavePermission(businessId, "inventory", itemId, "draft");
    const parsed = inventoryItemInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the item fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    id = saveInventoryItem(businessId, user.id, parsed.data, itemId ?? undefined);
  } catch (error) { return { error: inventoryErrorMessage(error, "The inventory item could not be saved.") }; }
  revalidatePath(`/b/${businessId}/inventory/items`);
  revalidatePath(`/b/${businessId}/inventory/adjustments`);
  if (itemId) revalidatePath(`/b/${businessId}/inventory/items/${itemId}`);
  revalidatePath(`/b/${businessId}/inventory/items/${id}`);
  redirect(`/b/${businessId}/inventory/items/${id}?notice=${itemId ? "Item updated" : "Item created"}`);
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
  redirect(`/b/${businessId}/inventory/locations/${id}?notice=${locationId ? "Location updated" : "Location created"}`);
}

export async function deleteInventoryLocationAction(businessId: string, locationId: string): Promise<InventoryActionResult> {
  try {
    const { user } = await requirePermission(businessId, "inventory", "delete");
    deleteInventoryLocation(businessId, user.id, locationId);
  } catch (error) { return { error: inventoryErrorMessage(error, "The inventory location could not be deleted.") }; }
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}
