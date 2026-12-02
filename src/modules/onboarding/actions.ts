"use server";

import { revalidatePath } from "next/cache";
import { requireApiAuth } from "@/core/auth/api-auth";
import { getSetupChecklist, remindSetupLater, showSetupChecklist, skipSetup } from "./setup-checklist-service";

async function signedIn(businessId: string) {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, error } = await requireApiAuth(req, { businessId });
  if (error || !session) throw new Error("Sign in again to continue.");
  return session.user.id;
}

export async function remindSetupLaterAction(businessId: string) {
  remindSetupLater(businessId, await signedIn(businessId));
  revalidatePath(`/b/${businessId}/overview`);
}

export async function skipSetupAction(businessId: string) {
  skipSetup(businessId, await signedIn(businessId));
  revalidatePath(`/b/${businessId}/overview`);
}

export async function showSetupChecklistAction(businessId: string) {
  showSetupChecklist(businessId, await signedIn(businessId));
  revalidatePath(`/b/${businessId}/overview`);
}

export type SetupStatus =
  | { show: false }
  | {
      show: true;
      doneCount: number;
      requiredCount: number;
      steps: { key: string; title: string; description: string; path: string; done: boolean; optional?: boolean }[];
    };

/**
 * What the top-bar setup button shows. Only administrators get it, and only
 * while setup is unfinished and not put off or skipped.
 */
export async function getSetupStatusAction(businessId: string): Promise<SetupStatus> {
  const req = new Request("http://localhost/api/dummy", { method: "POST" });
  const { session, access, error } = await requireApiAuth(req, { businessId });
  if (error || !session || !access || access.membership.role !== "administrator") return { show: false };
  const checklist = getSetupChecklist(businessId, session.user.id);
  if (checklist.complete || checklist.visibility !== "visible") return { show: false };
  return { show: true, doneCount: checklist.doneCount, requiredCount: checklist.requiredCount, steps: checklist.steps };
}
