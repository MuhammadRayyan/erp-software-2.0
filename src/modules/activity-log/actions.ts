"use server";

import { requireUser } from "@/core/auth/session";
import { runActivityLogCleanup } from "./activity-log-service";

export async function runActivityLogCleanupAction(businessId: string, olderThanDays: number) {
  const user = await requireUser();
  return runActivityLogCleanup(businessId, user.id, olderThanDays);
}
