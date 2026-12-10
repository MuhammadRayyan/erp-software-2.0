import { eq } from "drizzle-orm";
import { getSystemDb } from "@/core/db/system";
import { businesses, users } from "@/core/db/system-schema";
import { resolveAccountState, UNRESTRICTED_ACCOUNT, type AccountState } from "@/core/admin/plans";

/**
 * The plan state of the account behind a business: its owner's user row.
 * Platform admins and businesses without an owner are never restricted.
 * Expiry is evaluated on every read against the clock, so no job has to flip
 * a status when a trial ends.
 */
export function accountStateForUser(
  user: Pick<typeof users.$inferSelect, "isSuperAdmin" | "planKey" | "accountStatus" | "trialEndsAt"> | null | undefined,
  now: number | Date = Date.now(),
): AccountState {
  if (!user || user.isSuperAdmin) return UNRESTRICTED_ACCOUNT;
  return resolveAccountState(user, now);
}

export function accountStateForOwnerId(ownerUserId: string | null | undefined, now: number | Date = Date.now()): AccountState {
  if (!ownerUserId) return UNRESTRICTED_ACCOUNT;
  const owner = getSystemDb()
    .select({ isSuperAdmin: users.isSuperAdmin, planKey: users.planKey, accountStatus: users.accountStatus, trialEndsAt: users.trialEndsAt })
    .from(users)
    .where(eq(users.id, ownerUserId))
    .get();
  return accountStateForUser(owner, now);
}

export function accountStateForBusiness(businessId: string, now: number | Date = Date.now()): AccountState {
  const business = getSystemDb().select({ ownerUserId: businesses.ownerUserId }).from(businesses).where(eq(businesses.id, businessId)).get();
  return accountStateForOwnerId(business?.ownerUserId ?? null, now);
}

/** Trial accounts' PDFs carry a "TRIAL" watermark (also once the trial has ended). */
export function isTrialBusiness(businessId: string): boolean {
  return accountStateForBusiness(businessId).isTrial;
}
