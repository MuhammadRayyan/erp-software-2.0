import { redirect } from "next/navigation";
import { eq } from "drizzle-orm";
import { requireUser } from "@/core/auth/session";
import { READ_ONLY_ACTIONS } from "@/core/admin/plans";
import {
  accountReadOnlyError,
  getBusinessAccess,
  hasActionPermission,
  type ModuleKey,
  type PermissionScope,
  type ActionKey,
  type BusinessAccess,
} from "./permissions";
import { getSystemDb } from "@/core/db/system";
import { users } from "@/core/db/system-schema";
import { permissionRefusal } from "./module-access";
import { assertDeleteDraftPermission, assertMutationPermission, assertPostDraftPermission, assertSavePermission } from "./mutation-permissions";
import type { AccountFeatureKey } from "./account-features";
import { NO_LONGER_ACCESS } from "@/lib/action-result";
import { getMembershipRow } from "@/core/db/access-rows";

/** Suspended while the business was open: its page says so (`forbidden`). Everybody else without access goes to their businesses. */
export function withoutAccess(businessId: string, userId: string): never {
  redirect(getMembershipRow(businessId, userId)?.membership.status === "suspended" ? `/b/${businessId}/forbidden` : "/businesses");
}

export async function requireModule(businessId: string, module: PermissionScope) {
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) withoutAccess(businessId, user.id);
  if (!hasActionPermission(businessId, user.id, module, "view")) redirect(`/b/${businessId}/forbidden?module=${module}`);
  return { user, access };
}

export async function requireAnyModule(businessId: string, modules: readonly ModuleKey[]) {
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) withoutAccess(businessId, user.id);
  const hasAny = modules.some((m) => hasActionPermission(businessId, user.id, m, "view"));
  if (!hasAny) redirect(`/b/${businessId}/forbidden?module=${modules.join(",")}`);
  return { user, access };
}

/**
 * Page guard for a part of the product the platform admin can switch off for
 * the whole account (account-features.ts). Pages behind a feature call it
 * themselves: layouts do not re-run on client navigation.
 */
export async function requireAccountFeature(businessId: string, feature: AccountFeatureKey) {
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  if (!access) withoutAccess(businessId, user.id);
  if (!access.features[feature]) redirect(`/b/${businessId}/forbidden?feature=${feature}`);
  return { user, access };
}

/**
 * Standardized server-side guard to enforce fine-grained action permissions on a business module.
 *
 * Supported call signatures:
 * 1. `requirePermission(businessId, module, action)`: extracts user from active Next.js session.
 * 2. `requirePermission(businessId, userId, module, action)`: verifies permissions for a specific user ID.
 *
 * Throws `PERMISSION_DENIED` if unauthorized, or returns `{ user, access }`.
 */
export async function requirePermission(
  businessId: string,
  module: PermissionScope,
  action: ActionKey
): Promise<{ user: { id: string; name: string; email: string; isSuperAdmin?: boolean }; access: BusinessAccess }>;
export async function requirePermission(
  businessId: string,
  userId: string,
  module: PermissionScope,
  action: ActionKey
): Promise<{ user: { id: string; name: string; email: string; isSuperAdmin?: boolean }; access: BusinessAccess }>;
export async function requirePermission(
  businessId: string,
  arg2: string | PermissionScope,
  arg3: PermissionScope | ActionKey,
  arg4?: ActionKey
): Promise<{ user: { id: string; name: string; email: string; isSuperAdmin?: boolean }; access: BusinessAccess }> {
  let userId: string;
  let targetModule: PermissionScope;
  let action: ActionKey;
  let currentUser: { id: string; name: string; email: string; isSuperAdmin?: boolean } | null = null;

  if (typeof arg4 === "string") {
    // Signature: requirePermission(businessId, userId, module, action)
    userId = arg2 as string;
    targetModule = arg3 as PermissionScope;
    action = arg4;
  } else {
    // Signature: requirePermission(businessId, module, action)
    currentUser = await requireUser();
    userId = currentUser.id;
    targetModule = arg2 as PermissionScope;
    action = arg3 as ActionKey;
  }

  const access = getBusinessAccess(businessId, userId);
  if (!access) {
    throw new Error(`BUSINESS_ACCESS_DENIED: ${NO_LONGER_ACCESS}`);
  }

  const allowed = hasActionPermission(businessId, userId, targetModule, action);
  // A read-only account (trial ended, or switched by the platform admin) gets
  // the account's own message, as domain commands give it.
  if (!allowed && access.readOnly && !READ_ONLY_ACTIONS.includes(action)) throw accountReadOnlyError(access.account);
  if (!allowed) {
    throw new Error(`PERMISSION_DENIED: ${permissionRefusal(targetModule, action)}`);
  }

  if (!currentUser) {
    const userRow = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
    currentUser = userRow
      ? {
          id: userRow.id,
          name: userRow.name,
          email: userRow.email,
          isSuperAdmin: userRow.isSuperAdmin,
        }
      : { id: userId, name: "User", email: "", isSuperAdmin: false };
  }

  return { user: currentUser, access };
}

export async function requireSavePermission(businessId: string, module: PermissionScope, id?: string | null, intent = "draft") {
  const user = await requireUser();
  assertSavePermission(businessId, user.id, module, id, intent);
  return { user, access: getBusinessAccess(businessId, user.id)! };
}

/** Posting a draft from its page or a list: `assertPostDraftPermission` for the signed-in person. A rule on the amount is up to the service. */
export async function requirePostDraftPermission(businessId: string, module: PermissionScope, intent: string) {
  const user = await requireUser();
  const access = getBusinessAccess(businessId, user.id);
  assertPostDraftPermission(businessId, user.id, module, intent === "submit_approval" || Boolean(access?.requiresApproval));
  return { user, access: access! };
}

/** Deleting a draft: `assertDeleteDraftPermission` for the signed-in person. */
export async function requireDeleteDraftPermission(businessId: string, module: PermissionScope, id: string) {
  const user = await requireUser();
  assertDeleteDraftPermission(businessId, user.id, module, id);
  return { user, access: getBusinessAccess(businessId, user.id)! };
}

export async function requireMutationPermission(businessId: string, module: PermissionScope, ...actions: ActionKey[]) {
  const user = await requireUser();
  assertMutationPermission(businessId, user.id, module, ...actions);
  return { user, access: getBusinessAccess(businessId, user.id)! };
}

export async function requireInputSavePermission(businessId: string, module: PermissionScope, input: unknown) {
  const record = input && typeof input === "object" ? input as Record<string, unknown> : {};
  return requireSavePermission(businessId, module, typeof record.id === "string" ? record.id : undefined, record.autoPost === true ? "post" : "draft");
}
