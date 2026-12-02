"use server";

import { revalidatePath } from "next/cache";
import { requireApiAuth } from "@/core/auth/api-auth";
import { remindSetupLater, showSetupChecklist, skipSetup } from "./setup-checklist-service";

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
