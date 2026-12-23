import { existsSync, rmSync, statSync } from "node:fs";
import crypto from "node:crypto";
import { and, desc, eq } from "drizzle-orm";
import { z } from "zod";
import { hashPassword } from "better-auth/crypto";
import { getBusinessPaths } from "@/core/db/paths";
import { closeBusinessConnection, openBusinessDatabase } from "@/core/db/business";
import { getSystemDb, getSystemSqlite } from "@/core/db/system";
import { removeRestorePointFiles } from "@/core/businesses/restore-point-service";
import {
  authAccounts,
  businesses,
  memberships,
  sessions,
  systemLogs,
  users,
} from "@/core/db/system-schema";
import { moduleKeys, parseAllowedModules, parseModules, type ModuleKey } from "@/core/permissions/permissions";
import {
  ACCOUNT_FEATURES,
  accountFeatureOverridesJson,
  allAccountFeatures,
  defaultAccountFeatures,
  isAccountFeatureKey,
  parseAccountFeatureOverrides,
  resolveAccountFeatures,
  type AccountFeatureKey,
  type AccountFeatures,
} from "@/core/permissions/account-features";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { recordAdminViewIfDue, recordAuditEvent, recordAuditEventOrLog } from "./audit-service";
import { noteJobEnqueued } from "@/core/jobs/runner";
import { logger } from "@/core/logger";
import { holdWaitingEInvoices } from "@/modules/einvoicing/outbox/unsent";
import {
  ACCOUNT_TYPES,
  accountTypeOf,
  DEFAULT_TRIAL_DAYS,
  isTrialLength,
  resolveAccountState,
  TRIAL_LENGTHS,
  trialEndsAtForLastDay,
  trialLastDayForLength,
  UNRESTRICTED_ACCOUNT,
  type AccountState,
  type AccountType,
  type TrialLength,
} from "./plans";

export function getBusinessStorageBytes(directoryKey: string): number {
  try {
    const paths = getBusinessPaths(directoryKey);
    let total = 0;
    if (existsSync(paths.database)) total += statSync(paths.database).size;
    if (existsSync(`${paths.database}-wal`)) total += statSync(`${paths.database}-wal`).size;
    if (existsSync(`${paths.database}-shm`)) total += statSync(`${paths.database}-shm`).size;
    return total;
  } catch {
    return 0;
  }
}

import { formatBytes } from "@/core/format";
import { getAppBaseUrl } from "@/core/config/app-url";
import { createPasswordResetToken, generateInvitationLink, revokeUserSignInLinks, userHasPassword } from "@/core/permissions/invitation-service";
import { sendAccountWelcomeEmail, sendPasswordResetEmail } from "@/modules/email/system-email-service";
import { getGlobalEmailConfigStatus } from "@/modules/email/email-driver";

const EMAIL_NOT_SET_UP = "Platform email isn't set up.";

/** False on a server with no mailbox (the dev log driver only prints emails to the console). */
export function isPlatformEmailLive() {
  return getGlobalEmailConfigStatus().configured;
}
export { formatBytes };

const trialDaysSchema = z
  .number()
  .int()
  .refine((days) => isTrialLength(days), `A trial lasts ${TRIAL_LENGTHS.slice(0, -1).join(", ")} or ${TRIAL_LENGTHS.at(-1)} days.`);

/** The user-row columns of an account of `type` (a trial runs `trialDays` from today). The read-only switch stays on. */
function accountTypeFields(type: AccountType, trialDays: TrialLength | undefined, currentStatus: string | null, now: number) {
  const readOnly = currentStatus === "read_only";
  if (type === "full") return { planKey: "custom" as const, trialEndsAt: null, accountStatus: readOnly ? ("read_only" as const) : ("active" as const) };
  return {
    planKey: "trial" as const,
    trialEndsAt: trialEndsAtForLastDay(trialLastDayForLength(trialDays ?? DEFAULT_TRIAL_DAYS, now)),
    accountStatus: readOnly ? ("read_only" as const) : ("trialing" as const),
  };
}

export const createTenantSchema = z
  .object({
    name: z.string().trim().min(2, "Name must be at least 2 characters."),
    email: z.string().trim().email("Invalid email address.").transform((val) => val.toLowerCase()),
    /** Email a link so the owner sets their own password (the dialog never does: it sends invites from the account page). */
    sendInvite: z.boolean().default(false),
    /** Optional: without a password or an invite the account is "Not invited" until one is sent. */
    password: z.string().min(8, "Password must be at least 8 characters.").optional(),
    maxBusinesses: z.coerce.number().int().min(1, "Max businesses must be at least 1.").default(3),
    maxUsers: z.coerce.number().int().min(1, "Max sub-users must be at least 1.").default(5),
    /** Omitted or every module = no limit. */
    modules: z.array(z.string()).optional(),
    /** Full (default) or Trial; either way the limits and modules are the ones above. */
    accountType: z.enum(ACCOUNT_TYPES).default("full"),
    /** Trial only: its length in days, today (Asia/Dubai) being day one. Default 15. */
    trialDays: trialDaysSchema.optional(),
  });

export type CreateTenantInput = z.input<typeof createTenantSchema>;

export type TenantSummaryRow = {
  id: string;
  name: string;
  email: string;
  status: "active" | "suspended";
  isSuperAdmin: boolean;
  isTenantAdmin: boolean;
  maxBusinesses: number;
  maxUsers: number;
  createdAt: number;
  businessCount: number;
  subUsersCount: number;
  storageBytes: number;
  storageFormatted: string;
  /** null = every module allowed */
  allowedModuleCount: number | null;
  /** Hasn't set a password yet. */
  invited: boolean;
  /** An invite was emailed or handed out (system v13 `invite_sent_at`); false with `invited` = "Not invited". */
  inviteSent: boolean;
  /** Account state (system v12): read-only. Every account is on Custom (system v15). */
  plan: AccountState;
};

export type AdminBusinessSummaryRow = {
  id: string;
  name: string;
  country: string;
  currency: string;
  directoryKey: string;
  status: "active" | "suspended" | "trash";
  archived: boolean;
  ownerUserId?: string | null;
  ownerName?: string | null;
  ownerEmail?: string | null;
  createdAt: string;
  lastOpenedAt: string | null;
  /** When its owner deleted it (status 'trash'); kept for restore. */
  deletedAt: string | null;
  /** Closed to everyone: being restored, or its data file is damaged. */
  maintenanceReason: string | null;
  admins: { name: string; email: string }[];
  storageFormatted: string;
  storageBytes: number;
  memberCount: number;
};

export type AdminOverviewStats = {
  clientTenantsCount: number;
  totalTenantsCount: number;
  activeTenantsCount: number;
  suspendedTenantsCount: number;
  totalBusinessesCount: number;
  totalUsersCount: number;
  totalStorageBytes: number;
  auditLogsCount: number;
};

export type AdminControlTab = "tenants" | "businesses" | "audit";

export type AdminSystemAuditLogRow = {
  id: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  userId: string | null;
  businessId: string | null;
  createdAt: string;
};

type AdminDirectorySnapshot = {
  allUsers: (typeof users.$inferSelect)[];
  allBusinesses: (typeof businesses.$inferSelect)[];
  userById: Map<string, typeof users.$inferSelect>;
  membersByBusinessId: Map<string, (typeof memberships.$inferSelect)[]>;
  firstAdminUserIdByBusinessId: Map<string, string>;
  adminsByBusinessId: Map<string, { name: string; email: string }[]>;
  ownedNonTrashByUser: Map<string, (typeof businesses.$inferSelect)[]>;
  legacyOwnedByUser: Map<string, (typeof businesses.$inferSelect)[]>;
  /** Client accounts: what the overview counts. */
  accountHolders: (typeof users.$inferSelect)[];
  /** Platform admins' own accounts: listed first on Accounts, never counted as clients. */
  platformAdminAccounts: (typeof users.$inferSelect)[];
  userIdsWithPassword: Set<string>;
};

function getCachedStorageBytes(
  directoryKey: string,
  cache: Map<string, number>,
): number {
  const existing = cache.get(directoryKey);
  if (existing !== undefined) return existing;
  const computed = getBusinessStorageBytes(directoryKey);
  cache.set(directoryKey, computed);
  return computed;
}

/**
 * Load system-wide users, businesses, and memberships in 3 bulk queries and
 * pre-index relationships in memory so Admin tabs never suffer N+1 queries.
 */
function loadAdminDirectorySnapshot(): AdminDirectorySnapshot {
  const db = getSystemDb();
  const allUsers = db.select().from(users).orderBy(desc(users.createdAt)).all();
  const allBusinesses = db.select().from(businesses).orderBy(desc(businesses.createdAt)).all();
  const allMemberships = db.select().from(memberships).all();
  const userIdsWithPassword = new Set(
    db.select({ userId: authAccounts.userId, password: authAccounts.password }).from(authAccounts).all()
      .filter((a) => Boolean(a.password))
      .map((a) => a.userId),
  );

  const userById = new Map<string, typeof users.$inferSelect>();
  for (const user of allUsers) {
    userById.set(user.id, user);
  }

  const membersByBusinessId = new Map<string, (typeof memberships.$inferSelect)[]>();
  const adminsByBusinessId = new Map<string, { name: string; email: string }[]>();
  const adminMembershipEntriesByBusinessId = new Map<string, (typeof memberships.$inferSelect)[]>();

  for (const membership of allMemberships) {
    const bucket = membersByBusinessId.get(membership.businessId) ?? [];
    bucket.push(membership);
    membersByBusinessId.set(membership.businessId, bucket);

    if (membership.role === "administrator") {
      const adminBucket = adminMembershipEntriesByBusinessId.get(membership.businessId) ?? [];
      adminBucket.push(membership);
      adminMembershipEntriesByBusinessId.set(membership.businessId, adminBucket);

      const adminUser = userById.get(membership.userId);
      if (adminUser) {
        const list = adminsByBusinessId.get(membership.businessId) ?? [];
        list.push({ name: adminUser.name, email: adminUser.email });
        adminsByBusinessId.set(membership.businessId, list);
      }
    }
  }

  const firstAdminUserIdByBusinessId = new Map<string, string>();
  for (const [businessId, adminEntries] of adminMembershipEntriesByBusinessId) {
    let earliest = adminEntries[0];
    for (let i = 1; i < adminEntries.length; i++) {
      if (adminEntries[i].createdAt.localeCompare(earliest.createdAt) < 0) {
        earliest = adminEntries[i];
      }
    }
    if (earliest) {
      firstAdminUserIdByBusinessId.set(businessId, earliest.userId);
    }
  }

  const ownedNonTrashByUser = new Map<string, (typeof businesses.$inferSelect)[]>();
  const legacyOwnedByUser = new Map<string, (typeof businesses.$inferSelect)[]>();

  for (const business of allBusinesses) {
    if (business.ownerUserId) {
      if (business.status !== "trash") {
        const list = ownedNonTrashByUser.get(business.ownerUserId) ?? [];
        list.push(business);
        ownedNonTrashByUser.set(business.ownerUserId, list);
      }
    } else {
      const firstAdminId = business.status === "trash" ? undefined : firstAdminUserIdByBusinessId.get(business.id);
      if (firstAdminId) {
        const list = legacyOwnedByUser.get(firstAdminId) ?? [];
        list.push(business);
        legacyOwnedByUser.set(firstAdminId, list);
      }
    }
  }

  // Client account holders: tenant admins, or users who own at least one business.
  // Sub-users / team members invited to a business without ownership or tenant admin rights are excluded.
  // Platform admins are listed separately (their own account, without limits).
  const accountHolders = allUsers.filter((u) => {
    if (u.isSuperAdmin) return false;
    if (u.isTenantAdmin) return true;
    if ((ownedNonTrashByUser.get(u.id)?.length ?? 0) > 0) return true;
    return (legacyOwnedByUser.get(u.id)?.length ?? 0) > 0;
  });

  return {
    allUsers,
    allBusinesses,
    userById,
    membersByBusinessId,
    firstAdminUserIdByBusinessId,
    adminsByBusinessId,
    ownedNonTrashByUser,
    legacyOwnedByUser,
    accountHolders,
    platformAdminAccounts: allUsers.filter((u) => u.isSuperAdmin),
    userIdsWithPassword,
  };
}

function buildTenantSummaryRows(
  snapshot: AdminDirectorySnapshot,
  storageCache: Map<string, number>,
): TenantSummaryRow[] {
  return [...snapshot.platformAdminAccounts, ...snapshot.accountHolders].map((u) => {
    const ownedBusinesses = snapshot.ownedNonTrashByUser.get(u.id) ?? [];
    const legacyOwned = snapshot.legacyOwnedByUser.get(u.id) ?? [];
    const combinedBusinesses = [...ownedBusinesses, ...legacyOwned];
    const uniqueBusinessIds = Array.from(new Set(combinedBusinesses.map((b) => b.id)));

    const subUserIds = new Set<string>();
    for (const bId of uniqueBusinessIds) {
      const bMembers = snapshot.membersByBusinessId.get(bId) ?? [];
      for (const m of bMembers) {
        if (m.userId !== u.id) {
          subUserIds.add(m.userId);
        }
      }
    }

    let storageBytes = 0;
    for (const b of combinedBusinesses) {
      storageBytes += getCachedStorageBytes(b.directoryKey, storageCache);
    }

    return {
      id: u.id,
      name: u.name,
      email: u.email,
      status: (u.status as "active" | "suspended") || "active",
      isSuperAdmin: Boolean(u.isSuperAdmin),
      isTenantAdmin: Boolean(u.isTenantAdmin),
      maxBusinesses: u.maxBusinesses ?? 3,
      maxUsers: u.maxUsers ?? 5,
      createdAt: u.createdAt instanceof Date ? u.createdAt.getTime() : Number(u.createdAt),
      businessCount: uniqueBusinessIds.length,
      subUsersCount: subUserIds.size,
      storageBytes,
      storageFormatted: formatBytes(storageBytes),
      allowedModuleCount: u.allowedModulesJson && !u.isSuperAdmin ? parseAllowedModules(u.allowedModulesJson).length : null,
      invited: !snapshot.userIdsWithPassword.has(u.id),
      inviteSent: Boolean(u.inviteSentAt),
      plan: u.isSuperAdmin ? UNRESTRICTED_ACCOUNT : resolveAccountState(u),
    };
  });
}

function buildBusinessSummaryRows(
  snapshot: AdminDirectorySnapshot,
  options: { includeStorageBytes: boolean; storageCache: Map<string, number> },
): AdminBusinessSummaryRow[] {
  return snapshot.allBusinesses.map((b) => {
    const admins = snapshot.adminsByBusinessId.get(b.id) ?? [];
    const memberCount = (snapshot.membersByBusinessId.get(b.id) ?? []).length;
    const storageBytes = options.includeStorageBytes
      ? getCachedStorageBytes(b.directoryKey, options.storageCache)
      : 0;
    const owner = b.ownerUserId ? snapshot.userById.get(b.ownerUserId) : undefined;

    return {
      id: b.id,
      name: b.name,
      country: b.country,
      currency: b.currency,
      directoryKey: b.directoryKey,
      status: b.status,
      archived: b.archived,
      ownerUserId: b.ownerUserId,
      ownerName: owner?.name ?? (admins[0]?.name ?? null),
      ownerEmail: owner?.email ?? (admins[0]?.email ?? null),
      createdAt: b.createdAt,
      lastOpenedAt: b.lastOpenedAt,
      deletedAt: b.status === "trash" ? b.deletedAt : null,
      maintenanceReason: b.maintenanceReason,
      admins,
      storageFormatted: formatBytes(storageBytes),
      storageBytes,
      memberCount,
    };
  });
}

function countSystemAuditLogs(): number {
  const row = getSystemSqlite()
    .prepare("SELECT COUNT(*) AS total FROM system_logs")
    .get() as { total: number } | undefined;
  return Number(row?.total ?? 0);
}

function buildAdminOverviewStats(
  snapshot: AdminDirectorySnapshot,
  storageCache: Map<string, number>,
  auditLogsCount: number,
): AdminOverviewStats {
  let clientTenantsCount = 0;
  let activeTenantsCount = 0;
  let suspendedTenantsCount = 0;
  for (const holder of snapshot.accountHolders) {
    if (!holder.isSuperAdmin) clientTenantsCount++;
    const status = (holder.status as "active" | "suspended") || "active";
    if (status === "active") activeTenantsCount++;
    else if (status === "suspended") suspendedTenantsCount++;
  }

  let totalStorageBytes = 0;
  for (const b of snapshot.allBusinesses) {
    totalStorageBytes += getCachedStorageBytes(b.directoryKey, storageCache);
  }

  return {
    clientTenantsCount,
    totalTenantsCount: snapshot.accountHolders.length,
    activeTenantsCount,
    suspendedTenantsCount,
    totalBusinessesCount: snapshot.allBusinesses.filter((b) => b.status !== "trash").length,
    totalUsersCount: snapshot.allUsers.length,
    totalStorageBytes,
    auditLogsCount,
  };
}

export function listTenantsWithStats(): TenantSummaryRow[] {
  const snapshot = loadAdminDirectorySnapshot();
  return buildTenantSummaryRows(snapshot, new Map<string, number>());
}

/**
 * List all platform businesses with pre-joined owner/admin/member stats in
 * 3 bulk queries (zero per-business N+1 membership/admin queries).
 */
export function listBusinessesWithStats(options?: {
  includeStorageBytes?: boolean;
}): AdminBusinessSummaryRow[] {
  const snapshot = loadAdminDirectorySnapshot();
  return buildBusinessSummaryRows(snapshot, {
    includeStorageBytes: options?.includeStorageBytes ?? true,
    storageCache: new Map<string, number>(),
  });
}

export function getAdminOverviewStats(): AdminOverviewStats {
  const snapshot = loadAdminDirectorySnapshot();
  return buildAdminOverviewStats(snapshot, new Map<string, number>(), countSystemAuditLogs());
}

export function getAdminPageData(tab: AdminControlTab): {
  stats: AdminOverviewStats;
  tenantRows: TenantSummaryRow[];
  businessRows: AdminBusinessSummaryRow[];
  auditLogs: AdminSystemAuditLogRow[];
} {
  const snapshot = loadAdminDirectorySnapshot();
  const storageCache = new Map<string, number>();

  let tenantRows: TenantSummaryRow[] = [];
  let businessRows: AdminBusinessSummaryRow[] = [];
  let auditLogs: AdminSystemAuditLogRow[] = [];
  let auditLogsCount: number;

  if (tab === "audit") {
    auditLogs = listSystemAuditLogs(100);
    auditLogsCount = Math.max(auditLogs.length, countSystemAuditLogs());
  } else {
    auditLogsCount = countSystemAuditLogs();
    if (tab === "tenants") {
      tenantRows = buildTenantSummaryRows(snapshot, storageCache);
    } else {
      businessRows = buildBusinessSummaryRows(snapshot, {
        includeStorageBytes: true,
        storageCache,
      });
    }
  }

  const stats = buildAdminOverviewStats(snapshot, storageCache, auditLogsCount);
  return { stats, tenantRows, businessRows, auditLogs };
}

export type TenantDetails = {
  user: {
    id: string;
    name: string;
    email: string;
    status: "active" | "suspended";
    isSuperAdmin: boolean;
    isTenantAdmin: boolean;
    maxBusinesses: number;
    maxUsers: number;
    createdAt: number;
    createdByUserId: string | null;
    /** null = every module allowed */
    allowedModules: ModuleKey[] | null;
    /** Hasn't set a password yet. */
    invited: boolean;
    /** An invite was emailed or handed out (system v13); false with `invited` = "Not invited". */
    inviteSent: boolean;
    /** Account state (system v12): read-only. Unrestricted for a platform admin. */
    plan: AccountState;
    /** Account features (system v13), resolved: defaults, then overrides, and off where the module is off. */
    features: AccountFeatures;
  };
  businesses: {
    id: string;
    name: string;
    country: string;
    currency: string;
    directoryKey: string;
    status: "active" | "suspended" | "trash";
    createdAt: string;
    lastOpenedAt: string | null;
    memberCount: number;
    storageFormatted: string;
    storageBytes: number;
  }[];
  subUsers: {
    membershipId: string;
    userId: string;
    name: string;
    email: string;
    status: "active" | "suspended";
    businessId: string;
    businessName: string;
    role: "administrator" | "standard";
    modules: string[];
  }[];
};

export function getTenantDetails(tenantUserId: string): TenantDetails | null {
  const db = getSystemDb();
  const user = db.select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!user) return null;

  const allBusinesses = db.select().from(businesses).all();
  const allMemberships = db.select().from(memberships).all();
  const allUsers = db.select().from(users).all();
  const userMap = new Map(allUsers.map((u) => [u.id, u]));

  // Businesses owned by this user
  const owned = allBusinesses.filter((b) => {
    if (b.ownerUserId === tenantUserId) return true;
    if (!b.ownerUserId) {
      const firstAdmin = allMemberships
        .filter((m) => m.businessId === b.id && m.role === "administrator")
        .sort((a, b) => a.createdAt.localeCompare(b.createdAt))[0];
      return firstAdmin?.userId === tenantUserId;
    }
    return false;
  });

  const businessList = owned.map((b) => {
    const members = allMemberships.filter((m) => m.businessId === b.id);
    const storageBytes = getBusinessStorageBytes(b.directoryKey);
    return {
      id: b.id,
      name: b.name,
      country: b.country,
      currency: b.currency,
      directoryKey: b.directoryKey,
      status: b.status,
      createdAt: b.createdAt,
      lastOpenedAt: b.lastOpenedAt,
      memberCount: members.length,
      storageFormatted: formatBytes(storageBytes),
      storageBytes,
    };
  });

  const subUsers: TenantDetails["subUsers"] = [];
  // A deleted business's team is kept for a restore but is not part of the account's team now.
  for (const b of owned.filter((business) => business.status !== "trash")) {
    const bMembers = allMemberships.filter((m) => m.businessId === b.id && m.userId !== tenantUserId);
    for (const m of bMembers) {
      const u = userMap.get(m.userId);
      if (u) {
        subUsers.push({
          membershipId: m.id,
          userId: u.id,
          name: u.name,
          email: u.email,
          // Suspended account-wide (platform admin) or in this business (its admins).
          status: u.status === "suspended" || m.status === "suspended" ? "suspended" : "active",
          businessId: b.id,
          businessName: b.name,
          role: m.role,
          modules: parseModules(m.role, m.modulesJson),
        });
      }
    }
  }

  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
      status: (user.status as "active" | "suspended") || "active",
      isSuperAdmin: Boolean(user.isSuperAdmin),
      isTenantAdmin: Boolean(user.isTenantAdmin),
      maxBusinesses: user.maxBusinesses ?? 3,
      maxUsers: user.maxUsers ?? 5,
      createdAt: user.createdAt instanceof Date ? user.createdAt.getTime() : Number(user.createdAt),
      createdByUserId: user.createdByUserId ?? null,
      // A platform admin's own account has every module and feature, without limits.
      allowedModules: user.allowedModulesJson && !user.isSuperAdmin ? parseAllowedModules(user.allowedModulesJson) : null,
      invited: !db.select().from(authAccounts).where(eq(authAccounts.userId, user.id)).all().some((a) => Boolean(a.password)),
      inviteSent: Boolean(user.inviteSentAt),
      plan: user.isSuperAdmin ? UNRESTRICTED_ACCOUNT : resolveAccountState(user),
      features: user.isSuperAdmin
        ? allAccountFeatures()
        : resolveAccountFeatures(user.accountFeaturesJson, user.allowedModulesJson ? parseAllowedModules(user.allowedModulesJson) : undefined),
    },
    businesses: businessList,
    subUsers,
  };
}

export async function createTenantAccount(
  rawInput: z.input<typeof createTenantSchema>,
  superAdminUserId: string
) {
  const input = createTenantSchema.parse(rawInput);
  const db = getSystemDb();
  const sqlite = getSystemSqlite();

  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin || !superAdmin.isSuperAdmin) {
    throw new Error("PERMISSION_DENIED: Only super-administrators can provision tenant accounts.");
  }

  const existing = sqlite.prepare(`SELECT 1 FROM "user" WHERE lower(trim("email")) = ?`).get(input.email);
  if (existing) {
    throw new Error(`DUPLICATE_EMAIL: A user with email '${input.email}' already exists.`);
  }

  // An invite wins over a password; with neither the account waits for an invite from its page.
  const hashedPassword = input.sendInvite || !input.password ? null : await hashPassword(input.password);
  const userId = crypto.randomUUID();
  const now = Date.now();
  const isoNow = new Date().toISOString();
  // Full or Trial: the limits and modules are the ones given here either way.
  const type = accountTypeFields(input.accountType, input.trialDays, null, now);
  const requested = input.modules ? moduleKeys.filter((m) => m === "settings" || input.modules!.includes(m)) : [...moduleKeys];
  const allowedJson = requested.length === moduleKeys.length ? null : JSON.stringify(requested);
  const allowed = allowedJson ? parseAllowedModules(allowedJson) : [...moduleKeys];
  const { maxBusinesses, maxUsers } = input;

  sqlite.transaction(() => {
    sqlite
      .prepare(`
        INSERT INTO user (
          id, name, email, emailVerified, createdAt, updatedAt,
          is_super_admin, status, max_businesses, max_users, is_tenant_admin, created_by_user_id, allowed_modules_json,
          plan_key, trial_ends_at, account_status
        ) VALUES (?, ?, ?, ?, ?, ?, 0, 'active', ?, ?, 1, ?, ?, ?, ?, ?)
      `)
      .run(
        userId, input.name, input.email, hashedPassword ? 1 : 0, now, now, maxBusinesses, maxUsers, superAdminUserId, allowedJson,
        type.planKey, type.trialEndsAt, type.accountStatus,
      );

    if (hashedPassword) {
      sqlite
        .prepare(`
          INSERT INTO account (id, accountId, providerId, userId, password, createdAt, updatedAt)
          VALUES (?, ?, 'credential', ?, ?, ?, ?)
        `)
        .run(crypto.randomUUID(), userId, userId, hashedPassword, now, now);
    }

    sqlite
      .prepare(`INSERT OR IGNORE INTO user_settings (user_id, theme_font, theme_size) VALUES (?, 'inter', 'normal')`)
      .run(userId);

    recordAuditEvent({
      action: "account.created",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: userId,
      at: isoNow,
      metadata: {
        targetEmail: input.email,
        name: input.name,
        maxBusinesses,
        maxUsers,
        modules: allowedJson ? allowed : "all",
        invite: input.sendInvite,
        type: input.accountType,
        ...(type.trialEndsAt ? { trialDays: input.trialDays ?? DEFAULT_TRIAL_DAYS, trialEndsAt: type.trialEndsAt } : {}),
      },
    });
  })();

  let invite: { link: string; emailSent: boolean; emailError?: string } | undefined;
  if (input.sendInvite) invite = await sendAccountInvite(userId);

  return {
    id: userId,
    name: input.name,
    email: input.email,
    maxBusinesses,
    maxUsers,
    accountType: input.accountType,
    trialEndsAt: type.trialEndsAt,
    status: "active" as const,
    invite,
  };
}

/** Email (or re-email) the set-your-password link to an account that hasn't signed in yet. */
async function sendAccountInvite(userId: string) {
  const user = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
  if (!user) throw new Error("Account not found.");
  if (user.status === "suspended") throw new Error("Reactivate the account before sending an invite.");
  const link = generateInvitationLink(user.id, null, user.email);
  const token = new URL(link).searchParams.get("token") ?? "";
  // A live invite link now exists: emailed, or shown to the platform admin to send themselves.
  getSystemDb().update(users).set({ inviteSentAt: new Date().toISOString() }).where(eq(users.id, user.id)).run();
  if (!isPlatformEmailLive()) return { link, emailSent: false, emailError: EMAIL_NOT_SET_UP };
  const sent = await sendAccountWelcomeEmail({ to: user.email, ownerName: user.name, inviteToken: token });
  return { link, emailSent: sent.success, emailError: sent.error };
}

export async function resendAccountInvite(tenantUserId: string, superAdminUserId: string) {
  const db = getSystemDb();
  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin?.isSuperAdmin) throw new Error("PERMISSION_DENIED: Only a platform admin can send invites.");
  const target = db.select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!target) throw new Error("Account not found.");
  if (userHasPassword(target.id)) throw new Error("This person has already set their password. Send a reset link instead.");
  const result = await sendAccountInvite(tenantUserId);
  recordAuditEventOrLog({
    action: "account.invite_sent",
    actorUserId: superAdminUserId,
    actorKind: "platform_admin",
    targetType: "user",
    targetId: target.id,
    metadata: { targetEmail: target.email, emailSent: result.emailSent },
  });
  return result;
}

/** Email a password reset link to an account (sent from the platform mailbox). */
export async function sendAccountPasswordReset(tenantUserId: string, superAdminUserId: string) {
  const db = getSystemDb();
  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin?.isSuperAdmin) throw new Error("PERMISSION_DENIED: Only a platform admin can send reset links.");
  const target = db.select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!target) throw new Error("Account not found.");
  if (!userHasPassword(target.id)) return { ...(await resendAccountInvite(tenantUserId, superAdminUserId)), kind: "invite" as const };
  const { token } = createPasswordResetToken(target.email);
  const sent = isPlatformEmailLive()
    ? await sendPasswordResetEmail({ to: target.email, userName: target.name, resetToken: token })
    : { success: false, error: EMAIL_NOT_SET_UP, actionUrl: `${getAppBaseUrl()}/reset-password?token=${encodeURIComponent(token)}` };
  recordAuditEventOrLog({
    action: "account.password_reset_sent",
    actorUserId: superAdminUserId,
    actorKind: "platform_admin",
    targetType: "user",
    targetId: target.id,
    metadata: { targetEmail: target.email, emailSent: sent.success },
  });
  return { link: sent.actionUrl, emailSent: sent.success, emailError: sent.error, kind: "reset" as const };
}

/** Account owners only: limits and modules apply to the businesses an owner holds. */
function requireAccountOwner(tenantUserId: string) {
  const tenant = getSystemDb().select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!tenant) throw new Error("Account holder not found.");
  if (tenant.isSuperAdmin) throw new Error("Platform admins have no limits.");
  if (!tenant.isTenantAdmin) throw new Error("Limits and modules apply to account owners only. This person is a team member.");
  return tenant;
}

/** Businesses (archived included) and distinct team members an owner holds. */
export function getOwnerUsage(ownerUserId: string) {
  const sqlite = getSystemSqlite();
  const businessCount = (sqlite
    .prepare(`SELECT COUNT(*) AS n FROM "businesses" WHERE "owner_user_id" = ? AND "status" != 'trash'`)
    .get(ownerUserId) as { n: number }).n;
  const teamCount = (sqlite
    .prepare(`
      SELECT COUNT(DISTINCT m."user_id") AS n FROM "business_memberships" m
      JOIN "businesses" b ON b."id" = m."business_id"
      WHERE b."owner_user_id" = ? AND b."status" != 'trash' AND m."user_id" != ?
    `)
    .get(ownerUserId, ownerUserId) as { n: number }).n;
  return { businesses: businessCount, teamMembers: teamCount };
}

/**
 * Sets an account owner's limits. A limit below what the account already uses
 * is allowed (nothing is removed; they just can't add more) but reported in
 * `belowUsage` and recorded in the audit event.
 */
export function updateTenantQuotas(
  tenantUserId: string,
  quotas: { maxBusinesses: number; maxUsers: number },
  superAdminUserId: string
) {
  const db = getSystemDb();
  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin || !superAdmin.isSuperAdmin) {
    throw new Error("PERMISSION_DENIED: Only super-administrators can update account limits.");
  }

  const tenant = requireAccountOwner(tenantUserId);

  if (!Number.isFinite(quotas.maxBusinesses) || !Number.isFinite(quotas.maxUsers)) {
    throw new Error("Enter whole numbers for the limits.");
  }
  const maxBusinesses = Math.min(1000, Math.max(1, Math.floor(quotas.maxBusinesses)));
  const maxUsers = Math.min(10000, Math.max(1, Math.floor(quotas.maxUsers)));
  const now = new Date().toISOString();

  const result = getSystemSqlite().transaction(() => {
    const usage = getOwnerUsage(tenantUserId);
    const belowUsage = usage.businesses > maxBusinesses || usage.teamMembers > maxUsers ? usage : null;
    db.update(users)
      .set({
        maxBusinesses,
        maxUsers,
        updatedAt: new Date(now),
      })
      .where(eq(users.id, tenantUserId))
      .run();

    recordAuditEvent({
      action: "account.limits_changed",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: now,
      metadata: {
        targetEmail: tenant.email,
        from: { maxBusinesses: tenant.maxBusinesses, maxUsers: tenant.maxUsers },
        to: { maxBusinesses, maxUsers },
        ...(belowUsage ? { belowUsage } : {}),
      },
    });
    return { belowUsage };
  }).immediate();

  return { success: true, maxBusinesses, maxUsers, belowUsage: result.belowUsage };
}

export function toggleTenantSuspension(
  tenantUserId: string,
  targetStatus: "active" | "suspended",
  superAdminUserId: string
) {
  const db = getSystemDb();
  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin || !superAdmin.isSuperAdmin) {
    throw new Error("PERMISSION_DENIED: Only super-administrators can suspend or reactivate accounts.");
  }

  const target = db.select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!target) {
    throw new Error("Target account was not found.");
  }

  if (target.isSuperAdmin) {
    throw new Error("CANNOT_SUSPEND_SUPER_ADMIN: Platform super-admin root account cannot be suspended.");
  }

  const now = new Date().toISOString();

  getSystemSqlite().transaction(() => {
    // 1. Update user status
    db.update(users)
      .set({
        status: targetStatus,
        updatedAt: new Date(now),
      })
      .where(eq(users.id, tenantUserId))
      .run();

    // 2. If suspending, immediately purge all active sessions to revoke access
    if (targetStatus === "suspended") {
      db.delete(sessions).where(eq(sessions.userId, tenantUserId)).run();
    }

    // 3. Record audit event
    recordAuditEvent({
      action: targetStatus === "suspended" ? "account.suspended" : "account.reactivated",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: now,
      metadata: { targetEmail: target.email, sessionsRevoked: targetStatus === "suspended" },
    });
  })();

  return { success: true, newStatus: targetStatus };
}

export async function resetTenantPassword(
  tenantUserId: string,
  newPassword: string,
  superAdminUserId: string
) {
  if (!newPassword || newPassword.length < 8) {
    throw new Error("WEAK_PASSWORD: Password must be at least 8 characters long.");
  }

  const db = getSystemDb();
  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin || !superAdmin.isSuperAdmin) {
    throw new Error("PERMISSION_DENIED: Only super-administrators can reset tenant passwords.");
  }

  const target = db.select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!target) {
    throw new Error("Target account was not found.");
  }

  const hashedPassword = await hashPassword(newPassword);
  const now = new Date().toISOString();

  getSystemSqlite().transaction(() => {
    // Invited accounts have no credential row yet: create it.
    const existing = db.select({ id: authAccounts.id }).from(authAccounts).where(eq(authAccounts.userId, tenantUserId)).get();
    if (existing) {
      db.update(authAccounts).set({ password: hashedPassword, updatedAt: new Date(now) }).where(eq(authAccounts.id, existing.id)).run();
    } else {
      db.insert(authAccounts)
        .values({
          id: crypto.randomUUID(),
          accountId: tenantUserId,
          providerId: "credential",
          userId: tenantUserId,
          password: hashedPassword,
          createdAt: new Date(now),
          updatedAt: new Date(now),
        })
        .run();
    }
    db.update(users).set({ emailVerified: true, updatedAt: new Date(now) }).where(eq(users.id, tenantUserId)).run();

    // Revoke all existing sessions so tenant must sign in with new credentials
    db.delete(sessions).where(eq(sessions.userId, tenantUserId)).run();

    recordAuditEvent({
      action: "account.password_reset",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: now,
      metadata: { targetEmail: target.email, sessionsRevoked: true },
    });
  })();
  revokeUserSignInLinks(tenantUserId);

  return { success: true };
}

export function listSystemAuditLogs(limit = 100) {
  const db = getSystemDb();
  const rows = db
    .select({
      id: systemLogs.id,
      level: systemLogs.level,
      message: systemLogs.message,
      userId: systemLogs.userId,
      businessId: systemLogs.businessId,
      createdAt: systemLogs.createdAt,
    })
    .from(systemLogs)
    .orderBy(desc(systemLogs.createdAt))
    .limit(limit)
    .all();
  const userIds = new Set(rows.map((r) => r.userId).filter(Boolean) as string[]);
  const businessIds = new Set(rows.map((r) => r.businessId).filter(Boolean) as string[]);
  const people = new Map(
    db.select({ id: users.id, name: users.name, email: users.email }).from(users).all()
      .filter((u) => userIds.has(u.id))
      .map((u) => [u.id, u]),
  );
  const names = new Map(
    db.select({ id: businesses.id, name: businesses.name }).from(businesses).all()
      .filter((b) => businessIds.has(b.id))
      .map((b) => [b.id, b.name]),
  );
  return rows.map((r) => ({
    ...r,
    actorName: r.userId ? people.get(r.userId)?.name ?? null : null,
    actorEmail: r.userId ? people.get(r.userId)?.email ?? null : null,
    businessName: r.businessId ? names.get(r.businessId) ?? null : null,
  }));
}

/**
 * Set which modules a tenant's businesses may use. Passing every module stores NULL
 * (no limit), so modules added to the product later are on by default.
 */
export function updateTenantModules(tenantUserId: string, modules: string[], superAdminUserId: string) {
  const db = getSystemDb();
  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin || !superAdmin.isSuperAdmin) {
    throw new Error("PERMISSION_DENIED: Only the platform admin can change module access.");
  }
  const existing = db.select().from(users).where(eq(users.id, tenantUserId)).get();
  if (existing?.isSuperAdmin) throw new Error("The platform admin always has every module.");
  const tenant = requireAccountOwner(tenantUserId);

  const allowed = moduleKeys.filter((m) => m === "settings" || modules.includes(m));
  const stored = allowed.length === moduleKeys.length ? null : JSON.stringify(allowed);
  const now = new Date().toISOString();

  getSystemSqlite().transaction(() => {
    db.update(users).set({ allowedModulesJson: stored, updatedAt: new Date(now) }).where(eq(users.id, tenantUserId)).run();
    recordAuditEvent({
      action: "account.modules_changed",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: now,
      metadata: {
        targetEmail: tenant.email,
        from: tenant.allowedModulesJson ? parseAllowedModules(tenant.allowedModulesJson) : "all",
        to: stored ? allowed : "all",
      },
    });
  })();

  // E-invoicing work held while the module was off resumes now, not at the next scan.
  if (allowed.includes("einvoicing")) wakeAccountJobs(tenantUserId);
  return { success: true, allowedModules: stored ? allowed : null };
}

/**
 * Records that a platform admin opened a business they are not a member of:
 * in the audit trail and in the business's own activity log, where its owner
 * sees it. At most once per admin and business every 30 minutes, throttled in
 * the database (so restarts and several processes don't repeat it). Opening
 * the business never fails because of this; a failed write is logged loudly.
 */
export function recordSuperAdminBusinessVisit(
  businessId: string,
  businessName: string,
  superAdmin: { id: string; email: string },
  options?: { ip?: string | null; now?: number },
) {
  let recorded = false;
  try {
    recorded = recordAdminViewIfDue({ adminUserId: superAdmin.id, businessId, ip: options?.ip, now: options?.now });
  } catch (error) {
    console.error(`[audit] AUDIT_WRITE_FAILED: platform admin ${superAdmin.email} opened business '${businessName}'`, error);
    return false;
  }
  if (!recorded) return false;
  const entry = recordActivity(businessId, {
    userId: superAdmin.id,
    action: "viewed",
    entityType: "platform_admin_access",
    entityId: businessId,
    summary: "Platform admin viewed this business",
    details: { platformAdminEmail: superAdmin.email },
    ipAddress: options?.ip && options.ip !== "unknown" ? options.ip : null,
    createdAt: options?.now ? new Date(options.now).toISOString() : undefined,
  });
  if (!entry) {
    console.error(`[audit] Could not add the platform admin visit to the activity log of business ${businessId}.`);
  }
  return true;
}

/** Suspend or reactivate one business (platform admin). */
export function setBusinessSuspension(businessId: string, targetStatus: "active" | "suspended", superAdminUserId: string) {
  const db = getSystemDb();
  const superAdmin = db.select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!superAdmin?.isSuperAdmin || superAdmin.status !== "active") {
    throw new Error("PERMISSION_DENIED: Only the platform admin can suspend businesses.");
  }
  if (targetStatus !== "active" && targetStatus !== "suspended") throw new Error("Invalid business target status.");
  const existing = db.select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!existing || existing.status === "trash") throw new Error("Target business was not found.");
  const now = new Date().toISOString();
  getSystemSqlite().transaction(() => {
    db.update(businesses).set({ status: targetStatus, updatedAt: now }).where(eq(businesses.id, businessId)).run();
    recordAuditEvent({
      action: targetStatus === "suspended" ? "business.suspended" : "business.reactivated",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      businessId,
      targetType: "business",
      targetId: businessId,
      at: now,
      metadata: { businessName: existing.name },
    });
  }).immediate();
  return { newStatus: targetStatus };
}

// ------------------------------------------------------------------ deleted businesses (system v14)

/** A business its owner deleted (status 'trash'), for the platform admin's restore, backup and purge. */
function requireDeletedBusiness(businessId: string) {
  const business = getSystemDb().select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!business) throw new Error("Business not found.");
  if (business.status !== "trash") throw new Error("This business is not deleted.");
  return business;
}

/**
 * Refuses a restore that would take the owner past their business or team
 * limit. A platform admin's own businesses have no limits.
 */
function assertRoomToRestore(deleted: typeof businesses.$inferSelect) {
  const owner = deleted.ownerUserId ? getSystemDb().select().from(users).where(eq(users.id, deleted.ownerUserId)).get() : undefined;
  if (!owner || owner.isSuperAdmin) return;
  const usage = getOwnerUsage(owner.id);
  if (usage.businesses >= owner.maxBusinesses) {
    throw new Error(
      `${owner.name} already has ${usage.businesses} of ${owner.maxBusinesses} ${owner.maxBusinesses === 1 ? "business" : "businesses"}. Raise the business limit to ${usage.businesses + 1}, then restore.`,
    );
  }
  // Its team comes back with it: people not already in another of the owner's businesses add to the team count.
  const returning = (getSystemSqlite()
    .prepare(`
      SELECT COUNT(DISTINCT m."user_id") AS n FROM "business_memberships" m
      WHERE m."business_id" = ? AND m."user_id" != ?
        AND m."user_id" NOT IN (
          SELECT o."user_id" FROM "business_memberships" o
          JOIN "businesses" b ON b."id" = o."business_id"
          WHERE b."owner_user_id" = ? AND b."status" != 'trash'
        )
    `)
    .get(deleted.id, owner.id, owner.id) as { n: number }).n;
  if (usage.teamMembers + returning > owner.maxUsers) {
    throw new Error(
      `Restoring brings back ${returning} team ${returning === 1 ? "member" : "members"}, and ${owner.name} has ${usage.teamMembers} of ${owner.maxUsers}. Raise the team member limit to ${usage.teamMembers + returning}, then restore.`,
    );
  }
}

/**
 * Gives a deleted business back to its owner, as it was (an archived one comes
 * back archived), team access included. It counts against the owner's limits
 * again, so it is refused while they are at their business or team limit:
 * raise the limit on the account first. Platform admin only.
 *
 * A restore never sends e-invoices (owner decision 2026-12-18): those that
 * were waiting to be sent are held for review first, in the business's own
 * database, before the business is active again. If that fails the business
 * stays deleted. Its e-invoicing settings and credentials are kept (it is the
 * same business, unlike a backup copy), and status checks of e-invoices
 * already with the provider continue.
 */
export function restoreDeletedBusiness(businessId: string, superAdminUserId: string) {
  requireActivePlatformAdmin(superAdminUserId, "restore deleted businesses");
  const db = getSystemDb();
  const sqlite = getSystemSqlite();
  const now = new Date().toISOString();
  // Checked before anything changes, and again in the transaction below.
  const candidate = requireDeletedBusiness(businessId);
  assertRoomToRestore(candidate);
  // Opening the database also brings it up to date if it missed a schema update while deleted.
  // The runner never processes a deleted business, so nothing is sent between this and the restore.
  const businessSqlite = openBusinessDatabase(candidate.directoryKey).sqlite;
  const einvoicing = holdWaitingEInvoices(businessSqlite, {
    reason: "Business restored: not sent. Review before sending.",
    jobReason: "Cancelled: business restored after it was deleted",
    jobs: "sending",
  }, new Date(now));

  const business = sqlite.transaction(() => {
    const deleted = requireDeletedBusiness(businessId);
    assertRoomToRestore(deleted);
    db.update(businesses)
      .set({ status: "active", deletedAt: null, deletedByUserId: null, updatedAt: now })
      .where(eq(businesses.id, businessId))
      .run();
    recordAuditEvent({
      action: "business.restored",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      businessId,
      targetType: "business",
      targetId: businessId,
      at: now,
      metadata: {
        businessName: deleted.name,
        ownerUserId: deleted.ownerUserId,
        deletedAt: deleted.deletedAt,
        archived: deleted.archived,
        einvoicesHeld: einvoicing.heldDocuments,
      },
    });
    return deleted;
  }).immediate();

  // Its own activity log says so too.
  try {
    recordActivity(businessId, {
      userId: superAdminUserId,
      action: "restored",
      entityType: "business",
      entityId: businessId,
      summary: "Platform admin restored this business after it was deleted",
      details: { deletedAt: business.deletedAt, einvoicesHeld: einvoicing.heldDocuments },
      sqlite: businessSqlite,
      createdAt: now,
    });
  } catch (error) {
    logger.error("[restoreDeletedBusiness] activity log entry not written", { businessId, userId: superAdminUserId, error });
  }
  noteJobEnqueued(businessId);
  return { archived: business.archived, einvoicesHeld: einvoicing.heldDocuments };
}

/**
 * Removes a deleted business for good: its row, memberships and files. Only
 * from Deleted, only the platform admin, confirmed by typing its name.
 */
export function purgeDeletedBusiness(businessId: string, confirmName: string, superAdminUserId: string) {
  requireActivePlatformAdmin(superAdminUserId, "permanently delete businesses");
  const now = new Date().toISOString();
  // Checked and removed in one write transaction, so a restore from another
  // process in between can never be followed by removing a live business's files.
  const business = getSystemSqlite().transaction(() => {
    const deleted = requireDeletedBusiness(businessId);
    if ((confirmName ?? "").trim() !== deleted.name.trim()) throw new Error("Type the business name exactly to delete it.");
    const removed = getSystemDb().delete(businesses).where(and(eq(businesses.id, businessId), eq(businesses.status, "trash"))).run();
    if (removed.changes !== 1) throw new Error("This business is not deleted.");
    recordAuditEvent({
      action: "business.purged",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      businessId,
      targetType: "business",
      targetId: businessId,
      at: now,
      metadata: { businessName: deleted.name, ownerUserId: deleted.ownerUserId, deletedAt: deleted.deletedAt },
    });
    return deleted;
  }).immediate();
  closeBusinessConnection(business.directoryKey);
  rmSync(getBusinessPaths(business.directoryKey).directory, { recursive: true, force: true });
  removeRestorePointFiles(business.directoryKey);
}

// ------------------------------------------------------------------ read-only accounts (system v12)

/** Queued background work of an account that may run again starts without waiting for the next scan. */
function wakeAccountJobs(ownerUserId: string) {
  const owned = getSystemDb().select({ id: businesses.id }).from(businesses).where(eq(businesses.ownerUserId, ownerUserId)).all();
  for (const business of owned) noteJobEnqueued(business.id);
}

export const accountTypeInputSchema = z.object({
  accountType: z.enum(ACCOUNT_TYPES),
  /** Trial only: a new length from today (Asia/Dubai), which also extends an ended trial. Default 15. */
  trialDays: trialDaysSchema.optional(),
});

function accountTypeSnapshot(row: { planKey: string; trialEndsAt: string | null; accountStatus: string }) {
  return {
    type: accountTypeOf(row.planKey),
    ...(row.planKey === "trial" && row.trialEndsAt ? { trialEndsAt: row.trialEndsAt, trialLastDay: resolveAccountState(row).trialLastDay } : {}),
    accountStatus: row.accountStatus,
  };
}

/**
 * Makes an account Full or Trial, or sets a trial's length again from today
 * (which extends it, an ended one included). Full clears the trial's end. An
 * ended trial turned Full or extended is writable again, unless the platform
 * admin's read-only switch is on: that stays as it is. Limits, modules and
 * features are untouched. A platform admin's own account is never a trial.
 * Recorded as `account.type_changed`, or `account.trial_changed` for a new
 * length; nothing is written when nothing changes.
 */
export function setAccountType(
  tenantUserId: string,
  rawInput: z.input<typeof accountTypeInputSchema>,
  superAdminUserId: string,
  now: number = Date.now(),
) {
  requireActivePlatformAdmin(superAdminUserId, "change an account's type");
  const input = accountTypeInputSchema.parse(rawInput);
  const target = getSystemDb().select().from(users).where(eq(users.id, tenantUserId)).get();
  if (target?.isSuperAdmin) throw new Error("A platform admin's own account can't be a trial.");
  const tenant = requireAccountOwner(tenantUserId);
  const fields = accountTypeFields(input.accountType, input.trialDays, tenant.accountStatus, now);
  const changed = fields.planKey !== tenant.planKey || fields.trialEndsAt !== tenant.trialEndsAt || fields.accountStatus !== tenant.accountStatus;
  if (!changed) return { changed: false, state: resolveAccountState(tenant, now) };

  const iso = new Date(now).toISOString();
  const state = getSystemSqlite().transaction(() => {
    getSystemDb().update(users).set({ ...fields, updatedAt: new Date(now) }).where(eq(users.id, tenantUserId)).run();
    const after = { ...tenant, ...fields };
    recordAuditEvent({
      action: accountTypeOf(tenant.planKey) === input.accountType ? "account.trial_changed" : "account.type_changed",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: iso,
      metadata: {
        targetEmail: tenant.email,
        from: accountTypeSnapshot(tenant),
        to: accountTypeSnapshot(after),
        ...(fields.planKey === "trial" ? { trialDays: input.trialDays ?? DEFAULT_TRIAL_DAYS } : {}),
      },
    });
    return resolveAccountState(after, now);
  }).immediate();
  if (!state.readOnly) wakeAccountJobs(tenantUserId);
  return { changed: true, state };
}

/**
 * Switches an account to read-only (every business of it: view, reports, PDFs
 * and backups only) or back. Back means "trialing" on a trial and "active"
 * otherwise; a trial whose last day has passed stays read-only until it is
 * extended (the returned state says so).
 */
export function setAccountReadOnly(tenantUserId: string, readOnly: boolean, superAdminUserId: string, now: number = Date.now()) {
  requireActivePlatformAdmin(superAdminUserId, "change an account");
  const tenant = requireAccountOwner(tenantUserId);
  const accountStatus = readOnly ? "read_only" : tenant.planKey === "trial" ? "trialing" : "active";
  const iso = new Date(now).toISOString();
  const state = getSystemSqlite().transaction(() => {
    getSystemDb().update(users).set({ accountStatus, updatedAt: new Date(now) }).where(eq(users.id, tenantUserId)).run();
    recordAuditEvent({
      action: readOnly ? "account.read_only" : "account.writable",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: iso,
      metadata: { targetEmail: tenant.email, from: tenant.accountStatus, to: accountStatus },
    });
    return resolveAccountState({ ...tenant, accountStatus }, now);
  }).immediate();
  if (!state.readOnly) wakeAccountJobs(tenantUserId);
  return state;
}


// ------------------------------------------------------------------ account setup (system v13)

/** An active platform admin, for the account functions below. */
function requireActivePlatformAdmin(superAdminUserId: string, what: string) {
  const admin = getSystemDb().select().from(users).where(eq(users.id, superAdminUserId)).get();
  if (!admin?.isSuperAdmin || admin.status !== "active") {
    throw new Error(`PERMISSION_DENIED: Only the platform admin can ${what}.`);
  }
  return admin;
}

/**
 * Switches account features on or off (see core/permissions/account-features).
 * `features` may name some or all features; unknown keys are ignored. Only what
 * differs from the defaults is stored. Editable on every plan. Nothing is
 * written (and nothing audited) when nothing changes.
 */
export function updateAccountFeatures(
  tenantUserId: string,
  features: Record<string, boolean>,
  superAdminUserId: string,
) {
  requireActivePlatformAdmin(superAdminUserId, "change an account's features");
  const existing = getSystemDb().select().from(users).where(eq(users.id, tenantUserId)).get();
  if (existing?.isSuperAdmin) throw new Error("The platform admin always has every feature.");
  const tenant = requireAccountOwner(tenantUserId);

  const before = { ...defaultAccountFeatures(), ...parseAccountFeatureOverrides(tenant.accountFeaturesJson) };
  const after = { ...before };
  for (const [key, enabled] of Object.entries(features)) {
    if (isAccountFeatureKey(key) && typeof enabled === "boolean") after[key] = enabled;
  }
  const changed = ACCOUNT_FEATURES.map((feature) => feature.key as AccountFeatureKey).filter((key) => before[key] !== after[key]);
  if (changed.length === 0) return { changed: false, features: after };

  const stored = accountFeatureOverridesJson(after);
  const now = new Date().toISOString();
  getSystemSqlite().transaction(() => {
    getSystemDb().update(users).set({ accountFeaturesJson: stored, updatedAt: new Date(now) }).where(eq(users.id, tenantUserId)).run();
    recordAuditEvent({
      action: "account.features_changed",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: now,
      metadata: {
        targetEmail: tenant.email,
        from: Object.fromEntries(changed.map((key) => [key, before[key]])),
        to: Object.fromEntries(changed.map((key) => [key, after[key]])),
      },
    });
  }).immediate();
  return { changed: true, features: after };
}

export const accountOwnerSchema = z.object({
  name: z.string().trim().min(2, "Name must be at least 2 characters."),
  email: z.string().trim().toLowerCase().pipe(z.string().email("Enter a valid email address.")),
});

/**
 * Changes the account holder's name and sign-in email. A new email must not
 * belong to anyone else; outstanding invite and reset links (sent to the old
 * address) stop working, and an account that hasn't set a password goes back
 * to "Not invited" until an invite goes to the new address.
 */
export function updateAccountOwner(
  tenantUserId: string,
  rawInput: z.input<typeof accountOwnerSchema>,
  superAdminUserId: string,
) {
  requireActivePlatformAdmin(superAdminUserId, "edit an account");
  const input = accountOwnerSchema.parse(rawInput);
  const target = getSystemDb().select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!target) throw new Error("Account not found.");
  if (target.isSuperAdmin) throw new Error("Platform admins are edited on the admins page.");
  if (!target.isTenantAdmin) throw new Error("This person is a team member, not an account holder.");

  const emailChanged = input.email !== target.email.trim().toLowerCase();
  const nameChanged = input.name !== target.name;
  if (!emailChanged && !nameChanged) return { changed: false };

  const now = new Date().toISOString();
  const sqlite = getSystemSqlite();
  sqlite.transaction(() => {
    if (emailChanged) {
      const taken = sqlite
        .prepare(`SELECT 1 FROM "user" WHERE lower(trim("email")) = ? AND "id" != ?`)
        .get(input.email, tenantUserId);
      if (taken) throw new Error(`DUPLICATE_EMAIL: A user with email '${input.email}' already exists.`);
    }
    const hasPassword = userHasPassword(tenantUserId);
    getSystemDb()
      .update(users)
      .set({
        name: input.name,
        email: input.email,
        ...(emailChanged && !hasPassword ? { inviteSentAt: null } : {}),
        updatedAt: new Date(now),
      })
      .where(eq(users.id, tenantUserId))
      .run();
    // Links already emailed to the old address must not open the account, and
    // whoever is signed in signs in again with the new email.
    if (emailChanged) {
      revokeUserSignInLinks(tenantUserId);
      getSystemDb().delete(sessions).where(eq(sessions.userId, tenantUserId)).run();
    }
    recordAuditEvent({
      action: "account.owner_updated",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: now,
      metadata: {
        targetEmail: input.email,
        from: { ...(nameChanged ? { name: target.name } : {}), ...(emailChanged ? { email: target.email } : {}) },
        to: { ...(nameChanged ? { name: input.name } : {}), ...(emailChanged ? { email: input.email } : {}) },
        ...(emailChanged ? { signInLinksRevoked: true, sessionsRevoked: true } : {}),
      },
    });
  }).immediate();
  return { changed: true };
}

/**
 * Businesses that keep an account from being deleted: every business it owns
 * that is still there (archived, suspended and deleted-but-kept included), and businesses
 * without an owner where it is the first administrator (accounts from before
 * owners were recorded).
 */
function businessesBlockingAccountDelete(tenantUserId: string) {
  const sqlite = getSystemSqlite();
  return (sqlite
    .prepare(`
      SELECT b."id", b."name", b."status" FROM "businesses" b
      WHERE (
        b."owner_user_id" = ?
        OR (b."owner_user_id" IS NULL AND (
          SELECT m."user_id" FROM "business_memberships" m
          WHERE m."business_id" = b."id" AND m."role" = 'administrator'
          ORDER BY m."created_at" ASC LIMIT 1
        ) = ?)
      )
    `)
    .all(tenantUserId, tenantUserId)) as { id: string; name: string; status: string }[];
}

/**
 * Team members an account created that belong to no business any more: those
 * it created, and those they created in turn. Never platform admins or other
 * account holders, and never anyone still in a business (of any account).
 */
function orphanedTeamUsersOf(tenantUserId: string) {
  const sqlite = getSystemSqlite();
  const creators = [tenantUserId];
  const found = new Map<string, string>();
  while (creators.length) {
    const creator = creators.shift()!;
    const rows = sqlite
      .prepare(`
        SELECT u."id", u."email" FROM "user" u
        WHERE u."created_by_user_id" = ? AND u."id" != ?
          AND COALESCE(u."is_super_admin", 0) = 0 AND COALESCE(u."is_tenant_admin", 0) = 0
          AND NOT EXISTS (SELECT 1 FROM "business_memberships" m WHERE m."user_id" = u."id")
      `)
      .all(creator, tenantUserId) as { id: string; email: string }[];
    for (const row of rows) {
      if (found.has(row.id)) continue;
      found.set(row.id, row.email);
      creators.push(row.id);
    }
  }
  return [...found].map(([id, email]) => ({ id, email }));
}

/**
 * Permanently deletes an account holder: their user row (sessions, sign-in
 * and settings go with it) and the team members they created that no longer
 * belong to any business. Refused while the account still owns a business,
 * for platform admins and for yourself. `confirmEmail` must equal the
 * account's email.
 */
export function deleteAccount(tenantUserId: string, confirmEmail: string, superAdminUserId: string) {
  requireActivePlatformAdmin(superAdminUserId, "delete accounts");
  if (tenantUserId === superAdminUserId) throw new Error("You can't delete your own account.");
  const target = getSystemDb().select().from(users).where(eq(users.id, tenantUserId)).get();
  if (!target) throw new Error("Account not found.");
  if (target.isSuperAdmin) throw new Error("Platform admins can't be deleted here. Remove them on the admins page first.");
  if (!target.isTenantAdmin) throw new Error("This person is a team member, not an account holder.");
  if ((confirmEmail ?? "").trim().toLowerCase() !== target.email.trim().toLowerCase()) {
    throw new Error("Type the account's email exactly to delete it.");
  }

  const now = new Date().toISOString();
  const sqlite = getSystemSqlite();
  const result = sqlite.transaction(() => {
    const blocking = businessesBlockingAccountDelete(tenantUserId);
    if (blocking.length) {
      const deleted = blocking.filter((b) => b.status === "trash").length;
      throw new Error(
        `This account still owns ${blocking.length} ${blocking.length === 1 ? "business" : "businesses"}${deleted ? ` (${deleted} deleted, kept for restore)` : ""}. Delete ${blocking.length === 1 ? "it" : "them"} permanently first.`,
      );
    }
    const teamUsers = orphanedTeamUsersOf(tenantUserId);
    for (const id of [...teamUsers.map((u) => u.id), tenantUserId]) {
      revokeUserSignInLinks(id);
      getSystemDb().delete(users).where(eq(users.id, id)).run();
    }
    recordAuditEvent({
      action: "account.deleted",
      actorUserId: superAdminUserId,
      actorKind: "platform_admin",
      targetType: "user",
      targetId: tenantUserId,
      at: now,
      metadata: {
        targetEmail: target.email,
        name: target.name,
        teamUsersRemoved: teamUsers.length,
        ...(teamUsers.length ? { teamUserEmails: teamUsers.map((u) => u.email) } : {}),
      },
    });
    return { teamUsersRemoved: teamUsers.length };
  }).immediate();
  return result;
}
