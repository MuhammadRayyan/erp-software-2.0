import { eq } from "drizzle-orm";
import { getSystemDb } from "@/core/db/system";
import { businesses, users } from "@/core/db/system-schema";
import { parseAllowedModules } from "@/core/permissions/permissions";

/**
 * Whether the account that owns the business keeps the e-invoicing module (the
 * platform admin can switch it off in the owner's allowed modules), for
 * background work that has no signed-in user. A platform admin's own
 * businesses and businesses without an owner count as on, as in
 * `getBusinessAccess`. Read fresh on every call: switching the module back on
 * takes effect at the next pass.
 */
export function eInvoicingAllowedForAccount(businessId: string): boolean {
  const row = getSystemDb()
    .select({ ownerId: users.id, isSuperAdmin: users.isSuperAdmin, allowedModulesJson: users.allowedModulesJson })
    .from(businesses)
    .leftJoin(users, eq(users.id, businesses.ownerUserId))
    .where(eq(businesses.id, businessId))
    .get();
  if (!row?.ownerId || row.isSuperAdmin) return true;
  return parseAllowedModules(row.allowedModulesJson).includes("einvoicing");
}
