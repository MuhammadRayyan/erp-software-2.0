import crypto, { randomUUID } from "node:crypto";
import { and, eq, inArray, like } from "drizzle-orm";
import { hashPassword } from "better-auth/crypto";
import { getSystemDb, getSystemSqlite } from "@/core/db/system";
import {
  authAccounts,
  businesses,
  memberships,
  sessions,
  users,
  userSettings,
  verifications,
} from "@/core/db/system-schema";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { getAppBaseUrl } from "@/core/config/app-url";

type TokenKind = "invite" | "reset-password";

/**
 * Invite and reset tokens are stored only as a SHA-256 hash, so a copy of the
 * system database (backup, snapshot) cannot be used to take over an account.
 * The raw token exists only in the emailed/copied link.
 */
export function tokenIdentifier(kind: TokenKind, token: string) {
  return `${kind}:sha256:${crypto.createHash("sha256").update(token.trim()).digest("hex")}`;
}

/** Hashed identifier first; the plain form matches links issued before hashing was introduced. */
function tokenIdentifierCandidates(kind: TokenKind, token: string) {
  return [tokenIdentifier(kind, token), `${kind}:${token.trim()}`];
}

function findTokenRow(kind: TokenKind, token: string) {
  const db = getSystemDb();
  for (const identifier of tokenIdentifierCandidates(kind, token)) {
    const row = db.select().from(verifications).where(eq(verifications.identifier, identifier)).get();
    if (row) return row;
  }
  return undefined;
}

/** True once the user has a sign-in password (the single test for "has set up their account"). */
export function userHasPassword(userId: string) {
  return getSystemDb().select({ password: authAccounts.password }).from(authAccounts).where(eq(authAccounts.userId, userId)).all()
    .some((a) => Boolean(a.password));
}

/**
 * Invalidate every outstanding invite and reset link for a user. Call whenever
 * their password is set another way or their privileges change, so an old
 * link held by someone else can't be used to take the account over.
 */
export function revokeUserSignInLinks(userId: string) {
  const db = getSystemDb();
  for (const row of db.select().from(verifications).all()) {
    if (!row.identifier.startsWith("invite:") && !row.identifier.startsWith("reset-password:")) continue;
    try {
      if ((JSON.parse(row.value) as { userId?: string }).userId === userId) {
        db.delete(verifications).where(eq(verifications.id, row.id)).run();
      }
    } catch {
      // ignore malformed rows
    }
  }
}

function deleteToken(kind: TokenKind, token: string) {
  getSystemDb().delete(verifications).where(inArray(verifications.identifier, tokenIdentifierCandidates(kind, token))).run();
}


interface InvitationPayload {
  userId: string;
  /** null for an account-owner invite sent by the platform admin (no business yet). */
  businessId: string | null;
  email: string;
}

interface PasswordResetPayload {
  userId: string;
  email: string;
  businessId?: string;
}

/**
 * Generate a cryptographically secure token and persist in verification table.
 */
function createInvitationToken(userId: string, businessId: string | null, email: string): string {
  const token = crypto.randomBytes(32).toString("hex");
  const identifier = tokenIdentifier("invite", token);
  const now = Date.now();
  const expiresAt = now + 7 * 24 * 60 * 60 * 1000; // 7 days

  const payload: InvitationPayload = {
    userId,
    businessId,
    email: email.trim().toLowerCase(),
  };

  const db = getSystemDb();

  // Clear any existing invite tokens for this exact user and business
  const existingInvites = db
    .select()
    .from(verifications)
    .where(like(verifications.identifier, "invite:%"))
    .all();

  for (const inv of existingInvites) {
    try {
      const data = JSON.parse(inv.value) as InvitationPayload;
      if (data.userId === userId && (data.businessId ?? null) === businessId) {
        db.delete(verifications).where(eq(verifications.id, inv.id)).run();
      }
    } catch {
      // ignore parse error
    }
  }

  db.insert(verifications)
    .values({
      id: randomUUID(),
      identifier,
      value: JSON.stringify(payload),
      expiresAt: new Date(expiresAt),
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .run();

  return token;
}

/**
 * Generate a full invitation link with cryptographic token.
 */
export function generateInvitationLink(userId: string, businessId: string | null, email: string): string {
  const token = createInvitationToken(userId, businessId, email);
  const baseUrl = getAppBaseUrl();
  return `${baseUrl}/accept-invite?token=${encodeURIComponent(token)}`;
}

/**
 * Verify validity of an invitation token.
 */
/** A link issued by a business is dead while that business has suspended the person. */
function membershipSuspended(userId: string, businessId: string | null | undefined) {
  if (!businessId) return false;
  const row = getSystemDb()
    .select({ status: memberships.status })
    .from(memberships)
    .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, userId)))
    .get();
  return row?.status === "suspended";
}

export function verifyInvitationToken(token: string) {
  if (!token?.trim()) {
    return { valid: false, error: "Invitation token is required." };
  }

  const db = getSystemDb();
  const row = findTokenRow("invite", token);

  if (!row) {
    return { valid: false, error: "Invitation link is invalid or has expired." };
  }

  const expiresTime = row.expiresAt instanceof Date ? row.expiresAt.getTime() : Number(row.expiresAt);
  if (expiresTime <= Date.now()) {
    // Delete expired token
    db.delete(verifications).where(eq(verifications.id, row.id)).run();
    return { valid: false, error: "Invitation link has expired. Please request a new invitation from your administrator." };
  }

  try {
    const payload = JSON.parse(row.value) as InvitationPayload;
    const user = db.select().from(users).where(eq(users.id, payload.userId)).get();
    if (!user) {
      return { valid: false, error: "The associated user account was not found." };
    }
    if (user.status === "suspended" || membershipSuspended(user.id, payload.businessId)) {
      return { valid: false, error: "This account has been suspended. Please contact your system administrator." };
    }

    if (!payload.businessId) {
      return {
        valid: true,
        data: {
          userId: user.id,
          email: user.email,
          name: user.name,
          businessId: null as string | null,
          businessName: null as string | null,
          emailVerified: user.emailVerified,
        },
      };
    }

    const business = db.select().from(businesses).where(eq(businesses.id, payload.businessId)).get();
    if (!business || business.status === "trash") {
      return { valid: false, error: "The associated business was not found." };
    }

    return {
      valid: true,
      data: {
        userId: user.id,
        email: user.email,
        name: user.name,
        businessId: business.id as string | null,
        businessName: business.name as string | null,
        emailVerified: user.emailVerified,
      },
    };
  } catch {
    return { valid: false, error: "Failed to read invitation token data." };
  }
}

/**
 * Accept an invitation: Set username/full name, initial password, and activate account.
 */
export async function completeInvitation(token: string, name: string, password: string) {
  const verified = verifyInvitationToken(token);
  if (!verified.valid || !verified.data) {
    throw new Error(verified.error || "Invalid invitation token.");
  }

  const cleanName = name.trim();
  if (cleanName.length < 2) {
    throw new Error("Full name must be at least 2 characters long.");
  }
  if (!password || password.trim().length < 8) {
    throw new Error("Password must be at least 8 characters long.");
  }

  const { userId, businessId, email } = verified.data;
  // An invite only sets up an account that has no password yet. Once a password
  // exists (set by the user, an admin or a reset), old invite links are dead.
  if (userHasPassword(userId)) {
    deleteToken("invite", token);
    throw new Error("This account is already set up. Sign in, or use Forgot password.");
  }

  const hashedPassword = await hashPassword(password);
  const db = getSystemDb();
  const now = Date.now();

  getSystemSqlite().transaction(() => {
    // Single use: the token row must still exist inside this transaction.
    const removed = getSystemSqlite()
      .prepare(`DELETE FROM verification WHERE identifier IN (?, ?)`)
      .run(tokenIdentifier("invite", token), `invite:${token.trim()}`);
    if (removed.changes === 0) throw new Error("This invitation link has already been used.");

    // 1. Update user profile
    db.update(users)
      .set({
        name: cleanName,
        emailVerified: true,
        status: "active",
        updatedAt: new Date(now),
      })
      .where(eq(users.id, userId))
      .run();

    // 2. Insert or update credential account
    const existingAccount = db.select().from(authAccounts).where(eq(authAccounts.userId, userId)).get();
    if (existingAccount) {
      db.update(authAccounts)
        .set({
          password: hashedPassword,
          updatedAt: new Date(now),
        })
        .where(eq(authAccounts.id, existingAccount.id))
        .run();
    } else {
      db.insert(authAccounts)
        .values({
          id: randomUUID(),
          accountId: userId,
          providerId: "credential",
          userId,
          password: hashedPassword,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .run();
    }

    // 3. User settings defaults
    db.insert(userSettings)
      .values({
        userId,
        themeFont: "inter",
        themeSize: "normal",
      })
      .onConflictDoNothing()
      .run();

    // 4. Sign out any existing sessions for this user.
    db.delete(sessions).where(eq(sessions.userId, userId)).run();
  })();
  revokeUserSignInLinks(userId);

  if (businessId) {
    recordActivity(businessId, {
      userId,
      action: "updated",
      entityType: "user_access",
      entityId: userId,
      entityNumber: cleanName,
      summary: `Team member ${cleanName} (${email}) completed invitation registration and password setup`,
      details: { targetUserId: userId, email },
    });
  }

  return {
    userId,
    name: cleanName,
    email,
    businessId,
  };
}

/**
 * Generate a password reset token for a registered user.
 */
export function createPasswordResetToken(email: string, businessId?: string): { token: string; user: typeof users.$inferSelect } {
  const normalized = email.trim().toLowerCase();
  const db = getSystemDb();
  const user = db.select().from(users).where(eq(users.email, normalized)).get();

  if (!user) {
    throw new Error("No user account was found with that email address.");
  }
  if (user.status === "suspended") {
    throw new Error("This account has been suspended. Please contact your system administrator.");
  }

  const token = crypto.randomBytes(32).toString("hex");
  const identifier = tokenIdentifier("reset-password", token);
  const now = Date.now();
  const expiresAt = now + 24 * 60 * 60 * 1000; // 24 hours

  const payload: PasswordResetPayload = {
    userId: user.id,
    email: user.email,
    businessId,
  };

  // Clear existing reset tokens for this user
  const existingResets = db
    .select()
    .from(verifications)
    .where(like(verifications.identifier, "reset-password:%"))
    .all();

  for (const r of existingResets) {
    try {
      const data = JSON.parse(r.value) as PasswordResetPayload;
      if (data.userId === user.id) {
        db.delete(verifications).where(eq(verifications.id, r.id)).run();
      }
    } catch {
      // ignore
    }
  }

  db.insert(verifications)
    .values({
      id: randomUUID(),
      identifier,
      value: JSON.stringify(payload),
      expiresAt: new Date(expiresAt),
      createdAt: new Date(now),
      updatedAt: new Date(now),
    })
    .run();

  return { token, user };
}

/**
 * Generate a full password reset link with cryptographic token.
 */
export function generatePasswordResetLink(email: string, businessId?: string): { link: string; token: string; user: typeof users.$inferSelect } {
  const { token, user } = createPasswordResetToken(email, businessId);
  const baseUrl = getAppBaseUrl();
  const link = `${baseUrl}/reset-password?token=${encodeURIComponent(token)}`;
  return { link, token, user };
}

/**
 * Verify validity of a password reset token.
 */
export function verifyPasswordResetToken(token: string) {
  if (!token?.trim()) {
    return { valid: false, error: "Password reset token is required." };
  }

  const db = getSystemDb();
  const row = findTokenRow("reset-password", token);

  if (!row) {
    return { valid: false, error: "Password reset link is invalid or has already been used." };
  }

  const expiresTime = row.expiresAt instanceof Date ? row.expiresAt.getTime() : Number(row.expiresAt);
  if (expiresTime <= Date.now()) {
    db.delete(verifications).where(eq(verifications.id, row.id)).run();
    return { valid: false, error: "Password reset link has expired. Please request a new one." };
  }

  try {
    const payload = JSON.parse(row.value) as PasswordResetPayload;
    const user = db.select().from(users).where(eq(users.id, payload.userId)).get();
    if (!user) {
      return { valid: false, error: "User account no longer exists." };
    }
    if (user.status === "suspended" || membershipSuspended(user.id, payload.businessId)) {
      return { valid: false, error: "This account has been suspended. Please contact your system administrator." };
    }

    return {
      valid: true,
      data: {
        userId: user.id,
        email: user.email,
        name: user.name,
        businessId: payload.businessId,
      },
    };
  } catch {
    return { valid: false, error: "Failed to read password reset token data." };
  }
}

/**
 * Complete password reset with a new password.
 */
export async function completePasswordReset(token: string, newPassword: string) {
  const verified = verifyPasswordResetToken(token);
  if (!verified.valid || !verified.data) {
    throw new Error(verified.error || "Invalid password reset token.");
  }

  if (!newPassword || newPassword.trim().length < 8) {
    throw new Error("Password must be at least 8 characters long.");
  }

  const hashedPassword = await hashPassword(newPassword);
  const db = getSystemDb();
  const { userId, email, businessId } = verified.data;
  const now = Date.now();

  getSystemSqlite().transaction(() => {
    // 1. Update password
    const existing = db.select().from(authAccounts).where(eq(authAccounts.userId, userId)).get();
    if (existing) {
      db.update(authAccounts)
        .set({
          password: hashedPassword,
          updatedAt: new Date(now),
        })
        .where(eq(authAccounts.id, existing.id))
        .run();
    } else {
      db.insert(authAccounts)
        .values({
          id: randomUUID(),
          accountId: userId,
          providerId: "credential",
          userId,
          password: hashedPassword,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .run();
    }

    // 2. Ensure emailVerified is marked true (DO NOT overwrite suspension status)
    db.update(users)
      .set({ emailVerified: true, updatedAt: new Date(now) })
      .where(eq(users.id, userId))
      .run();

    // 3. Revoke all active sessions so user must log in with new password
    db.delete(sessions).where(eq(sessions.userId, userId)).run();

    // 4. Invalidate reset token
    deleteToken("reset-password", token);
  })();
  revokeUserSignInLinks(userId);

  if (businessId) {
    recordActivity(businessId, {
      userId,
      action: "updated",
      entityType: "user_access",
      entityId: userId,
      entityNumber: email,
      summary: `User ${email} successfully reset their password`,
      details: { targetUserId: userId, email },
    });
  }

  return { success: true, email };
}
