"use server";

import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { addPlatformAdmin, removePlatformAdmin, resendPlatformAdminInvite } from "@/core/admin/platform-admin-service";
import { savePlatformEmail, testPlatformEmail, type PlatformEmailInput } from "@/core/admin/platform-email-service";
import {
  createTenantAccount,
  deleteAccount,
  purgeDeletedBusiness,
  restoreDeletedBusiness,
  resendAccountInvite,
  setBusinessSuspension,
  sendAccountPasswordReset,
  resetTenantPassword,
  setAccountReadOnly,
  setAccountType,
  toggleTenantSuspension,
  updateAccountFeatures,
  updateAccountOwner,
  updateTenantModules,
  updateTenantQuotas,
  type CreateTenantInput,
} from "@/core/admin/tenant-service";
import { requireSuperAdminForAction } from "@/core/auth/session";
import { deleteBusiness, unarchiveBusiness } from "@/core/businesses/business-service";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";
import { zodActionError } from "@/lib/zod-errors";


export async function createTenantAction(
  rawInput: CreateTenantInput
): Promise<ActionResult<{ data: { id: string; email: string; name: string; invite?: { link: string; emailSent: boolean; emailError?: string } } }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await createTenantAccount(rawInput, superAdmin.id);
    revalidatePath("/admin");
    return { data: result };
  } catch (err) {
    if (err instanceof z.ZodError) return zodActionError(err);
    return { error: actionErrorMessage(err, "Failed to create tenant account.") };
  }
}

export async function updateTenantQuotasAction(
  tenantUserId: string,
  quotas: { maxBusinesses: number; maxUsers: number }
): Promise<ActionResult<{ belowUsage: { businesses: number; teamMembers: number } | null }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = updateTenantQuotas(tenantUserId, quotas, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { belowUsage: result.belowUsage };
  } catch (err) {
    return { error: actionErrorMessage(err, "Failed to update tenant quotas.") };
  }
}

export async function toggleTenantSuspensionAction(
  tenantUserId: string,
  targetStatus: "active" | "suspended"
): Promise<ActionResult<{ newStatus: "active" | "suspended" }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const res = toggleTenantSuspension(tenantUserId, targetStatus, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { newStatus: res.newStatus };
  } catch (err) {
    return { error: actionErrorMessage(err, "Failed to toggle tenant suspension.") };
  }
}

export async function resetTenantPasswordAction(
  tenantUserId: string,
  newPassword: string
): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    await resetTenantPassword(tenantUserId, newPassword, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Failed to reset password.") };
  }
}

export async function toggleBusinessSuspensionAction(
  businessId: string,
  targetStatus: "active" | "suspended"
): Promise<ActionResult<{ newStatus: "active" | "suspended" }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = setBusinessSuspension(businessId, targetStatus, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath("/admin/businesses");
    revalidatePath("/businesses");
    revalidatePath(`/b/${businessId}`);
    return { newStatus: result.newStatus };
  } catch (err) {
    return { error: actionErrorMessage(err, "Failed to update business status.") };
  }
}

export async function setAccountTypeAction(
  tenantUserId: string,
  input: { accountType: "full" | "trial"; trialDays?: number },
): Promise<ActionResult<{ readOnly: boolean }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const { state } = setAccountType(tenantUserId, input, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { readOnly: state.readOnly };
  } catch (err) {
    if (err instanceof z.ZodError) return zodActionError(err);
    return { error: actionErrorMessage(err, "Could not change the account type.") };
  }
}

export async function setAccountReadOnlyAction(tenantUserId: string, readOnly: boolean): Promise<ActionResult<{ readOnly: boolean; trialEnded: boolean }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const state = setAccountReadOnly(tenantUserId, readOnly, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { readOnly: state.readOnly, trialEnded: state.readOnlyReason === "trial_ended" };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not change the account.") };
  }
}

export async function updateTenantModulesAction(tenantUserId: string, modules: string[]): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    updateTenantModules(tenantUserId, modules, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not update module access.") };
  }
}

const accountFeaturesInput = z.object({
  tenantUserId: z.string().min(1),
  features: z.record(z.string(), z.boolean()),
});

export async function updateAccountFeaturesAction(tenantUserId: string, features: Record<string, boolean>): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const input = accountFeaturesInput.parse({ tenantUserId, features });
    updateAccountFeatures(input.tenantUserId, input.features, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return {};
  } catch (err) {
    if (err instanceof z.ZodError) return zodActionError(err);
    return { error: actionErrorMessage(err, "Could not update the features.") };
  }
}

export async function updateAccountOwnerAction(tenantUserId: string, input: { name: string; email: string }): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    updateAccountOwner(tenantUserId, input, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return {};
  } catch (err) {
    if (err instanceof z.ZodError) return zodActionError(err);
    return { error: actionErrorMessage(err, "Could not save the owner.") };
  }
}

/** Deletes an account (typed-email confirmation) and goes back to the accounts list. */
export async function deleteAccountAction(tenantUserId: string, confirmEmail: string): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    deleteAccount(tenantUserId, confirmEmail, superAdmin.id);
    revalidatePath("/admin");
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not delete the account.") };
  }
  redirect("/admin");
}

export async function unarchiveBusinessAction(businessId: string): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    unarchiveBusiness(businessId, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath("/admin/businesses");
    revalidatePath("/businesses");
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not unarchive the business.") };
  }
}

/** Delete an archived business: like the owner's delete, it is kept under Deleted for restore. */
export async function deleteArchivedBusinessAction(businessId: string): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    deleteBusiness(businessId, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath("/admin/businesses");
    revalidatePath("/businesses");
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not delete the business.") };
  }
}

/** Give a deleted business back to its owner (refused at their business or team limit). */
export async function restoreDeletedBusinessAction(businessId: string): Promise<ActionResult<{ einvoicesHeld: number }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const { einvoicesHeld } = restoreDeletedBusiness(businessId, superAdmin.id);
    revalidatePath("/admin", "layout");
    revalidatePath("/businesses");
    return { einvoicesHeld };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not restore the business.") };
  }
}

/** Remove a deleted business for good (typed-name confirmation). */
export async function purgeDeletedBusinessAction(businessId: string, confirmName: string): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    purgeDeletedBusiness(businessId, typeof confirmName === "string" ? confirmName : "", superAdmin.id);
    revalidatePath("/admin", "layout");
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not delete the business.") };
  }
}

export async function resendAccountInviteAction(tenantUserId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await resendAccountInvite(tenantUserId, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { data: result };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not send the invite.") };
  }
}

export async function sendAccountPasswordResetAction(tenantUserId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await sendAccountPasswordReset(tenantUserId, superAdmin.id);
    return { data: result };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not send the reset link.") };
  }
}

export async function savePlatformEmailAction(input: PlatformEmailInput) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const view = savePlatformEmail(input, superAdmin.id);
    revalidatePath("/admin/settings");
    return { data: view };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not save platform email.") };
  }
}

export async function testPlatformEmailAction(input: PlatformEmailInput, recipient: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await testPlatformEmail(input, recipient, superAdmin.id);
    return result.success ? { message: result.message } : { error: result.error, stage: result.stage, detail: result.detail };
  } catch (err) {
    return { error: actionErrorMessage(err, "Test failed."), stage: "server" as const, detail: "" };
  }
}

export async function addPlatformAdminAction(input: { name: string; email: string }) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await addPlatformAdmin(input, superAdmin.id);
    revalidatePath("/admin/admins");
    revalidatePath("/admin");
    return { data: result };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not add the admin.") };
  }
}

export async function removePlatformAdminAction(userId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    removePlatformAdmin(userId, superAdmin.id);
    revalidatePath("/admin/admins");
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not remove the admin.") };
  }
}

export async function resendPlatformAdminInviteAction(userId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    return { data: await resendPlatformAdminInvite(userId, superAdmin.id) };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not send the invite.") };
  }
}
