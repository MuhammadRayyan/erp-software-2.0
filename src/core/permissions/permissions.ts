import { cache } from "react";
import { and, eq, ne } from "drizzle-orm";
import { businesses, memberships, users } from "@/core/db/system-schema";
import { getSystemDb } from "@/core/db/system";
import { memoLookup } from "@/core/db/lookup-memo";
import { accountReadOnlyMessage, READ_ONLY_ACTIONS, type AccountState } from "@/core/admin/plans";
import { accountStateForOwnerId, accountStateForUser } from "./account-state";
import { ACCOUNT_FEATURE_OFF_MESSAGE, allAccountFeatures, resolveAccountFeatures, type AccountFeatureKey } from "./account-features";
import {
  moduleKeys,
  parseModules,
  parseCapabilities,
  hasPermission,
  getFullCapabilities,
  getAvailableActionsForModule,
  scopeModules,
  type PermissionScope,
  type ModuleKey,
  type ActionKey,
  type ModuleCapabilities,
} from "./module-access";

export {
  moduleKeys,
  parseModules,
  parseCapabilities,
  type PermissionScope,
  type ModuleKey,
  type ActionKey,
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

/**
 * Whether the account's plan (its allowed modules) leaves out every module in
 * `module` — one key, or several joined by commas as the forbidden page gets
 * them — so the refusal is the plan's, not the person's role.
 */
export function isExcludedByPlan(module: string | undefined, allowedModules: readonly ModuleKey[]): boolean {
  const keys = (module ?? "").split(",").filter(Boolean);
  return keys.length > 0 && keys.flatMap((key) => scopeModules(key as PermissionScope)).every((key) => moduleKeys.includes(key as ModuleKey) && !allowedModules.includes(key as ModuleKey));
}

function restrictCapabilities(capabilities: ModuleCapabilities, allowed: readonly ModuleKey[], readOnly = false): ModuleCapabilities {
  const result = { ...capabilities };
  for (const mod of moduleKeys) {
    if (!allowed.includes(mod)) result[mod] = [];
    // A read-only account keeps reading and downloading, nothing else.
    else if (readOnly) result[mod] = result[mod].filter((action) => READ_ONLY_ACTIONS.includes(action));
  }
  return result;
}

/**
 * The account behind a business is its owner. When the owner is suspended the
 * whole business is treated as suspended for everyone except the platform admin,
 * and the owner's module limits apply to every member (admins included).
 * The owner's plan state (system v12) also applies to every member: an ended
 * trial or a read-only account makes the business read-only for everyone but
 * the platform admin (see `access.readOnly`).
 */
function resolveBusinessAccount(business: typeof businesses.$inferSelect) {
  const owner = business.ownerUserId
    ? getSystemDb().select().from(users).where(eq(users.id, business.ownerUserId)).get()
    : undefined;
  const allowedModules = !owner || owner.isSuperAdmin ? [...moduleKeys] : parseAllowedModules(owner.allowedModulesJson);
  const ownerSuspended = Boolean(owner && !owner.isSuperAdmin && owner.status === "suspended");
  // Features follow the account like modules do (system v13).
  const features = !owner || owner.isSuperAdmin ? allAccountFeatures() : resolveAccountFeatures(owner.accountFeaturesJson, allowedModules);
  return {
    allowedModules,
    features,
    business: ownerSuspended && business.status === "active" ? { ...business, status: "suspended" as const } : business,
    ownerSuspended,
    account: accountStateForUser(owner),
  };
}

export const getBusinessAccess = memoLookup("access", cache((businessId: string, userId: string) => {
  const row = getSystemDb()
    .select({ business: businesses, membership: memberships })
    .from(businesses)
    .innerJoin(
      memberships,
      and(eq(memberships.businessId, businesses.id), eq(memberships.userId, userId)),
    )
    .where(and(eq(businesses.id, businessId), eq(businesses.archived, false), ne(businesses.status, "trash")))
    .get();

  const user = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
  const isSuper = Boolean(user?.isSuperAdmin);

  if (!user || (user.status === "suspended" && !isSuper)) {
    return null;
  }

  // A business administrator suspended this person here: no access at all
  // (the platform admin is never locked out of a business).
  if (row && row.membership.status === "suspended" && !isSuper) {
    return null;
  }

  if (row) {
    const account = resolveBusinessAccount(row.business);
    const isOwner = row.business.ownerUserId === userId;
    const isAdmin = isSuper || isOwner || row.membership.role === "administrator";
    const effectiveRole = isAdmin ? ("administrator" as const) : row.membership.role;
    const readOnly = account.account.readOnly && !isSuper;
    const capabilities = restrictCapabilities(
      isAdmin ? getFullCapabilities() : parseCapabilities(effectiveRole, row.membership.modulesJson),
      account.allowedModules,
      readOnly,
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
      features: account.features,
      ownerSuspended: account.ownerSuspended,
      account: account.account,
      readOnly,
    };
  }

  if (isSuper) {
    const business = getSystemDb()
      .select()
      .from(businesses)
      .where(and(eq(businesses.id, businessId), eq(businesses.archived, false), ne(businesses.status, "trash")))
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
          status: "active" as const,
        },
        isSuperAdmin: true,
        isOwner: business.ownerUserId === userId,
        requiresApproval: false,
        modules: [...account.allowedModules],
        capabilities: restrictCapabilities(getFullCapabilities(), account.allowedModules),
        allowedModules: account.allowedModules,
        // The platform admin sees the account's features, as with its modules.
        features: account.features,
        ownerSuspended: account.ownerSuspended,
        account: account.account,
        // The platform admin is never held back by an account's plan.
        readOnly: false,
      };
    }
  }

  return null;
}));

/** The error thrown for any change to a read-only account's businesses. */
export function accountReadOnlyError(account: Pick<AccountState, "readOnlyReason" | "trialLastDay">) {
  return new Error(`ACCOUNT_READ_ONLY: ${accountReadOnlyMessage(account)}`);
}

/**
 * Changes to people, names and archive state are refused while a business is
 * suspended (directly, or because its owner's account is), or while its
 * account is read-only (trial ended, or switched by the platform admin).
 * Platform admin is exempt. With `allowReadOnly`, only suspension refuses:
 * taking access or data away (suspending or removing a team member,
 * archiving or deleting the business) keeps working on a read-only account.
 */
export function assertBusinessWritable(
  access: {
    business: { status: string; ownerUserId?: string | null };
    isSuperAdmin: boolean;
    account?: AccountState;
  },
  options?: { allowReadOnly?: boolean },
) {
  if (access.isSuperAdmin) return;
  if (access.business.status === "suspended") {
    throw new Error("BUSINESS_SUSPENDED: This business is suspended. Contact your platform administrator.");
  }
  if (options?.allowReadOnly) return;
  const account = access.account ?? accountStateForOwnerId(access.business.ownerUserId ?? null);
  if (account.readOnly) throw accountReadOnlyError(account);
}

/**
 * Business administrator of a business that is not suspended. With
 * `allowReadOnly`, also while the account is read-only: taking access away
 * (suspending or removing a team member) must keep working then.
 */
export function requireBusinessAdministratorAccess(businessId: string, userId: string, options?: { allowReadOnly?: boolean }) {
  const access = getBusinessAccess(businessId, userId);
  if (!access || access.membership.role !== "administrator") {
    throw new Error("BUSINESS_ACCESS_DENIED: Only a business administrator can do this.");
  }
  assertBusinessWritable(access, options);
  return access;
}

export type BusinessAccess = NonNullable<ReturnType<typeof getBusinessAccess>>;

/** Whether the account behind this business has `feature` (false without access). */
export function hasAccountFeature(businessId: string, userId: string, feature: AccountFeatureKey): boolean {
  return getBusinessAccess(businessId, userId)?.features[feature] ?? false;
}

/**
 * Refuses when the account behind this business has `feature` switched off
 * (for everyone, administrators and the platform admin included).
 */
export function assertAccountFeature(businessId: string, userId: string, feature: AccountFeatureKey) {
  if (!hasAccountFeature(businessId, userId, feature)) {
    throw new Error(`FEATURE_NOT_ENABLED: ${ACCOUNT_FEATURE_OFF_MESSAGE}`);
  }
}

export function canAccessModule(businessId: string, userId: string, module: ModuleKey): boolean {
  return getBusinessAccess(businessId, userId)?.modules.includes(module) ?? false;
}

export function hasActionPermission(
  businessId: string,
  userId: string,
  scope: PermissionScope,
  action: ActionKey
): boolean {
  const modules = scopeModules(scope);
  if (modules.length > 1) return modules.some((entry) => hasActionPermission(businessId, userId, entry, action));
  const key = modules[0];
  const access = getBusinessAccess(businessId, userId);
  if (!access) return false;
  if (access.business.status === "suspended" && !access.isSuperAdmin) return false;
  // Read-only account (trial ended or switched by the platform admin): reading only.
  if (access.readOnly && !READ_ONLY_ACTIONS.includes(action)) return false;
  if (!moduleKeys.includes(key)) return false;
  if (!access.modules.includes(key)) return false;

  const availableActions = getAvailableActionsForModule(key);
  const isValidAction =
    availableActions.includes(action) ||
    (action === "approve" && availableActions.includes("post")) ||
    (action === "post" && availableActions.includes("approve"));

  if (!isValidAction) return false;

  if (access.isSuperAdmin || access.isOwner || access.membership.role === "administrator") {
    return true;
  }
  return hasPermission(access.capabilities, key, action);
}

export function canUserPerformAction(
  businessId: string,
  userId: string,
  module: PermissionScope,
  action: ActionKey
): boolean {
  return hasActionPermission(businessId, userId, module, action);
}
