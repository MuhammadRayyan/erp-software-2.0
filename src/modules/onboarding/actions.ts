"use server";

import { z } from "zod";
import { revalidatePath } from "next/cache";
import { requireActionAuth } from "@/core/auth/api-auth";
import { requirePermission } from "@/core/permissions/require-module";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { businessBasicsSchema } from "./business-basics-input";
import { saveBusinessBasics } from "./business-basics-service";
import { hideGetStarted, showGetStarted } from "./setup-checklist-service";

async function signedIn(businessId: string) {
  const { session, error } = await requireActionAuth({ businessId });
  if (error || !session) throw new Error("Sign in again to continue.");
  return session.user.id;
}

export async function hideGetStartedAction(businessId: string) {
  hideGetStarted(businessId, await signedIn(businessId));
  revalidatePath(`/b/${businessId}/overview`);
}

export async function showGetStartedAction(businessId: string) {
  showGetStarted(businessId, await signedIn(businessId));
  revalidatePath(`/b/${businessId}/overview`);
}

export async function saveBusinessBasicsAction(businessId: string, input: unknown): Promise<ActionResult> {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    const parsed = businessBasicsSchema.safeParse(input);
    if (!parsed.success) return { error: "Check the marked fields.", fieldErrors: z.flattenError(parsed.error).fieldErrors };
    // Only administrators: the services it writes with check it.
    saveBusinessBasics(businessId, user.id, parsed.data);
    revalidatePath(`/b/${businessId}`, "layout");
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "The details could not be saved.") };
  }
}
