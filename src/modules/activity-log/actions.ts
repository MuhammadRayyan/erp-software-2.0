"use server";

import { requireUser } from "@/core/auth/session";
import { runActivityLogCleanup, updateActivityLogSettings } from "./activity-log-service";

export async function updateActivityLogSettingsAction(
  businessId: string,
  input: { retentionEnabled: boolean; retentionDays: number },
) {
  const user = await requireUser();
  return updateActivityLogSettings(businessId, user.id, input);
}

export async function runActivityLogCleanupAction(
  businessId: string,
  overrideDays?: number,
) {
  const user = await requireUser();
  return runActivityLogCleanup(businessId, user.id, overrideDays);
}
