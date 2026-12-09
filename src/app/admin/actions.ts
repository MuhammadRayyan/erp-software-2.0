"use server";

import { revalidatePath } from "next/cache";
import crypto from "node:crypto";
import { eq } from "drizzle-orm";
import { addPlatformAdmin, removePlatformAdmin, resendPlatformAdminInvite } from "@/core/admin/platform-admin-service";
import { savePlatformEmail, testPlatformEmail, type PlatformEmailInput } from "@/core/admin/platform-email-service";
import {
  createTenantAccount,
  resendAccountInvite,
  sendAccountPasswordReset,
  resetTenantPassword,
  toggleTenantSuspension,
  updateTenantModules,
  updateTenantQuotas,
  type CreateTenantInput,
} from "@/core/admin/tenant-service";
import { requireSuperAdminForAction } from "@/core/auth/session";
import { unarchiveBusiness } from "@/core/businesses/business-service";
import { getSystemDb, getSystemSqlite } from "@/core/db/system";
import { businesses, systemLogs } from "@/core/db/system-schema";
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
): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    updateTenantQuotas(tenantUserId, quotas, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return {};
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
  let superAdmin: Awaited<ReturnType<typeof requireSuperAdminForAction>>;
  try {
    superAdmin = await requireSuperAdminForAction();
  } catch (err) {
    return { error: actionErrorMessage(err, "Not allowed.") };
  }

  if (!businessId) {
    return { error: "Business ID is required." };
  }
  if (targetStatus !== "active" && targetStatus !== "suspended") {
    return { error: "Invalid business target status." };
  }

  const db = getSystemDb();
  const existing = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!existing) {
    return { error: "Target business was not found." };
  }

  const now = new Date().toISOString();

  try {
    getSystemSqlite().transaction(() => {
      db.update(businesses)
        .set({ status: targetStatus, updatedAt: now })
        .where(eq(businesses.id, businessId))
        .run();

      db.insert(systemLogs)
        .values({
          id: crypto.randomUUID(),
          level: targetStatus === "suspended" ? "warn" : "info",
          message: `Business '${existing.name}' status changed to '${targetStatus}' by Super-Admin ${superAdmin.email}`,
          businessId,
          userId: superAdmin.id,
          createdAt: now,
        })
        .run();
    })();
  } catch (err) {
    return { error: actionErrorMessage(err, "Failed to update business status.") };
  }

  revalidatePath("/admin");
  revalidatePath("/super-admin");
  revalidatePath("/businesses");
  revalidatePath(`/b/${businessId}`);

  return { newStatus: targetStatus };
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
    getSystemDb()
      .insert(systemLogs)
      .values({
        id: crypto.randomUUID(),
        level: "info",
        message: `Business restored from archive by ${superAdmin.email}`,
        businessId,
        userId: superAdmin.id,
        createdAt: new Date().toISOString(),
      })
      .run();
    revalidatePath("/admin");
    revalidatePath("/businesses");
    return {};
  } catch (err) {
    return { error: actionErrorMessage(err, "Could not restore business.") };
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
