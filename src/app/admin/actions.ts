"use server";

import { revalidatePath } from "next/cache";
import { addPlatformAdmin, removePlatformAdmin, resendPlatformAdminInvite } from "@/core/admin/platform-admin-service";
import { savePlatformEmail, testPlatformEmail, type PlatformEmailInput } from "@/core/admin/platform-email-service";
import {
  createTenantAccount,
  resendAccountInvite,
  setBusinessSuspension,
  sendAccountPasswordReset,
  resetTenantPassword,
  setAccountReadOnly,
  toggleTenantSuspension,
  updateAccountPlan,
  updateTenantModules,
  updateTenantQuotas,
  type CreateTenantInput,
} from "@/core/admin/tenant-service";
import { requireSuperAdminForAction } from "@/core/auth/session";
import { deleteBusiness, unarchiveBusiness } from "@/core/businesses/business-service";
import { actionErrorMessage, type ActionResult } from "@/lib/action-result";


export async function createTenantAction(
  rawInput: CreateTenantInput
): Promise<ActionResult<{ data: { id: string; email: string; name: string; invite?: { link: string; emailSent: boolean; emailError?: string } } }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await createTenantAccount(rawInput, superAdmin.id);
    revalidatePath("/admin");
    return { data: result };
  } catch (err) {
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

export async function updateAccountPlanAction(
  tenantUserId: string,
  input: { planKey: string; trialLastDay?: string | null },
): Promise<ActionResult<{ belowUsage: { businesses: number; teamMembers: number } | null; readOnly: boolean }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = updateAccountPlan(tenantUserId, input, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { belowUsage: result.belowUsage, readOnly: result.state.readOnly };
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not change the plan.") };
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

/** Permanently delete an archived business (typed-name confirmation). */
export async function deleteArchivedBusinessAction(businessId: string, confirmName: string): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    deleteBusiness(businessId, superAdmin.id, confirmName);
    revalidatePath("/admin");
    revalidatePath("/admin/businesses");
    revalidatePath("/businesses");
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not delete the business.") };
  }
}

export async function resendAccountInviteAction(tenantUserId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await resendAccountInvite(tenantUserId, superAdmin.id);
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
