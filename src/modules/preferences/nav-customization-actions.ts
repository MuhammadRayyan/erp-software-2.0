"use server";

import { revalidatePath } from "next/cache";
import { getCurrentSession } from "@/core/auth/session";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import type { NavCustomization } from "@/components/app-shell/nav-customization";
import { saveNavCustomization } from "@/modules/preferences/nav-customization-service";

/** Persist a business's sidebar setup (hidden items, order, own groups) and revalidate the workspace layout. */
export async function saveNavCustomizationAction(
  businessId: string,
  input: NavCustomization,
): Promise<ActionResult<{ saved: NavCustomization }>> {
  const session = await getCurrentSession();
  if (!session) return { error: "Unauthorized" };

  try {
    const saved = saveNavCustomization(businessId, session.user.id, input);
    revalidatePath(`/b/${businessId}`, "layout");
    revalidatePath(`/b/${businessId}/modules`, "page");
    revalidatePath(`/b/${businessId}/settings/customize`, "page");
    return { saved };
  } catch (error) {
    return { error: actionErrorMessage(error, "The menu could not be saved.") };
  }
}
