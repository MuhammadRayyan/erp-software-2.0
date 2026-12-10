"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { supplierInputSchema } from "./supplier-input";
import { createSupplier, updateSupplier } from "./supplier-service";
import { setSuppliersActive } from "./supplier-service";
import type { BatchActionResult } from "@/modules/shared/batch";

export type SupplierActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

// Custom field values arrive as definitionId → raw string ("true"/"false" for
// checkboxes, typed strings otherwise). Shape is validated loosely here; the
// custom field service validates each value against its definition.
const customFieldValuesSchema = z.record(z.string(), z.string()).optional();

export async function createSupplierAction(
  businessId: string,
  input: unknown,
  customFieldValues?: unknown,
): Promise<SupplierActionResult> {
  let supplierId: string;
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    const parsed = supplierInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the supplier fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const parsedCustomFields = customFieldValuesSchema.safeParse(customFieldValues);
    if (!parsedCustomFields.success) return { error: "Check the supplier fields." };
    supplierId = createSupplier(businessId, user.id, parsed.data, parsedCustomFields.data);
  } catch (error) { return { error: actionErrorMessage(error, "The supplier could not be created.") }; }
  revalidatePath(`/b/${businessId}/suppliers`);
  revalidatePath(`/b/${businessId}/suppliers/${supplierId}`);
  redirect(`/b/${businessId}/suppliers/${supplierId}?notice=Supplier created`);
}

export async function updateSupplierAction(
  businessId: string,
  supplierId: string,
  input: unknown,
  customFieldValues?: unknown,
): Promise<SupplierActionResult> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "edit");
    const parsed = supplierInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the supplier fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const parsedCustomFields = customFieldValuesSchema.safeParse(customFieldValues);
    if (!parsedCustomFields.success) return { error: "Check the supplier fields." };
    updateSupplier(businessId, user.id, supplierId, parsed.data, parsedCustomFields.data);
  } catch (error) { return { error: actionErrorMessage(error, "The supplier could not be updated.") }; }
  revalidatePath(`/b/${businessId}/suppliers`);
  revalidatePath(`/b/${businessId}/suppliers/${supplierId}`);
  redirect(`/b/${businessId}/suppliers/${supplierId}?notice=Supplier updated`);
}

export async function batchSetSuppliersActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "purchases", "edit");
  const result = setSuppliersActive(businessId, user.id, ids, active);
  revalidatePath(`/b/${businessId}/suppliers`);
  return result;
}
