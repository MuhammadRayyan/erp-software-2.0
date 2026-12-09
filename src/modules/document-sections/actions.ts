"use server";

import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { z } from "zod";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { runBatch, type BatchActionResult } from "@/modules/shared/batch";
import {
  createTermsSectionSetting,
  deleteTermsSectionSetting,
  moveTermsSectionSetting,
  setTermsSectionSettingActive,
  termsSectionSettingInputSchema,
  updateTermsSectionSetting,
  type TermsSectionSettingInput,
} from "./terms-settings-service";

type Result = ActionResult;

const sectionIdSchema = z.string().trim().min(1, "Choose a section.");
const moveInputSchema = z.object({ id: sectionIdSchema, direction: z.enum(["up", "down"]) });

const settingsPath = (businessId: string) => `/b/${businessId}/settings/form-defaults`;

export async function saveTermsSectionSettingAction(businessId: string, id: string | null, input: TermsSectionSettingInput): Promise<Result> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const sectionId = id === null ? null : sectionIdSchema.safeParse(id);
    if (sectionId && !sectionId.success) return zodActionError(sectionId.error);
    const parsed = termsSectionSettingInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    // The service parses again (it sanitizes the rich text); the action only rejects bad input early.
    if (sectionId) updateTermsSectionSetting(businessId, user.id, sectionId.data, input);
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
    const parsed = moveInputSchema.safeParse({ id, direction });
    if (!parsed.success) return zodActionError(parsed.error);
    moveTermsSectionSetting(businessId, user.id, parsed.data.id, parsed.data.direction);
    revalidatePath(settingsPath(businessId));
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The section could not be moved.") };
  }
}

export async function deleteTermsSectionSettingAction(businessId: string, id: string): Promise<Result> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const sectionId = sectionIdSchema.safeParse(id);
    if (!sectionId.success) return zodActionError(sectionId.error);
    deleteTermsSectionSetting(businessId, user.id, sectionId.data);
    revalidatePath(settingsPath(businessId));
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The section could not be deleted.") };
  }
}
