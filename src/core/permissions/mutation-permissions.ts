import { READ_ONLY_ACTIONS } from "@/core/admin/plans";
import { hasPermission, permissionRefusal } from "./module-access";
import { mayChangeOwnDraft } from "./own-drafts";
import { accountReadOnlyError, getBusinessAccess, hasActionPermission, type ActionKey, type BusinessAccess, type PermissionScope } from "./permissions";

/**
 * Domain commands use the same policy as actions and HTTP routes. Never trust a client-supplied role.
 * Anything but view/export on a read-only account (trial ended, or switched by
 * the platform admin) is refused with the account's own message.
 */
export function assertMutationPermission(
  businessId: string,
  userId: string,
  module: PermissionScope,
  ...actions: ActionKey[]
) {
  if (!userId || actions.length === 0) throw new Error("PERMISSION_DENIED: An authorized actor is required.");
  // Suspended from the business while its form was open: that, not a right to ask for.
  if (!getBusinessAccess(businessId, userId)) throw new Error("BUSINESS_ACCESS_DENIED");
  if (actions.some((action) => !READ_ONLY_ACTIONS.includes(action))) assertAccountWritable(businessId, userId);
  for (const action of actions) {
    if (!hasActionPermission(businessId, userId, module, action)) {
      throw new Error(`PERMISSION_DENIED: ${permissionRefusal(module, action)}`);
    }
  }
}

export function assertSavePermission(
  businessId: string,
  userId: string,
  module: PermissionScope,
  id?: string | null,
  intent: string = "draft",
) {
  if (!["draft", "submit_approval", "post", "issue"].includes(intent)) {
    throw new Error("Invalid document save intent.");
  }
  assertMutationPermission(businessId, userId, module, !id || mayChangeOwnDraft(businessId, userId, module, id) ? "create" : "edit");
  if (intent === "post" || intent === "issue") {
    assertMutationPermission(businessId, userId, module, intent === "issue" ? "approve" : "post");
  }
}

/** Deleting a draft: the right to delete, or that to create on a draft one made oneself. */
export function assertDeleteDraftPermission(businessId: string, userId: string, module: PermissionScope, id: string) {
  assertMutationPermission(businessId, userId, module, mayChangeOwnDraft(businessId, userId, module, id) ? "create" : "delete");
}

/**
 * Posting (or issuing) a draft as it was saved takes `post` and no more: it is
 * how someone posts what others typed. Handing it to an approver, while
 * approvals are on, is part of making it and takes `edit`.
 */
export function assertPostDraftPermission(businessId: string, userId: string, module: PermissionScope, forApproval: boolean) {
  assertMutationPermission(businessId, userId, module, forApproval ? "edit" : "post");
}

/** Administrators, and people with Settings › "Back up and restore". */
export const canBackUp = (access: BusinessAccess) => access.membership.role === "administrator" || hasPermission(access.capabilities, "settings", "backup");

/** Seeing and downloading backups (the whole business leaves the system). Works on a read-only account. */
export function assertBackupDownload(businessId: string, userId: string) {
  const access = getBusinessAccess(businessId, userId);
  // Suspended, or its owner's account is: closed to its team.
  if (access?.business.status === "suspended" && !access.isSuperAdmin) throw new Error("PERMISSION_DENIED: This business is suspended.");
  if (!access || !canBackUp(access)) throw new Error("PERMISSION_DENIED: You do not have permission to back up this business.");
}

export function assertBusinessAdministrator(businessId: string, userId: string) {
  assertMutationPermission(businessId, userId, "settings", "edit");
  const access = getBusinessAccess(businessId, userId);
  if (!access || access.membership.role !== "administrator") {
    throw new Error("PERMISSION_DENIED: Only an administrator can do this.");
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
