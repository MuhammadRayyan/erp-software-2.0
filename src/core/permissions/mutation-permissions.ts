import { READ_ONLY_ACTIONS } from "@/core/admin/plans";
import { accountReadOnlyError, getBusinessAccess, hasActionPermission, type ModuleKey, type ActionKey } from "./permissions";

/**
 * Domain commands use the same policy as actions and HTTP routes. Never trust a client-supplied role.
 * Anything but view/export on a read-only account (trial ended, or switched by
 * the platform admin) is refused with the account's own message.
 */
export function assertMutationPermission(
  businessId: string,
  userId: string,
  module: ModuleKey,
  ...actions: ActionKey[]
) {
  if (!userId || actions.length === 0) throw new Error("PERMISSION_DENIED: An authorized actor is required.");
  if (actions.some((action) => !READ_ONLY_ACTIONS.includes(action))) assertAccountWritable(businessId, userId);
  for (const action of actions) {
    if (!hasActionPermission(businessId, userId, module, action)) {
      throw new Error(`PERMISSION_DENIED: You do not have permission to ${action} records in ${module}.`);
    }
  }
}

export function assertSavePermission(
  businessId: string,
  userId: string,
  module: ModuleKey,
  id?: string | null,
  intent: string = "draft",
) {
  if (!["draft", "submit_approval", "post", "issue"].includes(intent)) {
    throw new Error("Invalid document save intent.");
  }
  assertMutationPermission(businessId, userId, module, id ? "edit" : "create");
  if (intent === "post" || intent === "issue") {
    assertMutationPermission(businessId, userId, module, intent === "issue" ? "approve" : "post");
  }
}

/**
 * A business administrator taking the whole business out (backup download):
 * the settings export right, so it keeps working on a read-only account.
 */
export function assertBusinessAdministratorDownload(businessId: string, userId: string) {
  assertMutationPermission(businessId, userId, "settings", "export");
  const access = getBusinessAccess(businessId, userId);
  if (!access || access.membership.role !== "administrator") {
    throw new Error("PERMISSION_DENIED: Only a business Administrator can perform this action.");
  }
  return access;
}

export function assertBusinessAdministrator(businessId: string, userId: string) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const access = getBusinessAccess(businessId, userId);
  if (!access || access.membership.role !== "administrator") {
    throw new Error("PERMISSION_DENIED: Only a business Administrator can perform this action.");
  }
  return access;
}

/**
 * Refuses any change while the business's account is read-only (platform
 * admins excepted). `assertMutationPermission` applies it to every action but
 * view/export; commands guarded only by view or export that still write
 * (sending email, saving a report view, editing a PDF template) call it
 * themselves — `npm run check:permissions` enforces that.
 */
export function assertAccountWritable(businessId: string, userId: string) {
  const access = getBusinessAccess(businessId, userId);
  if (access?.readOnly) throw accountReadOnlyError(access.account);
}
