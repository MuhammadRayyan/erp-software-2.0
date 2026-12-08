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

export type ActionResult<T = unknown> = {
  success?: boolean;
  data?: T;
  error?: string;
  newStatus?: "active" | "suspended";
};

export async function createTenantAction(
  rawInput: CreateTenantInput
): Promise<ActionResult<{ id: string; email: string; name: string; invite?: { link: string; emailSent: boolean; emailError?: string } }>> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await createTenantAccount(rawInput, superAdmin.id);
    revalidatePath("/admin");
    return { success: true, data: result };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to create tenant account." };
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
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to update tenant quotas." };
  }
}

export async function toggleTenantSuspensionAction(
  tenantUserId: string,
  targetStatus: "active" | "suspended"
): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const res = toggleTenantSuspension(tenantUserId, targetStatus, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { success: true, newStatus: res.newStatus };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to toggle tenant suspension." };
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
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Failed to reset password." };
  }
}

export async function toggleBusinessSuspensionAction(
  businessId: string,
  targetStatus: "active" | "suspended"
): Promise<ActionResult> {
  let superAdmin: Awaited<ReturnType<typeof requireSuperAdminForAction>>;
  try {
    superAdmin = await requireSuperAdminForAction();
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Not allowed." };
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
    return { error: err instanceof Error ? err.message : "Failed to update business status." };
  }

  revalidatePath("/admin");
  revalidatePath("/super-admin");
  revalidatePath("/businesses");
  revalidatePath(`/b/${businessId}`);

  return { success: true, newStatus: targetStatus };
}

export async function updateTenantModulesAction(tenantUserId: string, modules: string[]): Promise<ActionResult> {
  try {
    const superAdmin = await requireSuperAdminForAction();
    updateTenantModules(tenantUserId, modules, superAdmin.id);
    revalidatePath("/admin");
    revalidatePath(`/admin/tenants/${tenantUserId}`);
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not update module access." };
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
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not restore business." };
  }
}

export async function resendAccountInviteAction(tenantUserId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await resendAccountInvite(tenantUserId, superAdmin.id);
    return { success: true, data: result };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not send the invite." };
  }
}

export async function sendAccountPasswordResetAction(tenantUserId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await sendAccountPasswordReset(tenantUserId, superAdmin.id);
    return { success: true, data: result };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not send the reset link." };
  }
}

export async function savePlatformEmailAction(input: PlatformEmailInput) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const view = savePlatformEmail(input, superAdmin.id);
    revalidatePath("/admin/settings");
    return { success: true, data: view };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not save platform email." };
  }
}

export async function testPlatformEmailAction(input: PlatformEmailInput, recipient: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    return await testPlatformEmail(input, recipient, superAdmin.id);
  } catch (err) {
    return { success: false as const, error: err instanceof Error ? err.message : "Test failed.", stage: "server" as const, detail: "" };
  }
}

export async function addPlatformAdminAction(input: { name: string; email: string }) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    const result = await addPlatformAdmin(input, superAdmin.id);
    revalidatePath("/admin/admins");
    revalidatePath("/admin");
    return { success: true, data: result };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not add the admin." };
  }
}

export async function removePlatformAdminAction(userId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    removePlatformAdmin(userId, superAdmin.id);
    revalidatePath("/admin/admins");
    return { success: true };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not remove the admin." };
  }
}

export async function resendPlatformAdminInviteAction(userId: string) {
  try {
    const superAdmin = await requireSuperAdminForAction();
    return { success: true, data: await resendPlatformAdminInvite(userId, superAdmin.id) };
  } catch (err) {
    return { error: err instanceof Error ? err.message : "Could not send the invite." };
  }
}
