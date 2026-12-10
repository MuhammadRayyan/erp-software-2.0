"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireSavePermission } from "@/core/permissions/require-module";
import { inventoryItemInputSchema } from "./inventory-item-input";
import { saveInventoryItem } from "./inventory-item-service";
import { inventoryLocationInputSchema } from "./inventory-location-input";
import { saveInventoryLocation } from "./inventory-location-service";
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
  revalidatePath(`/b/${businessId}/inventory/locations`);
  if (locationId) revalidatePath(`/b/${businessId}/inventory/locations/${locationId}`);
  revalidatePath(`/b/${businessId}/inventory/locations/${id}`);
  redirect(`/b/${businessId}/inventory/locations/${id}?notice=${locationId ? "Location updated" : "Location created"}`);
}
