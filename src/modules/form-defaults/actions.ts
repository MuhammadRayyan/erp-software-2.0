"use server";

import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { saveSideDefaults } from "./side-defaults-service";
import { setOptionalFieldsAsTickBoxes } from "./optional-fields-service";
import { defaultsInputSchema } from "./form-defaults-input";

export async function saveDefaultsAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = defaultsInputSchema.safeParse(input);
    if (!parsed.success) return zodActionError(parsed.error);
    for (const side of ["sales", "purchases"] as const) if (parsed.data[side]) saveSideDefaults(businessId, user.id, side, parsed.data[side]);
    revalidatePath(`/b/${businessId}/settings/form-defaults`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The defaults could not be saved.") };
  }
}

/** Settings → Defaults: optional fields as tick boxes, or always shown. */
export async function setOptionalFieldsAsTickBoxesAction(businessId: string, enabled: boolean): Promise<{ error?: string }> {
  if (typeof enabled !== "boolean") return { error: "The setting couldn't be saved." };
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    setOptionalFieldsAsTickBoxes(businessId, user.id, enabled);
  } catch (error) {
    return { error: actionErrorMessage(error, "The setting couldn't be saved.") };
  }
  // Every form reads it from the business layout.
  revalidatePath(`/b/${businessId}`, "layout");
  return {};
}
