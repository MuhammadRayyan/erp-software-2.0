"use server";

import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { saveFormDefaults, type FormDefaultValues } from "./form-defaults-service";
import { setOptionalFieldsAsTickBoxes } from "./optional-fields-service";
import { formDefaultValuesSchema, formTypeSchema } from "./form-defaults-input";

export async function saveFormDefaultsAction(
  businessId: string,
  formType: string,
  values: FormDefaultValues,
): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const type = formTypeSchema.safeParse(formType);
    if (!type.success) return zodActionError(type.error);
    const parsed = formDefaultValuesSchema.safeParse(values);
    if (!parsed.success) return zodActionError(parsed.error);
    saveFormDefaults(businessId, user.id, type.data, parsed.data);
    revalidatePath(`/b/${businessId}/settings/form-defaults/${type.data}`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to save form defaults.") };
  }
}

/** Settings → Document defaults → Form defaults: optional fields as tick boxes, or always shown. */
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
