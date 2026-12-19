import crypto from "node:crypto";
import { and, eq, ne } from "drizzle-orm";
import { z } from "zod";
import { getSystemDb, getSystemSqlite } from "@/core/db/system";
import { authAccounts, businesses, sessions, users, userSettings } from "@/core/db/system-schema";
import { recordAuditEvent, recordAuditEventOrLog, withAuditEvent } from "./audit-service";
import { generateInvitationLink, revokeUserSignInLinks, userHasPassword } from "@/core/permissions/invitation-service";
import { sendAccountWelcomeEmail } from "@/modules/email/system-email-service";
import { isPlatformEmailLive } from "./tenant-service";

/**
 * Platform admins: people who can open /admin, manage accounts and see every
 * business. Separate from customer accounts; a platform admin may still own
 * businesses of their own (no limits apply to them).
 */

function requirePlatformAdmin(userId: string) {
  const user = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
  if (!user?.isSuperAdmin || user.status !== "active") {
    throw new Error("PERMISSION_DENIED: Only a platform admin can manage platform admins.");
  }
  return user;
}


export type PlatformAdminRow = {
  id: string;
  name: string;
  email: string;
  invited: boolean;
  ownedBusinesses: number;
  createdAt: number;
};

export function listPlatformAdmins(): PlatformAdminRow[] {
  const db = getSystemDb();
  const admins = db.select().from(users).where(eq(users.isSuperAdmin, true)).all();
  const withPassword = new Set(
    db.select({ userId: authAccounts.userId, password: authAccounts.password }).from(authAccounts).all()
      .filter((a) => a.password)
      .map((a) => a.userId),
  );
  const owned = db.select({ owner: businesses.ownerUserId }).from(businesses).where(ne(businesses.status, "trash")).all();
  return admins
    .map((u) => ({
      id: u.id,
      name: u.name,
      email: u.email,
      invited: !withPassword.has(u.id),
      ownedBusinesses: owned.filter((b) => b.owner === u.id).length,
      createdAt: u.createdAt instanceof Date ? u.createdAt.getTime() : Number(u.createdAt),
    }))
    .sort((a, b) => a.createdAt - b.createdAt);
}

const addAdminSchema = z.object({
  name: z.string().trim().min(2, "Enter at least 2 characters."),
  email: z.string().trim().toLowerCase().email("Enter a valid email address."),
});

/**
 * Make someone a platform admin. An existing user (for example an account owner)
 * is promoted in place; a new email gets an invite to set their password.
 */
export async function addPlatformAdmin(raw: z.input<typeof addAdminSchema>, adminUserId: string) {
  const caller = requirePlatformAdmin(adminUserId);
  const input = addAdminSchema.parse(raw);
  const db = getSystemDb();
  const existing = db.select().from(users).where(eq(users.email, input.email)).get();

  if (existing) {
    if (existing.isSuperAdmin) throw new Error("This person is already a platform admin.");
    if (existing.status === "suspended") throw new Error("This account is suspended. Reactivate it first.");
    withAuditEvent(
      {
        action: "platform_admin.added",
        actorUserId: adminUserId,
        actorKind: "platform_admin",
        targetType: "user",
        targetId: existing.id,
        metadata: {
          targetEmail: existing.email,
          promotedExistingUser: true,
          by: caller.email,
          ...(existing.planKey === "trial" ? { trialEnded: existing.trialEndsAt } : {}),
        },
      },
      () => {
        // A platform admin's own account is never a trial: one being promoted becomes Full.
        const endTrial = existing.planKey === "trial"
          ? { planKey: "custom" as const, trialEndsAt: null, accountStatus: existing.accountStatus === "read_only" ? ("read_only" as const) : ("active" as const) }
          : {};
        db.update(users).set({ isSuperAdmin: true, ...endTrial, updatedAt: new Date() }).where(eq(users.id, existing.id)).run();
      },
    );
    // Any link issued before the promotion (e.g. a business invite) must not open an admin account.
    revokeUserSignInLinks(existing.id);
    if (userHasPassword(existing.id)) return { id: existing.id, promoted: true as const, emailSent: true, link: null };
    // No password yet: they need a fresh invite to set one.
    const invite = await emailAdminInvite(existing.id);
    return { id: existing.id, promoted: true as const, ...invite };
  }

  const id = crypto.randomUUID();
  const now = new Date();
  getSystemSqlite().transaction(() => {
    db.insert(users)
      .values({
        id,
        name: input.name,
        email: input.email,
        emailVerified: false,
        createdAt: now,
        updatedAt: now,
        isSuperAdmin: true,
        status: "active",
        maxBusinesses: 3,
        maxUsers: 5,
        isTenantAdmin: false,
        createdByUserId: adminUserId,
      })
      .run();
    db.insert(userSettings).values({ userId: id, themeFont: "inter", themeSize: "normal" }).onConflictDoNothing().run();
    recordAuditEvent({
      action: "platform_admin.added",
      actorUserId: adminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: id,
      metadata: { targetEmail: input.email, promotedExistingUser: false, by: caller.email },
    });
  }).immediate();
  return { id, promoted: false as const, ...(await emailAdminInvite(id)) };
}

async function emailAdminInvite(userId: string): Promise<{ link: string; emailSent: boolean; emailError?: string }> {
  const user = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new Error("Admin not found.");
  const link = generateInvitationLink(user.id, null, user.email);
  const token = new URL(link).searchParams.get("token") ?? "";
  if (!isPlatformEmailLive()) return { link, emailSent: false, emailError: "Platform email isn't set up." };
  const sent = await sendAccountWelcomeEmail({ to: user.email, ownerName: user.name, inviteToken: token, kind: "admin" });
  return { link, emailSent: sent.success, emailError: sent.error };
}

/** Re-send the set-your-password link to a platform admin who hasn't signed in yet. */
export async function resendPlatformAdminInvite(targetUserId: string, adminUserId: string) {
  const caller = requirePlatformAdmin(adminUserId);
  const target = getSystemDb().select().from(users).where(eq(users.id, targetUserId)).get();
  if (!target?.isSuperAdmin) throw new Error("This person is not a platform admin.");
  if (userHasPassword(target.id)) throw new Error("They've already set their password.");
  const result = await emailAdminInvite(target.id);
  recordAuditEventOrLog({
    action: "platform_admin.invite_sent",
    actorUserId: adminUserId,
    actorKind: "platform_admin",
    targetType: "user",
    targetId: target.id,
    metadata: { targetEmail: target.email, emailSent: result.emailSent, by: caller.email },
  });
  return result;
}

/** Take platform admin access away. Their user and any businesses they own stay. */
export function removePlatformAdmin(targetUserId: string, adminUserId: string) {
  const caller = requirePlatformAdmin(adminUserId);
  if (targetUserId === adminUserId) throw new Error("You can't remove your own platform admin access.");
  const db = getSystemDb();
  const target = db.select().from(users).where(eq(users.id, targetUserId)).get();
  if (!target?.isSuperAdmin) throw new Error("This person is not a platform admin.");
  const remaining = db
    .select({ id: users.id })
    .from(users)
    .where(and(eq(users.isSuperAdmin, true), eq(users.status, "active"), ne(users.id, targetUserId)))
    .all();
  if (remaining.length === 0) throw new Error("At least one platform admin must remain.");

  getSystemSqlite().transaction(() => {
    db.update(users).set({ isSuperAdmin: false, updatedAt: new Date() }).where(eq(users.id, targetUserId)).run();
    // Sign them out so the admin area closes immediately.
    db.delete(sessions).where(eq(sessions.userId, targetUserId)).run();
    recordAuditEvent({
      action: "platform_admin.removed",
      actorUserId: adminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: targetUserId,
      metadata: { targetEmail: target.email, by: caller.email },
    });
  }).immediate();
  revokeUserSignInLinks(targetUserId);
  return { success: true };
}
