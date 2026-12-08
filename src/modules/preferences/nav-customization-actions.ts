"use server";

import { revalidatePath } from "next/cache";
import { getCurrentSession } from "@/core/auth/session";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { saveHiddenNavPaths } from "@/modules/preferences/nav-customization-service";

/** Persist visible/hidden sidebar modules for a business and revalidate the workspace layout. */
export async function saveNavCustomizationAction(
  businessId: string,
  hiddenPaths: string[],
): Promise<ActionResult<{ hiddenPaths: string[] }>> {
  const session = await getCurrentSession();
  if (!session) return { error: "Unauthorized" };

  try {
    const saved = saveHiddenNavPaths(businessId, session.user.id, hiddenPaths);
    revalidatePath(`/b/${businessId}`, "layout");
    revalidatePath(`/b/${businessId}/modules`, "page");
    revalidatePath(`/b/${businessId}/settings/customize`, "page");
    return { hiddenPaths: saved };
  } catch (error) {
    return { error: actionErrorMessage(error, "Failed to save module visibility.") };
  }
}
