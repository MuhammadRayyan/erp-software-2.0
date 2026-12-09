"use server";

import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";
import { revalidatePath } from "next/cache";
import { requirePermission } from "@/core/permissions/require-module";
import { saveFormDefaults, type FormDefaultValues } from "./form-defaults-service";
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
