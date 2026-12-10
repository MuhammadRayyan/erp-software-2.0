"use server";

import { actionErrorMessage } from "@/lib/action-result";
import { revalidatePath } from "next/cache";
import { requireUser } from "@/core/auth/session";
import { requirePermission } from "@/core/permissions/require-module";
import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import {
  createInvitationLinkForUser,
  createPasswordResetLinkForUser,
  inviteBusinessUser,
  removeBusinessUser,
  resendInvitation,
  sendPasswordResetForUser,
  toggleUserSuspension,
  updateMembership,
} from "@/core/permissions/membership-service";
import { moduleKeys, type ModuleKey } from "@/core/permissions/permissions";

// Every action returns `{ error }` with a readable message on refusal (not an
// administrator, read-only account, suspended business) instead of throwing.

export async function inviteBusinessUserAction(
  businessId: string,
  input: {
    email: string;
    role?: "administrator" | "standard";
    modules?: string[];
    capabilities?: Record<string, string[]>;
    requiresApproval?: boolean;
    sendEmail?: boolean;
    businessIds?: string[];
  }
) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    assertBusinessAdministrator(businessId, user.id);
    const safeModules = input.modules
      ? (input.modules.filter((m) => moduleKeys.includes(m as ModuleKey)) as ModuleKey[])
      : undefined;

    const res = await inviteBusinessUser(businessId, user.id, {
      email: input.email,
      role: input.role,
      modules: safeModules,
      capabilities: input.capabilities,
      requiresApproval: input.requiresApproval,
      sendEmail: input.sendEmail,
      businessIds: Array.isArray(input.businessIds) ? input.businessIds.filter((id) => typeof id === "string") : undefined,
    });

    revalidatePath(`/b/${businessId}/settings/users`);
    return { data: res };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not invite user") };
  }
}

export async function createInvitationLinkAction(businessId: string, targetUserId: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    assertBusinessAdministrator(businessId, user.id);
    const res = createInvitationLinkForUser(businessId, user.id, targetUserId);
    revalidatePath(`/b/${businessId}/settings/users`);
    return { data: res };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not create invitation link") };
  }
}

export async function createPasswordResetLinkAction(businessId: string, targetUserId: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    assertBusinessAdministrator(businessId, user.id);
    const res = createPasswordResetLinkForUser(businessId, user.id, targetUserId);
    revalidatePath(`/b/${businessId}/settings/users`);
    return { data: res };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not create password reset link") };
  }
}

export async function resendInvitationAction(businessId: string, targetUserId: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    assertBusinessAdministrator(businessId, user.id);
    const res = await resendInvitation(businessId, user.id, targetUserId);
    revalidatePath(`/b/${businessId}/settings/users`);
    return { data: res };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not resend invitation") };
  }
}

export async function sendPasswordResetAction(businessId: string, targetUserId: string) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    assertBusinessAdministrator(businessId, user.id);
    const res = await sendPasswordResetForUser(businessId, user.id, targetUserId);
    revalidatePath(`/b/${businessId}/settings/users`);
    return { data: res };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not send password reset email") };
  }
}

/**
 * Suspending and removing take access away, so they work on a read-only
 * account too. The service checks the caller is an administrator of a
 * business that is not suspended (`requireBusinessAdministratorAccess` with
 * `allowReadOnly`); reactivating still refuses a read-only account.
 */
export async function toggleUserSuspensionAction(
  businessId: string,
  targetUserId: string,
  status: "active" | "suspended"
) {
  const user = await requireUser();
  try {
    const res = toggleUserSuspension(businessId, user.id, targetUserId, status);
    revalidatePath(`/b/${businessId}/settings/users`);
    return { newStatus: res.newStatus };
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not update user status") };
  }
}

export async function removeBusinessUserAction(businessId: string, membershipId: string) {
  const user = await requireUser();
  try {
    removeBusinessUser(businessId, user.id, membershipId);
    revalidatePath(`/b/${businessId}/settings/users`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not remove user access") };
  }
}

export async function updateMembershipAction(
  businessId: string,
  membershipId: string,
  role: "administrator" | "standard",
  modules: string[],
  capabilities?: Record<string, string[]>,
  requiresApproval?: boolean
) {
  try {
    const { user } = await requirePermission(businessId, "settings", "edit");
    assertBusinessAdministrator(businessId, user.id);
    const payload =
      capabilities ??
      (moduleKeys.filter((module) => modules.includes(module)) as ModuleKey[]);

    updateMembership(
      businessId,
      user.id,
      membershipId,
      role,
      payload,
      requiresApproval
    );
    revalidatePath(`/b/${businessId}/settings/users`);
    return {};
  } catch (error) {
    return { error: actionErrorMessage(error, "Could not update access") };
  }
}
