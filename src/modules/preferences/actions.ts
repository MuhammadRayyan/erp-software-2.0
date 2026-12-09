"use server";

import { revalidatePath } from "next/cache";
import { getCurrentSession } from "@/core/auth/session";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { clearPreferences } from "@/modules/preferences/preference-service";

/**
 * Wipes every per-account preference for the calling user on the given
 * business. Intended for the "Reset to defaults" affordance on the
 * preferences settings page.
 */
export async function resetBusinessPreferences(businessId: string): Promise<ActionResult<{ deleted: number }>> {
  const session = await getCurrentSession();
  if (!session) return { error: "Unauthorized" };

  try {
    const deleted = clearPreferences(businessId, session.user.id);
    revalidatePath(`/b/${businessId}/settings/profile`, "page");
    return { deleted };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to reset preferences.") };
  }
}
