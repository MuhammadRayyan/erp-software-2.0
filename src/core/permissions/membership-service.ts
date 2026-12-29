import crypto, { randomUUID } from "node:crypto";
import { and, eq, inArray, like, ne } from "drizzle-orm";
import { z } from "zod";
import { hashPassword } from "better-auth/crypto";
import {
  getBusinessAccess,
  requireBusinessAdministratorAccess,
  moduleKeys,
  parseModules,
  parseCapabilities,
  type ModuleKey,
  type ModuleCapabilitiesInput,
} from "./permissions";
import {
  authAccounts,
  businesses,
  memberships,
  users,
  userSettings,
  verifications,
} from "@/core/db/system-schema";
import { getSystemDb, getSystemSqlite } from "@/core/db/system";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { recordAuditEvent, recordAuditEventOrLog, withAuditEvent } from "@/core/admin/audit-service";
import {
  createPasswordResetToken,
  generateInvitationLink,
  generatePasswordResetLink,
} from "./invitation-service";

import { getAppBaseUrl } from "@/core/config/app-url";
import {
  sendAccessGrantedEmail,
  sendInvitationEmail,
  sendPasswordResetEmail,
} from "@/modules/email/system-email-service";


type UserInvitationStatus = "registered" | "invited" | "suspended";

export function listBusinessUsers(businessId: string, adminUserId: string) {
  const access = getBusinessAccess(businessId, adminUserId);
  if (!access || access.membership.role !== "administrator") throw new Error("BUSINESS_ACCESS_DENIED");

  const db = getSystemDb();
  const currentBusiness = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  const ownerUserId = currentBusiness?.ownerUserId;

  const rows = db
    .select({ user: users, membership: memberships })
    .from(memberships)
    .innerJoin(users, eq(users.id, memberships.userId))
    .where(eq(memberships.businessId, businessId))
    .all();

  // Check pending invites in verification table (only non-expired)
  const activeInviteTokens = db
    .select()
    .from(verifications)
    .where(like(verifications.identifier, "invite:%"))
    .all();

  const now = Date.now();
  const userIdsWithPendingInvite = new Set<string>();
  for (const inv of activeInviteTokens) {
    try {
      const expiresTime = inv.expiresAt instanceof Date ? inv.expiresAt.getTime() : Number(inv.expiresAt);
      if (expiresTime > now) {
        const parsed = JSON.parse(inv.value);
        if (parsed.userId && parsed.businessId === businessId) {
          userIdsWithPendingInvite.add(parsed.userId);
        }
      }
    } catch {
      // ignore
    }
  }

  // Check accounts with set passwords
  const userIdsWithAccountPassword = new Set(
    db
      .select({ userId: authAccounts.userId })
      .from(authAccounts)
      .where(ne(authAccounts.password, ""))
      .all()
      .map((a) => a.userId)
  );

  return rows.map(({ user, membership }) => {
    let invitationStatus: UserInvitationStatus = "registered";

    // Suspended account-wide by the platform admin, or here by a business admin.
    if (user.status === "suspended" || membership.status === "suspended") {
      invitationStatus = "suspended";
    } else if (!user.emailVerified || userIdsWithPendingInvite.has(user.id) || !userIdsWithAccountPassword.has(user.id)) {
      invitationStatus = "invited";
    }

    return {
      user,
      membership,
      invitationStatus,
      isOwner: user.id === ownerUserId,
      requiresApproval: membership.role !== "administrator" && Boolean(membership.requiresApproval),
      modules: parseModules(membership.role, membership.modulesJson),
      capabilities: parseCapabilities(membership.role, membership.modulesJson),
      /** What they'd have as a Standard user (kept while they're an Administrator). */
      standardCapabilities: parseCapabilities("standard", membership.modulesJson),
      standardRequiresApproval: Boolean(membership.requiresApproval),
    };
  });
}


/**
 * A business administrator may only receive a usable sign-in credential link
 * (password reset or invitation setup) for an account whose every business is
 * one the administrator also administers. Accounts that are super-admins, or
 * that own or belong to any business outside the caller's control, receive
 * such links by email only; otherwise an admin of one tenant could add an
 * outside account and take it over.
 */
function canIssueDirectCredentialLink(businessId: string, callerUserId: string, targetUserId: string) {
  const db = getSystemDb();
  const caller = db.select({ isSuperAdmin: users.isSuperAdmin }).from(users).where(eq(users.id, callerUserId)).get();
  if (caller?.isSuperAdmin) return true;
  const target = db
    .select({ isSuperAdmin: users.isSuperAdmin, isTenantAdmin: users.isTenantAdmin })
    .from(users)
    .where(eq(users.id, targetUserId))
    .get();
  // Platform admins and account owners are never managed by a business: their links go by email only.
  if (!target || target.isSuperAdmin || target.isTenantAdmin) return false;

  const targetBusinessIds = new Set([
    ...db.select({ id: memberships.businessId }).from(memberships).where(eq(memberships.userId, targetUserId)).all().map((r) => r.id),
    ...db.select({ id: businesses.id }).from(businesses).where(eq(businesses.ownerUserId, targetUserId)).all().map((r) => r.id),
  ]);
  targetBusinessIds.delete(businessId);
  if (targetBusinessIds.size === 0) return true;

  const callerAdminBusinessIds = new Set(
    db
      .select({ id: memberships.businessId })
      .from(memberships)
      .where(and(eq(memberships.userId, callerUserId), eq(memberships.role, "administrator")))
      .all()
      .map((r) => r.id),
  );
  for (const id of targetBusinessIds) {
    if (!callerAdminBusinessIds.has(id)) return false;
  }
  return true;
}

const DIRECT_LINK_DENIED =
  "This person also has access to other businesses, so their sign-in links can only be sent to their own email address.";

/**
 * Other businesses of the same account (same owner) that the caller administers.
 * Used to grant a new team member access to several businesses at once.
 */
export function listAccountBusinessesForInvite(businessId: string, adminUserId: string) {
  const db = getSystemDb();
  const current = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!current) return [];
  const ownerId = current.ownerUserId;
  const candidates = db
    .select({ id: businesses.id, name: businesses.name })
    .from(businesses)
    .where(and(
      ownerId ? eq(businesses.ownerUserId, ownerId) : eq(businesses.id, businessId),
      eq(businesses.archived, false),
      ne(businesses.status, "trash"),
    ))
    .all();
  return candidates
    .filter((b) => {
      const access = getBusinessAccess(b.id, adminUserId);
      return Boolean(access && access.membership.role === "administrator" && access.business.status === "active");
    })
    .sort((a, b) => (a.id === businessId ? -1 : b.id === businessId ? 1 : a.name.localeCompare(b.name)));
}

function resolveExtraBusinessIds(businessId: string, adminUserId: string, requested: string[] | undefined) {
  const extra = Array.from(new Set((requested ?? []).filter((id) => id && id !== businessId)));
  if (extra.length === 0) return [];
  const allowed = new Set(listAccountBusinessesForInvite(businessId, adminUserId).map((b) => b.id));
  for (const id of extra) {
    if (!allowed.has(id)) throw new Error("You can only give access to businesses you administer in this account.");
  }
  return extra;
}

/** Platform admins are never added to a business by a business admin. */
function isInvitableUser(target: { isSuperAdmin: boolean } | undefined, adminUserId: string) {
  if (!target?.isSuperAdmin) return true;
  const caller = getSystemDb().select({ isSuperAdmin: users.isSuperAdmin }).from(users).where(eq(users.id, adminUserId)).get();
  return Boolean(caller?.isSuperAdmin);
}

function assertInvitableUser(target: { isSuperAdmin: boolean } | undefined, adminUserId: string) {
  if (!isInvitableUser(target, adminUserId)) throw new Error("This email address can't be added to a business.");
}

function checkUserQuota(businessId: string, adminUserId: string, targetUserId: string) {
  const db = getSystemDb();
  const currentBusiness = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  const ownerId = currentBusiness?.ownerUserId || adminUserId;
  const ownerUser = db.select().from(users).where(eq(users.id, ownerId)).get();

  if (ownerUser && !ownerUser.isSuperAdmin) {
    const allOwnerBusinesses = db
      .select({ id: businesses.id })
      .from(businesses)
      .where(and(eq(businesses.ownerUserId, ownerId), ne(businesses.status, "trash")))
      .all();
    const bIds = allOwnerBusinesses.map((b) => b.id);
    if (bIds.length > 0) {
      const distinctMembers = db
        .select({ userId: memberships.userId })
        .from(memberships)
        .where(and(inArray(memberships.businessId, bIds), ne(memberships.userId, ownerId)))
        .all();
      const distinctSet = new Set(distinctMembers.map((m) => m.userId));
      if (!distinctSet.has(targetUserId) && distinctSet.size >= (ownerUser.maxUsers ?? 5)) {
        throw new Error(
          `You have reached your limit of ${ownerUser.maxUsers ?? 5} team members across your businesses. Contact your administrator to raise it.`
        );
      }
    }
  }
}

/**
 * Invite a team member by email and role only.
 * Dispatches an email with a secure registration link where the invited user
 * chooses their username and password.
 */
export async function inviteBusinessUser(
  businessId: string,
  adminUserId: string,
  input: {
    email: string;
    role?: "administrator" | "standard";
    modules?: ModuleKey[];
    capabilities?: ModuleCapabilitiesInput;
    requiresApproval?: boolean;
    sendEmail?: boolean;
    /** Extra businesses of the same account to grant the same access to. */
    businessIds?: string[];
  }
) {
  requireBusinessAdministratorAccess(businessId, adminUserId);
  const extraBusinessIds = resolveExtraBusinessIds(businessId, adminUserId, input.businessIds);

  const normalized = z.email().parse(input.email.trim().toLowerCase());
  const db = getSystemDb();
  const role = input.role || "standard";
  let modulesJson: string;
  let safeModules: ModuleKey[];

  if (input.capabilities && typeof input.capabilities === "object" && !Array.isArray(input.capabilities)) {
    const normalizedCaps = parseCapabilities(role, input.capabilities);
    modulesJson = JSON.stringify(normalizedCaps);
    safeModules = moduleKeys.filter((m) => normalizedCaps[m] && normalizedCaps[m].length > 0);
  } else {
    const modules = input.modules || ["sales"];
    safeModules = moduleKeys.filter((m) => modules.includes(m));
    modulesJson = JSON.stringify(safeModules);
  }
  if (role === "administrator") {
    // Admins get everything at runtime; store no Standard permissions so a later
    // switch to Standard starts empty instead of silently granting everything.
    modulesJson = "[]";
  } else if (safeModules.length === 0) {
    throw new Error("Give them access to at least one module.");
  }
  const shouldSendEmail = input.sendEmail !== false;

  let user = db.select().from(users).where(eq(users.email, normalized)).get();
  const userExisted = Boolean(user);
  const business = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  const signInUrl = `${getAppBaseUrl()}/login?redirect=${encodeURIComponent(`/b/${businessId}/overview`)}`;

  const invitable = isInvitableUser(user, adminUserId);
  // If user does not exist, check quota with placeholder or create user record
  const targetUserId = user && invitable ? user.id : randomUUID();

  // Enforce sub-user quota (before anything else, so a full team answers the same for every email)
  checkUserQuota(businessId, adminUserId, targetUserId);

  // The reply never says whether the email already had an account (or is a
  // platform admin's): every case returns the same shape. A platform admin's
  // email is quietly not added; the attempt is kept in the audit trail.
  if (!invitable) {
    recordAuditEvent({
      action: "member.invited",
      actorUserId: adminUserId,
      businessId,
      targetType: "user",
      targetId: user?.id ?? null,
      metadata: { targetEmail: normalized, role, refused: "platform_admin" },
    });
    return {
      // Same shape as a real invite; this id is never stored.
      userId: targetUserId,
      email: normalized,
      status: "invited" as const,
      inviteUrl: shouldSendEmail ? undefined : signInUrl,
      emailDelivery: { success: true } as { success: boolean; error?: string },
    };
  }

  if (!user) {
    const defaultName = normalized.split("@")[0] || "Team Member";
    const now = Date.now();

    getSystemSqlite().transaction(() => {
      db.insert(users)
        .values({
          id: targetUserId,
          name: defaultName,
          email: normalized,
          emailVerified: false,
          createdAt: new Date(now),
          updatedAt: new Date(now),
          isSuperAdmin: false,
          status: "active",
          maxBusinesses: 1,
          maxUsers: 1,
          isTenantAdmin: false,
          createdByUserId: adminUserId,
        })
        .run();

      db.insert(userSettings)
        .values({
          userId: targetUserId,
          themeFont: "inter",
          themeSize: "normal",
        })
        .run();
    })();

    user = db.select().from(users).where(eq(users.id, targetUserId)).get();
  }

  if (!user) throw new Error("Failed to initialize user record.");

  // Check if user is already a member of this business
  const existingMembership = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, user.id)))
    .get();

  if (existingMembership) {
    const isPending = !user.emailVerified;
    throw new Error(
      isPending
        ? "That user already has a pending invitation to this business. You can resend their invitation from the team list."
        : "That user already has access to this business."
    );
  }

  // Create membership
  const membershipId = randomUUID();
  const requiresApproval = role === "administrator" ? false : Boolean(input.requiresApproval);
  const grantedAt = new Date().toISOString();
  const memberUserId = user.id;
  getSystemSqlite().transaction(() => {
    db.insert(memberships)
      .values({ id: membershipId, businessId, userId: memberUserId, role, modulesJson, requiresApproval, createdAt: grantedAt })
      .run();
    const grantedExtra: string[] = [];
    for (const extraId of extraBusinessIds) {
      const already = db
        .select({ id: memberships.id })
        .from(memberships)
        .where(and(eq(memberships.businessId, extraId), eq(memberships.userId, memberUserId)))
        .get();
      if (already) continue;
      db.insert(memberships)
        .values({ id: randomUUID(), businessId: extraId, userId: memberUserId, role, modulesJson, requiresApproval, createdAt: grantedAt })
        .run();
      grantedExtra.push(extraId);
    }
    recordAuditEvent({
      action: "member.invited",
      actorUserId: adminUserId,
      businessId,
      targetType: "user",
      targetId: memberUserId,
      metadata: { targetEmail: normalized, role, modules: safeModules, alsoBusinessIds: grantedExtra, newAccount: !userExisted },
    });
  }).immediate();
  for (const extraId of extraBusinessIds) {
    recordActivity(extraId, {
      userId: adminUserId,
      action: "created",
      entityType: "user_access",
      entityId: memberUserId,
      entityNumber: user.name,
      summary: `Gave ${user.email} access as ${role}`,
      details: { targetUserId: memberUserId, targetEmail: user.email, role, modules: safeModules },
    });
  }

  const adminUser = db.select().from(users).where(eq(users.id, adminUserId)).get();
  const businessName = business?.name || "Business Workspace";

  // Check if user has already registered (has password and verified email)
  const existingAccount = db.select().from(authAccounts).where(eq(authAccounts.userId, user.id)).get();
  const isRegistered = Boolean(user.emailVerified && existingAccount?.password);

  let inviteUrl: string | undefined;
  let linkInstead = signInUrl;
  let emailDeliveryResult: { success: boolean; error?: string } = { success: true };

  if (isRegistered) {
    // Already registered: they sign in as usual. The link mode gets the sign-in
    // link, so the reply looks like any other invite.
    inviteUrl = shouldSendEmail ? undefined : signInUrl;
    if (shouldSendEmail || !inviteUrl) {
      const emailRes = await sendAccessGrantedEmail({
        to: user.email,
        userName: user.name,
        businessId,
        businessName,
        role: role === "administrator" ? "Administrator" : "Standard User",
      });
      emailDeliveryResult = emailRes.error ? { success: emailRes.success, error: emailRes.error } : { success: emailRes.success };
    }
  } else {
    // New or unverified user: generate setup invitation link
    const generatedUrl = generateInvitationLink(user.id, businessId, user.email);
    // A setup link goes back to the admin only in link mode, and only for
    // accounts this business manages; anyone else gets it by email and the
    // admin gets the sign-in link (same reply shape either way).
    const issuable = !userExisted || canIssueDirectCredentialLink(businessId, adminUserId, user.id);
    linkInstead = issuable ? generatedUrl : signInUrl;
    inviteUrl = shouldSendEmail ? undefined : linkInstead;
    if (shouldSendEmail || !issuable) {
      const token = (generatedUrl.match(/token=([a-f0-9]+)/) || [])[1];
      const emailRes = await sendInvitationEmail({
        to: user.email,
        businessId,
        businessName,
        inviterName: adminUser?.name || "Your team administrator",
        inviteToken: token,
      });
      emailDeliveryResult = emailRes.error ? { success: emailRes.success, error: emailRes.error } : { success: emailRes.success };
    }
  }

  recordActivity(businessId, {
    userId: adminUserId,
    action: "created",
    entityType: "user_access",
    entityId: user.id,
    entityNumber: user.name,
    summary: shouldSendEmail ? `Invited ${user.email} as ${role}` : `Created an invite link for ${user.email} as ${role}`,
    details: {
      targetUserId: user.id,
      targetEmail: user.email,
      role,
      modules: safeModules,
      emailDispatched: shouldSendEmail,
    },
  });

  // The email didn't go out: the administrator gets what a link would have been, to share it.
  if (shouldSendEmail && !emailDeliveryResult.success) inviteUrl = linkInstead;

  return {
    userId: user.id,
    email: user.email,
    status: "invited" as const,
    inviteUrl,
    // In link mode the admin asked for a link, not an email: any email sent to
    // an account elsewhere is a side effect and not reported.
    emailDelivery: shouldSendEmail ? emailDeliveryResult : { success: true },
  };
}


/**
 * Resend invitation email with a fresh secure token.
 */
export async function resendInvitation(businessId: string, adminUserId: string, targetUserId: string) {
  requireBusinessAdministratorAccess(businessId, adminUserId);

  const db = getSystemDb();
  const target = db.select().from(users).where(eq(users.id, targetUserId)).get();
  if (!target) throw new Error("User account was not found.");
  const membership = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, targetUserId)))
    .get();
  if (!membership) throw new Error("User is not a member of this business.");
  if (target.status === "suspended" || membership.status === "suspended") {
    throw new Error("Cannot resend invitation to a suspended account. Reactivate the user first.");
  }

  const existingAccount = db.select().from(authAccounts).where(eq(authAccounts.userId, target.id)).get();
  const isRegistered = Boolean(target.emailVerified && existingAccount?.password);
  if (isRegistered) {
    throw new Error("User has already completed account setup. You can send or copy a password reset link instead.");
  }

  const business = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  const adminUser = db.select().from(users).where(eq(users.id, adminUserId)).get();
  const businessName = business?.name || "Business Workspace";

  const inviteUrl = generateInvitationLink(target.id, businessId, target.email);
  const token = (inviteUrl.match(/token=([a-f0-9]+)/) || [])[1];
  const emailRes = await sendInvitationEmail({
    to: target.email,
    businessId,
    businessName,
    inviterName: adminUser?.name || "Your team administrator",
    inviteToken: token,
  });

  recordActivity(businessId, {
    userId: adminUserId,
    action: "updated",
    entityType: "user_access",
    entityId: target.id,
    entityNumber: target.email,
    summary: `Resent invitation email to ${target.email}`,
    details: { targetUserId: target.id, targetEmail: target.email },
  });
  recordAuditEventOrLog({
    action: "member.invite_resent",
    actorUserId: adminUserId,
    businessId,
    targetType: "user",
    targetId: target.id,
    metadata: { targetEmail: target.email, emailSent: emailRes.success },
  });

  return {
    success: true,
    inviteUrl: canIssueDirectCredentialLink(businessId, adminUserId, target.id) ? emailRes.actionUrl : undefined,
    emailDelivery: { success: emailRes.success, error: emailRes.error },
  };
}

/**
 * Create a direct invitation setup link for a pending team member without sending an email.
 */
export function createInvitationLinkForUser(businessId: string, adminUserId: string, targetUserId: string) {
  requireBusinessAdministratorAccess(businessId, adminUserId);

  const db = getSystemDb();
  const target = db.select().from(users).where(eq(users.id, targetUserId)).get();
  if (!target) throw new Error("User account was not found.");
  const membership = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, targetUserId)))
    .get();
  if (!membership) throw new Error("User is not a member of this business.");
  if (target.status === "suspended" || membership.status === "suspended") {
    throw new Error("Cannot create invitation link for a suspended account. Reactivate the user first.");
  }

  const existingAccount = db.select().from(authAccounts).where(eq(authAccounts.userId, target.id)).get();
  const isRegistered = Boolean(target.emailVerified && existingAccount?.password);
  if (isRegistered) {
    throw new Error("User has already completed account setup. You can send or copy a password reset link instead.");
  }
  if (!canIssueDirectCredentialLink(businessId, adminUserId, target.id)) throw new Error(DIRECT_LINK_DENIED);

  const inviteUrl = withAuditEvent(
    { action: "member.invite_link_created", actorUserId: adminUserId, businessId, targetType: "user", targetId: target.id, metadata: { targetEmail: target.email } },
    () => generateInvitationLink(target.id, businessId, target.email),
  );

  recordActivity(businessId, {
    userId: adminUserId,
    action: "updated",
    entityType: "user_access",
    entityId: target.id,
    entityNumber: target.email,
    summary: `Generated direct invitation link for ${target.email}`,
    details: { targetUserId: target.id, targetEmail: target.email },
  });

  return {
    success: true,
    inviteUrl,
  };
}

/**
 * Send password reset email directly to a team member.
 */
export async function sendPasswordResetForUser(businessId: string, adminUserId: string, targetUserId: string) {
  requireBusinessAdministratorAccess(businessId, adminUserId);

  const db = getSystemDb();
  const membership = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, targetUserId)))
    .get();
  if (!membership) throw new Error("User is not a member of this business.");

  const caller = db.select({ isSuperAdmin: users.isSuperAdmin }).from(users).where(eq(users.id, adminUserId)).get();
  const currentBusiness = db.select({ ownerUserId: businesses.ownerUserId }).from(businesses).where(eq(businesses.id, businessId)).get();
  if (targetUserId === currentBusiness?.ownerUserId && !caller?.isSuperAdmin) {
    throw new Error("Password reset emails cannot be triggered for the workspace owner.");
  }

  const target = db.select().from(users).where(eq(users.id, targetUserId)).get();
  if (!target) throw new Error("User account was not found.");
  if (target.isSuperAdmin && !caller?.isSuperAdmin) {
    throw new Error("Cannot issue password reset for a Super-Administrator account.");
  }
  if (target.status === "suspended" || membership.status === "suspended") {
    throw new Error("Cannot send password reset to a suspended account. Reactivate the user first.");
  }

  const { token } = createPasswordResetToken(target.email, businessId);
  const emailRes = await sendPasswordResetEmail({
    to: target.email,
    userName: target.name,
    resetToken: token,
    businessId,
  });

  recordActivity(businessId, {
    userId: adminUserId,
    action: "updated",
    entityType: "user_access",
    entityId: target.id,
    entityNumber: target.email,
    summary: `Sent password reset email to ${target.email}`,
    details: { targetUserId: target.id, targetEmail: target.email },
  });
  recordAuditEventOrLog({
    action: "member.password_reset_sent",
    actorUserId: adminUserId,
    businessId,
    targetType: "user",
    targetId: target.id,
    metadata: { targetEmail: target.email, emailSent: emailRes.success },
  });

  return {
    success: true,
    resetUrl: canIssueDirectCredentialLink(businessId, adminUserId, target.id) ? emailRes.actionUrl : undefined,
    emailDelivery: { success: emailRes.success, error: emailRes.error },
  };
}

/**
 * Create a direct password reset link for a team member without sending an email.
 */
export function createPasswordResetLinkForUser(businessId: string, adminUserId: string, targetUserId: string) {
  requireBusinessAdministratorAccess(businessId, adminUserId);

  const db = getSystemDb();
  const membership = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, targetUserId)))
    .get();
  if (!membership) throw new Error("User is not a member of this business.");

  const caller = db.select({ isSuperAdmin: users.isSuperAdmin }).from(users).where(eq(users.id, adminUserId)).get();
  const currentBusiness = db.select({ ownerUserId: businesses.ownerUserId }).from(businesses).where(eq(businesses.id, businessId)).get();
  if (targetUserId === currentBusiness?.ownerUserId && !caller?.isSuperAdmin) {
    throw new Error("Password reset links cannot be generated for the workspace owner.");
  }

  const target = db.select().from(users).where(eq(users.id, targetUserId)).get();
  if (!target) throw new Error("User account was not found.");
  if (target.isSuperAdmin && !caller?.isSuperAdmin) {
    throw new Error("Cannot generate password reset link for a Super-Administrator account.");
  }
  if (target.status === "suspended" || membership.status === "suspended") {
    throw new Error("Cannot create password reset link for a suspended account. Reactivate the user first.");
  }
  if (!canIssueDirectCredentialLink(businessId, adminUserId, target.id)) throw new Error(DIRECT_LINK_DENIED);

  const { link } = withAuditEvent(
    { action: "member.password_reset_link_created", actorUserId: adminUserId, businessId, targetType: "user", targetId: target.id, metadata: { targetEmail: target.email } },
    () => generatePasswordResetLink(target.email, businessId),
  );

  recordActivity(businessId, {
    userId: adminUserId,
    action: "updated",
    entityType: "user_access",
    entityId: target.id,
    entityNumber: target.email,
    summary: `Generated direct password reset link for ${target.email}`,
    details: { targetUserId: target.id, targetEmail: target.email },
  });

  return {
    success: true,
    resetUrl: link,
  };
}


/**
 * Suspend or reactivate a team member. This is a business-level suspension: it
 * applies to their membership in this business and in the account's other
 * businesses (same owner) that the caller administers — the same reach the
 * Users page has always shown. Their account itself (sign-in, other accounts'
 * businesses) is untouched: account-wide suspension belongs to the platform
 * admin, and a business admin can never lift it.
 */
export function toggleUserSuspension(
  businessId: string,
  adminUserId: string,
  targetUserId: string,
  status: "active" | "suspended"
) {
  // Suspending someone takes access away, so it works on a read-only account too; reactivating does not.
  requireBusinessAdministratorAccess(businessId, adminUserId, { allowReadOnly: status === "suspended" });
  if (status !== "active" && status !== "suspended") throw new Error("Invalid status.");

  if (targetUserId === adminUserId) {
    throw new Error("You cannot suspend your own administrator account.");
  }

  const db = getSystemDb();
  const membership = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, targetUserId)))
    .get();
  if (!membership) throw new Error("User is not a member of this business.");

  const caller = db.select({ isSuperAdmin: users.isSuperAdmin }).from(users).where(eq(users.id, adminUserId)).get();
  const currentBusiness = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (targetUserId === currentBusiness?.ownerUserId) {
    throw new Error("The business workspace owner cannot be suspended.");
  }

  const target = db.select().from(users).where(eq(users.id, targetUserId)).get();
  if (!target) throw new Error("User was not found.");
  if (target.isSuperAdmin && !caller?.isSuperAdmin) {
    throw new Error("Super-Administrator accounts cannot be suspended from a business workspace.");
  }
  if (status === "active" && target.status === "suspended") {
    throw new Error("The platform admin suspended this account. Only they can reactivate it.");
  }

  // This business, plus the account's other businesses the caller administers,
  // archived and deleted ones included: unarchiving or a platform admin's
  // restore must not hand the person access back.
  // (getBusinessAccess skips archived businesses, so membership is read directly.)
  const ownerId = currentBusiness?.ownerUserId;
  const accountBusinesses = ownerId
    ? db.select({ id: businesses.id, status: businesses.status, archived: businesses.archived }).from(businesses).where(eq(businesses.ownerUserId, ownerId)).all()
    : [];
  // Neither can be opened, so their activity log waits; the audit event names them.
  const archivedIds = new Set(accountBusinesses.filter((b) => b.archived || b.status === "trash").map((b) => b.id));
  const callerRoles = new Map(
    db.select({ businessId: memberships.businessId, role: memberships.role, status: memberships.status })
      .from(memberships)
      .where(eq(memberships.userId, adminUserId))
      .all()
      .map((m) => [m.businessId, m]),
  );
  const scope = new Set([businessId]);
  for (const other of accountBusinesses) {
    if (other.id === businessId || (other.status !== "active" && other.status !== "trash")) continue;
    const callerMembership = callerRoles.get(other.id);
    const administers =
      Boolean(caller?.isSuperAdmin) ||
      ownerId === adminUserId ||
      (callerMembership?.role === "administrator" && callerMembership.status === "active");
    if (administers) scope.add(other.id);
  }
  const targetMemberships = db
    .select({ businessId: memberships.businessId, status: memberships.status })
    .from(memberships)
    .where(and(eq(memberships.userId, targetUserId), inArray(memberships.businessId, [...scope])))
    .all();
  const changed = targetMemberships.filter((m) => m.status !== status).map((m) => m.businessId);

  getSystemSqlite().transaction(() => {
    db.update(memberships)
      .set({ status })
      .where(and(eq(memberships.userId, targetUserId), inArray(memberships.businessId, targetMemberships.map((m) => m.businessId))))
      .run();
    recordAuditEvent({
      action: status === "suspended" ? "member.suspended" : "member.reactivated",
      actorUserId: adminUserId,
      businessId,
      targetType: "user",
      targetId: targetUserId,
      metadata: { targetEmail: target.email, businessIds: targetMemberships.map((m) => m.businessId), changedBusinessIds: changed },
    });
  }).immediate();

  // Archived businesses cannot be opened, so their activity log waits; the audit event above names them.
  for (const affected of targetMemberships.filter((m) => !archivedIds.has(m.businessId))) {
    recordActivity(affected.businessId, {
      userId: adminUserId,
      action: "settings_changed",
      entityType: "user_access",
      entityId: targetUserId,
      entityNumber: target.name,
      summary: `${status === "suspended" ? "Suspended" : "Reactivated"} ${target.name} (${target.email})`,
      details: { targetUserId, newStatus: status },
    });
  }

  return { success: true, newStatus: status };
}

/**
 * Remove user membership from the business.
 */
export function removeBusinessUser(businessId: string, adminUserId: string, membershipId: string) {
  // Taking access away works on a read-only account too.
  requireBusinessAdministratorAccess(businessId, adminUserId, { allowReadOnly: true });

  const db = getSystemDb();
  const currentBusiness = db.select().from(businesses).where(eq(businesses.id, businessId)).get();

  const target = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.businessId, businessId)))
    .get();

  if (!target) throw new Error("Membership not found.");
  if (target.userId === adminUserId) throw new Error("Use another administrator to remove your own access.");
  if (target.userId === currentBusiness?.ownerUserId) {
    throw new Error("The business workspace owner cannot be removed from their business.");
  }

  const targetUser = db.select().from(users).where(eq(users.id, target.userId)).get();


  getSystemSqlite().transaction(() => {
    // 1. Delete membership
    db.delete(memberships).where(eq(memberships.id, membershipId)).run();
    recordAuditEvent({
      action: "member.removed",
      actorUserId: adminUserId,
      businessId,
      targetType: "user",
      targetId: target.userId,
      metadata: { targetEmail: targetUser?.email ?? null, role: target.role },
    });

    // 2. If target user has no other memberships and was never verified/registered, clean up unverified stub
    const remainingMemberships = db
      .select({ id: memberships.id })
      .from(memberships)
      .where(eq(memberships.userId, target.userId))
      .all();

    if (remainingMemberships.length === 0 && targetUser && !targetUser.emailVerified && !targetUser.isSuperAdmin) {
      const allInvites = db
        .select()
        .from(verifications)
        .where(like(verifications.identifier, "invite:%"))
        .all();
      for (const inv of allInvites) {
        try {
          const parsed = JSON.parse(inv.value);
          if (parsed.userId === target.userId) {
            db.delete(verifications).where(eq(verifications.id, inv.id)).run();
          }
        } catch {
          // ignore parse errors
        }
      }
      db.delete(authAccounts).where(eq(authAccounts.userId, target.userId)).run();
      db.delete(userSettings).where(eq(userSettings.userId, target.userId)).run();
      db.delete(users).where(eq(users.id, target.userId)).run();
    }
  })();

  recordActivity(businessId, {
    userId: adminUserId,
    action: "deleted",
    entityType: "user_access",
    entityId: target.userId,
    entityNumber: targetUser?.name || target.userId,
    summary: `Removed access for ${targetUser?.name || "user"} (${targetUser?.email || "email"}) from this business`,
    details: { targetUserId: target.userId },
  });

  return { success: true };
}

export function updateMembership(
  businessId: string,
  adminUserId: string,
  membershipId: string,
  role: "administrator" | "standard",
  modulesOrCapabilities: ModuleKey[] | ModuleCapabilitiesInput,
  requiresApproval?: boolean
) {
  requireBusinessAdministratorAccess(businessId, adminUserId);

  const target = getSystemDb()
    .select()
    .from(memberships)
    .where(and(eq(memberships.id, membershipId), eq(memberships.businessId, businessId)))
    .get();

  if (!target) throw new Error("Membership not found");
  if (target.userId === adminUserId) throw new Error("Use another administrator to change your own access.");

  const currentBusiness = getSystemDb().select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (target.userId === currentBusiness?.ownerUserId) {
    throw new Error("The business workspace owner must remain an administrator with full access.");
  }

  let modulesJson: string;
  let safeModules: ModuleKey[];

  if (role === "administrator") {
    // Administrators get everything at runtime; keep their standard permissions
    // and approval setting stored so switching back to Standard restores them.
    modulesJson = target.modulesJson;
    safeModules = [...moduleKeys];
  } else if (Array.isArray(modulesOrCapabilities)) {
    safeModules = moduleKeys.filter((module) => modulesOrCapabilities.includes(module));
    modulesJson = JSON.stringify(safeModules);
  } else if (typeof modulesOrCapabilities === "object" && modulesOrCapabilities !== null) {
    const normalizedCaps = parseCapabilities(role, modulesOrCapabilities);
    modulesJson = JSON.stringify(normalizedCaps);
    safeModules = moduleKeys.filter((m) => normalizedCaps[m] && normalizedCaps[m].length > 0);
  } else {
    safeModules = ["sales"];
    modulesJson = JSON.stringify(safeModules);
  }

  if (role === "standard" && safeModules.length === 0) {
    throw new Error("Give them access to at least one module.");
  }

  const nextRequiresApproval =
    role === "administrator"
      ? Boolean(target.requiresApproval)
      : requiresApproval !== undefined
        ? Boolean(requiresApproval)
        : Boolean(target.requiresApproval);

  const targetUser = getSystemDb().select().from(users).where(eq(users.id, target.userId)).get();
  withAuditEvent(
    {
      action: "member.access_changed",
      actorUserId: adminUserId,
      businessId,
      targetType: "user",
      targetId: target.userId,
      metadata: {
        targetEmail: targetUser?.email ?? null,
        from: { role: target.role, modules: parseModules(target.role, target.modulesJson), requiresApproval: Boolean(target.requiresApproval) },
        to: { role, modules: safeModules, requiresApproval: nextRequiresApproval },
      },
    },
    () => {
      getSystemDb()
        .update(memberships)
        .set({ role, modulesJson, requiresApproval: nextRequiresApproval })
        .where(eq(memberships.id, membershipId))
        .run();
    },
  );

  recordActivity(businessId, {
    userId: adminUserId,
    action: "settings_changed",
    entityType: "user_access",
    entityId: target.userId,
    entityNumber: targetUser?.name || target.userId,
    summary: `Updated access role to '${role}' for ${targetUser?.name || "user"} (${targetUser?.email || "email"})`,
    details: {
      targetUserId: target.userId,
      role,
      modules: safeModules,
      capabilities:
        typeof modulesOrCapabilities === "object" && !Array.isArray(modulesOrCapabilities)
          ? modulesOrCapabilities
          : undefined,
    },
  });
}

/**
 * Backward compatibility helper for direct user creation (used in legacy seeds/tests).
 */
export async function createAndAddBusinessUser(
  businessId: string,
  adminUserId: string,
  input: {
    name: string;
    email: string;
    password?: string;
    role?: "administrator" | "standard";
    modules?: ModuleKey[];
    capabilities?: ModuleCapabilitiesInput;
    requiresApproval?: boolean;
  }
) {
  requireBusinessAdministratorAccess(businessId, adminUserId);
  const normalized = z.email().parse(input.email.trim().toLowerCase());
  const name = input.name.trim();
  if (name.length < 2) throw new Error("Name must be at least 2 characters.");

  const db = getSystemDb();
  let user = db.select().from(users).where(eq(users.email, normalized)).get();

  if (!user) {
    const rawPassword = input.password?.trim() || crypto.randomBytes(6).toString("base64url");
    if (rawPassword.length < 8) throw new Error("Password must be at least 8 characters.");
    const hashedPassword = await hashPassword(rawPassword);
    const userId = randomUUID();
    const accountId = randomUUID();
    const now = Date.now();

    getSystemSqlite().transaction(() => {
      db.insert(users)
        .values({
          id: userId,
          name,
          email: normalized,
          emailVerified: true,
          createdAt: new Date(now),
          updatedAt: new Date(now),
          isSuperAdmin: false,
          status: "active",
          maxBusinesses: 1,
          maxUsers: 1,
          isTenantAdmin: false,
          createdByUserId: adminUserId,
        })
        .run();

      db.insert(authAccounts)
        .values({
          id: accountId,
          accountId: userId,
          providerId: "credential",
          userId,
          password: hashedPassword,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .run();

      db.insert(userSettings)
        .values({
          userId,
          themeFont: "inter",
          themeSize: "normal",
        })
        .run();
    })();

    user = db.select().from(users).where(eq(users.id, userId)).get();
  }

  if (!user) throw new Error("Failed to create user.");
  assertInvitableUser(user, adminUserId);

  checkUserQuota(businessId, adminUserId, user.id);

  const existing = db
    .select()
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, user.id)))
    .get();
  if (existing) throw new Error("That user already has access to this business.");

  const role = input.role || "standard";
  let modulesJson: string;
  let safeModules: ModuleKey[];

  if (input.capabilities && typeof input.capabilities === "object" && !Array.isArray(input.capabilities)) {
    const normalizedCaps = parseCapabilities(role, input.capabilities);
    modulesJson = JSON.stringify(normalizedCaps);
    safeModules = moduleKeys.filter((m) => normalizedCaps[m] && normalizedCaps[m].length > 0);
  } else {
    const modules = input.modules || ["sales"];
    safeModules = moduleKeys.filter((m) => modules.includes(m));
    modulesJson = JSON.stringify(safeModules);
  }

  const addedUser = user;
  withAuditEvent(
    { action: "member.added", actorUserId: adminUserId, businessId, targetType: "user", targetId: addedUser.id, metadata: { targetEmail: addedUser.email, role, modules: safeModules } },
    () => {
      db.insert(memberships)
        .values({
          id: randomUUID(),
          businessId,
          userId: addedUser.id,
          role,
          modulesJson,
          requiresApproval: role === "administrator" ? false : Boolean(input.requiresApproval),
          createdAt: new Date().toISOString(),
        })
        .run();
    },
  );

  recordActivity(businessId, {
    userId: adminUserId,
    action: "created",
    entityType: "user_access",
    entityId: user.id,
    entityNumber: user.name,
    summary: `Created and assigned team member ${user.name} (${user.email}) as ${role}`,
    details: { targetUserId: user.id, targetEmail: user.email, role, modules: safeModules },
  });

  return { userId: user.id, name: user.name, email: user.email };
}
