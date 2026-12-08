import { cache } from "react";
import { and, eq } from "drizzle-orm";
import { businesses, memberships, users } from "@/core/db/system-schema";
import { getSystemDb } from "@/core/db/system";
import {
  moduleKeys,
  parseModules,
  parseCapabilities,
  hasPermission,
  getFullCapabilities,
  getAvailableActionsForModule,
  type ModuleKey,
  type ActionKey,
  type ModuleCapabilities,
} from "./module-access";

export {
  moduleKeys,
  parseModules,
  parseCapabilities,
  hasPermission,
  getFullCapabilities,
  getEmptyCapabilities,
  getAvailableActionsForModule,
  getModuleDefinition,
  getAllModuleDefinitions,
  getActionDefinition,
  STANDARD_ACTIONS,
  MODULE_DEFINITIONS,
  ACTION_DEFINITIONS,
  type ModuleKey,
  type ActionKey,
  type StandardAction,
  type ModuleDefinition,
  type ActionDefinition,
  type ModuleCapabilities,
  type ModuleCapabilitiesInput,
} from "./module-access";

/**
 * Modules the platform admin allows for a tenant. NULL/empty column = every module.
 * Settings is always allowed so an owner can still run their business.
 */
export function parseAllowedModules(value: string | null | undefined): ModuleKey[] {
  if (!value) return [...moduleKeys];
  try {
    const parsed = JSON.parse(value);
    if (!Array.isArray(parsed)) return [...moduleKeys];
    return moduleKeys.filter((m) => m === "settings" || parsed.includes(m));
  } catch {
    return [...moduleKeys];
  }
}

function restrictCapabilities(capabilities: ModuleCapabilities, allowed: readonly ModuleKey[]): ModuleCapabilities {
  const result = { ...capabilities };
  for (const mod of moduleKeys) if (!allowed.includes(mod)) result[mod] = [];
  return result;
}

/**
 * The account behind a business is its owner. When the owner is suspended the
 * whole business is treated as suspended for everyone except the platform admin,
 * and the owner's module limits apply to every member (admins included).
 */
function resolveBusinessAccount(business: typeof businesses.$inferSelect) {
  const owner = business.ownerUserId
    ? getSystemDb().select().from(users).where(eq(users.id, business.ownerUserId)).get()
    : undefined;
  const allowedModules = !owner || owner.isSuperAdmin ? [...moduleKeys] : parseAllowedModules(owner.allowedModulesJson);
  const ownerSuspended = Boolean(owner && !owner.isSuperAdmin && owner.status === "suspended");
  return {
    allowedModules,
    business: ownerSuspended && business.status === "active" ? { ...business, status: "suspended" as const } : business,
    ownerSuspended,
  };
}

export const getBusinessAccess = cache((businessId: string, userId: string) => {
  const row = getSystemDb()
    .select({ business: businesses, membership: memberships })
    .from(businesses)
    .innerJoin(
      memberships,
      and(eq(memberships.businessId, businesses.id), eq(memberships.userId, userId)),
    )
    .where(and(eq(businesses.id, businessId), eq(businesses.archived, false)))
    .get();

  const user = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
  const isSuper = Boolean(user?.isSuperAdmin);

  if (!user || (user.status === "suspended" && !isSuper)) {
    return null;
  }

  if (row) {
    const account = resolveBusinessAccount(row.business);
    const isOwner = row.business.ownerUserId === userId;
    const isAdmin = isSuper || isOwner || row.membership.role === "administrator";
    const effectiveRole = isAdmin ? ("administrator" as const) : row.membership.role;
    const capabilities = restrictCapabilities(
      isAdmin ? getFullCapabilities() : parseCapabilities(effectiveRole, row.membership.modulesJson),
      account.allowedModules,
    );
    const modules = (isAdmin ? [...moduleKeys] : parseModules(effectiveRole, row.membership.modulesJson))
      .filter((m) => account.allowedModules.includes(m));
    const requiresApproval = !isAdmin && Boolean(row.membership.requiresApproval);

    return {
      ...row,
      business: account.business,
      user,
      membership: isAdmin ? { ...row.membership, role: "administrator" as const, requiresApproval: false } : row.membership,
      isSuperAdmin: isSuper,
      isOwner,
      requiresApproval,
      modules,
      capabilities,
      allowedModules: account.allowedModules,
      ownerSuspended: account.ownerSuspended,
    };
  }

  if (isSuper) {
    const business = getSystemDb()
      .select()
      .from(businesses)
      .where(and(eq(businesses.id, businessId), eq(businesses.archived, false)))
      .get();

    if (business) {
      const account = resolveBusinessAccount(business);
      return {
        business: account.business,
        user,
        membership: {
          id: `super-admin-${userId}-${businessId}`,
          businessId,
          userId,
          role: "administrator" as const,
          modulesJson: JSON.stringify([...moduleKeys]),
          requiresApproval: false,
          createdAt: business.createdAt,
        },
        isSuperAdmin: true,
        isOwner: business.ownerUserId === userId,
        requiresApproval: false,
        modules: [...account.allowedModules],
        capabilities: restrictCapabilities(getFullCapabilities(), account.allowedModules),
        allowedModules: account.allowedModules,
        ownerSuspended: account.ownerSuspended,
      };
    }
  }

  return null;
});

/**
 * Changes to people, names and archive state are refused while a business is
 * suspended (directly, or because its owner's account is). Platform admin is exempt.
 */
export function assertBusinessWritable(access: { business: { status: string }; isSuperAdmin: boolean }) {
  if (access.business.status === "suspended" && !access.isSuperAdmin) {
    throw new Error("BUSINESS_SUSPENDED: This business is suspended. Contact your platform administrator.");
  }
}

/** Business administrator of a business that is not suspended. */
export function requireBusinessAdministratorAccess(businessId: string, userId: string) {
  const access = getBusinessAccess(businessId, userId);
  if (!access || access.membership.role !== "administrator") throw new Error("BUSINESS_ACCESS_DENIED");
  assertBusinessWritable(access);
  return access;
}

export type BusinessAccess = NonNullable<ReturnType<typeof getBusinessAccess>>;

export function canAccessModule(businessId: string, userId: string, module: ModuleKey): boolean {
  return getBusinessAccess(businessId, userId)?.modules.includes(module) ?? false;
}

export function hasModuleAccess(businessId: string, userId: string, module: ModuleKey): boolean {
  return canAccessModule(businessId, userId, module);
}

export function hasActionPermission(
  businessId: string,
  userId: string,
  module: ModuleKey,
  action: ActionKey
): boolean {
  const access = getBusinessAccess(businessId, userId);
  if (!access) return false;
  if (access.business.status === "suspended" && !access.isSuperAdmin) return false;
  if (!moduleKeys.includes(module)) return false;
  if (!access.modules.includes(module)) return false;

  const availableActions = getAvailableActionsForModule(module);
  const isValidAction =
    availableActions.includes(action) ||
    (action === "approve" && availableActions.includes("post")) ||
    (action === "post" && availableActions.includes("approve"));

  if (!isValidAction) return false;

  if (access.isSuperAdmin || access.isOwner || access.membership.role === "administrator") {
    return true;
  }
  return hasPermission(access.capabilities, module, action);
}

export function canUserPerformAction(
  businessId: string,
  userId: string,
  module: ModuleKey,
  action: ActionKey
): boolean {
  return hasActionPermission(businessId, userId, module, action);
}
