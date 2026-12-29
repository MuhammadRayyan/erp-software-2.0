"use server";

import { openSaved } from "@/lib/open-saved";
import { CHANGES_SAVED, recordNotice } from "@/lib/saved-notice";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { createCustomer, updateCustomer } from "./customer-service";
import { customerInputSchema } from "./customer-input";
import { setCustomersActive } from "./customer-service";
import type { BatchActionResult } from "@/modules/shared/batch";

export type CustomerActionResult = { error?: string; fieldErrors?: Record<string, string[]> };

// Custom field values arrive as definitionId → raw string ("true"/"false" for
// checkboxes, typed strings otherwise). Shape is validated loosely here; the
// custom field service validates each value against its definition.
const customFieldValuesSchema = z.record(z.string(), z.string()).optional();

export async function createCustomerAction(
  businessId: string,
  input: unknown,
  customFieldValues?: unknown,
): Promise<CustomerActionResult> {
  let customerId: string;
  try {
    const { user } = await requirePermission(businessId, "sales", "create");
    const parsed = customerInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the highlighted fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const parsedCustomFields = customFieldValuesSchema.safeParse(customFieldValues);
    if (!parsedCustomFields.success) return { error: "Check the highlighted fields." };
    customerId = createCustomer(businessId, user.id, parsed.data, parsedCustomFields.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "The customer could not be saved. Your entries are still here.") };
  }
  revalidatePath(`/b/${businessId}/customers`);
  revalidatePath(`/b/${businessId}/customers/${customerId}`);
  return openSaved(businessId, { path: `/b/${businessId}/customers/${customerId}`, notice: recordNotice("Customer", true), created: `customer:${customerId}` });
}

export async function updateCustomerAction(
  businessId: string,
  customerId: string,
  input: unknown,
  customFieldValues?: unknown,
): Promise<CustomerActionResult> {
  try {
    const { user } = await requirePermission(businessId, "sales", "edit");
    const parsed = customerInputSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the highlighted fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    const parsedCustomFields = customFieldValuesSchema.safeParse(customFieldValues);
    if (!parsedCustomFields.success) return { error: "Check the highlighted fields." };
    updateCustomer(businessId, user.id, customerId, parsed.data, parsedCustomFields.data);
  } catch (error) {
    return { error: actionErrorMessage(error, "The customer could not be updated. Your entries are still here.") };
  }
  revalidatePath(`/b/${businessId}/customers`);
  revalidatePath(`/b/${businessId}/customers/${customerId}`);
  return openSaved(businessId, { path: `/b/${businessId}/customers/${customerId}`, notice: CHANGES_SAVED });
}

export async function batchSetCustomersActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "sales", "edit");
  const result = setCustomersActive(businessId, user.id, ids, active);
  revalidatePath(`/b/${businessId}/customers`);
  return result;
}
