"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import {
  deleteCustomReportView,
  saveCustomReportView,
  type SavedReportInput,
  type SavedReportRecord,
} from "./saved-report-service";

export async function saveCustomReportViewAction(
  businessId: string,
  input: SavedReportInput,
  existingId?: string,
): Promise<{ data?: SavedReportRecord; error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "any-report", "view");
    const saved = saveCustomReportView(businessId, user.id, input, existingId);
    revalidatePath(`/b/${businessId}/reports`);
    return { data: saved };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not save report view.") };
  }
}

export async function deleteCustomReportViewAction(
  businessId: string,
  id: string,
): Promise<{ error?: string }> {
  try {
    const { user } = await requirePermission(businessId, "any-report", "view");
    deleteCustomReportView(businessId, user.id, id);
    revalidatePath(`/b/${businessId}/reports`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not delete report view.") };
  }
}
