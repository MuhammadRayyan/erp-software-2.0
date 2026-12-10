"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/lib/action-result";
import { discardBillScan, setBillReadingEnabled } from "./bill-scan-service";

export async function discardBillScanAction(businessId: string, scanId: string): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "purchases", "create");
    discardBillScan(businessId, user.id, scanId);
  } catch (error) {
    return { error: actionErrorMessage(error, "The uploaded bill couldn't be discarded.") };
  }
  redirect(`/b/${businessId}/purchases/invoices`);
}

export async function setBillReadingEnabledAction(businessId: string, enabled: boolean): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    setBillReadingEnabled(businessId, user.id, enabled);
  } catch (error) {
    return { error: actionErrorMessage(error, "The setting couldn't be saved.") };
  }
  revalidatePath(`/b/${businessId}/settings/form-defaults`);
  revalidatePath(`/b/${businessId}/purchases/invoices`);
  return {};
}
