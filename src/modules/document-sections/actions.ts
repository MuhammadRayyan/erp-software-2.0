"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage } from "@/modules/documents/engine/document-action-helpers";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import {
  createTermsSectionSetting,
  deleteTermsSectionSetting,
  moveTermsSectionSetting,
  setTermsSectionSettingActive,
  updateTermsSectionSetting,
  type TermsSectionSettingInput,
} from "./terms-settings-service";

type Result = { error?: string };

const settingsPath = (businessId: string) => `/b/${businessId}/settings/form-defaults`;

export async function saveTermsSectionSettingAction(businessId: string, id: string | null, input: TermsSectionSettingInput): Promise<Result> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    if (id) updateTermsSectionSetting(businessId, user.id, id, input);
    else createTermsSectionSetting(businessId, user.id, input);
    revalidatePath(settingsPath(businessId));
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The section could not be saved.") };
  }
}

export async function batchSetTermsSectionSettingsActiveAction(businessId: string, ids: string[], active: boolean): Promise<BatchActionResult> {
  const { user } = await requirePermission(businessId, "settings", "edit");
  const result = runBatch(ids, (id) => setTermsSectionSettingActive(businessId, user.id, id, active));
  revalidatePath(settingsPath(businessId));
  return result;
}

export async function moveTermsSectionSettingAction(businessId: string, id: string, direction: "up" | "down"): Promise<Result> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    moveTermsSectionSetting(businessId, user.id, id, direction);
    revalidatePath(settingsPath(businessId));
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The section could not be moved.") };
  }
}

export async function deleteTermsSectionSettingAction(businessId: string, id: string): Promise<Result> {
  try {
    const { user } = await requirePermission(businessId, "settings", "delete");
    deleteTermsSectionSetting(businessId, user.id, id);
    revalidatePath(settingsPath(businessId));
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The section could not be deleted.") };
  }
}
