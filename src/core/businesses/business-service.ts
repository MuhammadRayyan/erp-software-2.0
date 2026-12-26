import { assertActiveUser } from "@/core/auth/active-user";
import { cache } from "react";
import { randomUUID } from "node:crypto";
import { rmSync } from "node:fs";
import { and, asc, desc, eq, inArray, ne } from "drizzle-orm";
import { z } from "zod";
import { getUserRow } from "@/core/auth/user-row";
import { closeBusinessConnection, getBusinessDb, openBusinessDatabase } from "@/core/db/business";
import { getBusinessPaths } from "@/core/db/paths";
import { businesses, memberships, userBusinessPreferences, users } from "@/core/db/system-schema";
import { getSystemDb, getSystemSqlite } from "@/core/db/system";
import { moduleKeys } from "@/core/permissions/module-access";
import { accountReadOnlyError, assertBusinessWritable, requireBusinessAdministratorAccess } from "@/core/permissions/permissions";
import { accountStateForUser } from "@/core/permissions/account-state";
import { recordAuditEvent, withAuditEvent } from "@/core/admin/audit-service";
import { businessInputSchema, type BusinessInput } from "./business-input";
import { BUSINESS_LIST_PREFERENCE_KEYS, BUSINESS_POSITION_PREFERENCE } from "./business-list-preferences";
import { synchronizeBusinessBaseCurrency } from "@/modules/currency/exchange-rate";
import {
  SALES_ALLOCATED_BASE_EXPR,
  SALES_ALLOCATED_CTE,
  SALES_ALLOCATED_FOREIGN_EXPR,
} from "@/modules/shared/list-query-helpers";
import { getBusinessTodayIso } from "@/core/format";
import { logger } from "@/core/logger";
import { recordActivity } from "@/modules/activity-log/activity-log-service";
import { countUnsentEInvoices } from "@/modules/einvoicing/outbox/unsent";

export function listBusinessesForUser(
  userId: string,
  includeArchived = false,
  options?: { isolateForSuperAdmin?: boolean }
) {
  const user = getSystemDb().select().from(users).where(eq(users.id, userId)).get();
  const isSuper = Boolean(user?.isSuperAdmin);

  if (isSuper && !options?.isolateForSuperAdmin) {
    const businessConditions = [ne(businesses.status, "trash")];
    if (!includeArchived) businessConditions.push(eq(businesses.archived, false));
    const allBusinesses = getSystemDb()
      .select()
      .from(businesses)
      .where(and(...businessConditions))
      .orderBy(asc(businesses.createdAt), businesses.name)
      .all();

    const existingMemberships = getSystemDb()
      .select()
      .from(memberships)
      .where(eq(memberships.userId, userId))
      .all();
    const membershipMap = new Map(existingMemberships.map((m) => [m.businessId, m]));

    return allBusinesses.map((b) => {
      const existing = membershipMap.get(b.id);
      return {
        business: b,
        membership: existing
          ? { ...existing, role: "administrator" as const }
          : {
              id: `super-admin-${userId}-${b.id}`,
              businessId: b.id,
              userId,
              role: "administrator" as const,
              modulesJson: JSON.stringify([...moduleKeys]),
              createdAt: b.createdAt,
            },
      };
    });
  }

  // A membership a business admin suspended opens nothing, so it is not listed.
  const conditions = [eq(memberships.userId, userId), ne(memberships.status, "suspended"), ne(businesses.status, "trash")];
  if (!includeArchived) conditions.push(eq(businesses.archived, false));
  const rows = getSystemDb()
    .select({ business: businesses, membership: memberships })
    .from(businesses)
    .innerJoin(memberships, eq(memberships.businessId, businesses.id))
    .where(and(...conditions))
    .orderBy(asc(businesses.createdAt), businesses.name)
    .all();
  return applySavedBusinessOrder(userId, rows);
}

function savedBusinessPositions(userId: string) {
  const rows = getSystemDb()
    .select({ businessId: userBusinessPreferences.businessId, value: userBusinessPreferences.value })
    .from(userBusinessPreferences)
    .where(and(eq(userBusinessPreferences.userId, userId), eq(userBusinessPreferences.key, BUSINESS_POSITION_PREFERENCE)))
    .all();
  const positions = new Map<string, number>();
  for (const row of rows) {
    const position = Number(row.value);
    if (Number.isInteger(position) && position >= 0) positions.set(row.businessId, position);
  }
  return positions;
}

/**
 * Creation order (oldest first), then the person's own arrangement from
 * Move up / Move down. A business they have not placed yet (created or shared
 * after their last move) goes to the end, still in creation order.
 */
function applySavedBusinessOrder<T extends { business: { id: string } }>(userId: string, rows: T[]): T[] {
  const positions = savedBusinessPositions(userId);
  if (positions.size === 0) return rows;
  return rows
    .map((row, creationIndex) => ({ row, creationIndex, position: positions.get(row.business.id) ?? Number.POSITIVE_INFINITY }))
    .sort((a, b) => (a.position === b.position ? a.creationIndex - b.creationIndex : a.position - b.position))
    .map(({ row }) => row);
}

/**
 * Moves a business one place up or down, or to a place (0 is first), in the
 * caller's own My businesses list and saves the whole order, so later additions keep their place at the end.
 * Only the caller's list changes; other people keep theirs.
 */
export function moveBusinessInList(businessId: string, userId: string, where: "up" | "down" | number) {
  assertActiveUser(userId);
  if (where !== "up" && where !== "down" && !Number.isInteger(where)) throw new Error("Choose up or down.");
  const sqlite = getSystemSqlite();
  const db = getSystemDb();
  sqlite.transaction(() => {
    const ordered = listBusinessesForUser(userId, false, { isolateForSuperAdmin: true }).map((row) => row.business.id);
    const from = ordered.indexOf(businessId);
    if (from === -1) throw new Error("BUSINESS_ACCESS_DENIED: This business was not found.");
    const to = where === "up" ? from - 1 : where === "down" ? from + 1 : where;
    if (to < 0 || to >= ordered.length) return;
    ordered.splice(to, 0, ...ordered.splice(from, 1));
    const now = new Date();
    ordered.forEach((id, position) => {
      db.insert(userBusinessPreferences)
        .values({ userId, businessId: id, key: BUSINESS_POSITION_PREFERENCE, value: String(position), updatedAt: now })
        .onConflictDoUpdate({
          target: [userBusinessPreferences.userId, userBusinessPreferences.businessId, userBusinessPreferences.key],
          set: { value: String(position), updatedAt: now },
        })
        .run();
    });
  }).immediate();
}

/**
 * Archived businesses the person may manage from /businesses: the ones they
 * own. (The platform admin manages everyone's from /admin.)
 */
export function listArchivedBusinessesForOwner(userId: string) {
  return getSystemDb()
    .select()
    .from(businesses)
    .where(and(eq(businesses.ownerUserId, userId), eq(businesses.archived, true), ne(businesses.status, "trash")))
    .orderBy(desc(businesses.updatedAt), businesses.name)
    .all();
}

export const getBusinessForUser = cache((businessId: string, userId: string) => {
  const row = getSystemDb()
    .select({ business: businesses, membership: memberships })
    .from(businesses)
    .innerJoin(
      memberships,
      and(eq(memberships.businessId, businesses.id), eq(memberships.userId, userId)),
    )
    // Include archived = false to be consistent with getBusinessAccess and getBusinessDb.
    // Without this, touchBusiness (and any other caller) could interact with an archived business.
    .where(and(eq(businesses.id, businessId), eq(businesses.archived, false), ne(businesses.status, "trash")))
    .get();

  const user = getUserRow(userId);
  const isSuper = Boolean(user?.isSuperAdmin);

  if (row) {
    if (isSuper) {
      return {
        ...row,
        membership: {
          ...row.membership,
          role: "administrator" as const,
        },
      };
    }
    if (row.membership.status === "suspended") return undefined;
    return row;
  }

  if (isSuper) {
    const business = getSystemDb()
      .select()
      .from(businesses)
      .where(and(eq(businesses.id, businessId), eq(businesses.archived, false), ne(businesses.status, "trash")))
      .get();

    if (business) {
      return {
        business,
        membership: {
          id: `super-admin-${userId}-${businessId}`,
          businessId,
          userId,
          role: "administrator" as const,
          modulesJson: JSON.stringify([...moduleKeys]),
          createdAt: business.createdAt,
        },
      };
    }
  }

  return undefined;
});

/** Platform admin and account owners (tenant admins) may create or import businesses. */
export function canCreateBusinesses(user: { isSuperAdmin?: boolean | null; isTenantAdmin?: boolean | null } | null | undefined) {
  return Boolean(user?.isSuperAdmin || user?.isTenantAdmin);
}

/** Businesses an owner holds against their limit: every business they own, archived ones included. */
function countOwnedBusinesses(userId: string) {
  const row = getSystemSqlite()
    .prepare(`SELECT COUNT(*) AS n FROM "businesses" WHERE "owner_user_id" = ? AND "status" != 'trash'`)
    .get(userId) as { n: number };
  return row.n;
}

/** Businesses and team members an account owner is using against their limits. */
export function getAccountUsage(userId: string) {
  const db = getSystemDb();
  const owner = db.select().from(users).where(eq(users.id, userId)).get();
  if (!owner || owner.isSuperAdmin || !owner.isTenantAdmin) return null;
  const owned = db
    .select({ id: businesses.id, archived: businesses.archived })
    .from(businesses)
    .where(and(eq(businesses.ownerUserId, userId), ne(businesses.status, "trash")))
    .all();
  const ids = new Set(owned.map((b) => b.id));
  const team = new Set(
    db.select({ businessId: memberships.businessId, userId: memberships.userId }).from(memberships).all()
      .filter((m) => ids.has(m.businessId) && m.userId !== userId)
      .map((m) => m.userId),
  );
  return {
    // Archived businesses still hold their files and count toward the limit.
    businesses: owned.length,
    archivedBusinesses: owned.filter((b) => b.archived).length,
    maxBusinesses: owner.maxBusinesses,
    teamMembers: team.size,
    maxTeamMembers: owner.maxUsers,
  };
}

/** The business row and whether the caller may archive, restore or delete it (its owner or a platform admin). */
function requireOwnerOrPlatformAdmin(businessId: string, userId: string, verb: string) {
  const caller = assertActiveUser(userId);
  const business = getSystemDb().select().from(businesses).where(eq(businesses.id, businessId)).get();
  if (!business || business.status === "trash") throw new Error("BUSINESS_ACCESS_DENIED: This business was not found.");
  const isSuperAdmin = Boolean(caller.isSuperAdmin);
  if (!isSuperAdmin) {
    if (business.ownerUserId !== userId) throw new Error(`Only the business owner can ${verb} this business.`);
    // An owner who was suspended from their own business has no say over it.
    const membership = getSystemDb()
      .select({ status: memberships.status })
      .from(memberships)
      .where(and(eq(memberships.businessId, businessId), eq(memberships.userId, userId)))
      .get();
    if (membership?.status === "suspended") throw new Error("BUSINESS_ACCESS_DENIED: You no longer have access to this business.");
    // A read-only account's owner may still archive, restore or delete their
    // business (owner decision 2026-12); a suspended business may not.
    assertBusinessWritable({ business, isSuperAdmin }, { allowReadOnly: true });
  }
  return { business, isSuperAdmin };
}

/** Bring an archived business back. Its owner or the platform admin. */
export function unarchiveBusiness(businessId: string, userId: string) {
  const { business } = requireOwnerOrPlatformAdmin(businessId, userId, "restore");
  if (!business.archived) return;
  withAuditEvent(
    { action: "business.unarchived", actorUserId: userId, businessId, targetType: "business", targetId: businessId, metadata: { businessName: business.name } },
    () => {
      getSystemDb()
        .update(businesses)
        .set({ archived: false, updatedAt: new Date().toISOString() })
        .where(eq(businesses.id, businessId))
        .run();
    },
  );
}

/**
 * Throws (business limit reached) when a non-super-admin already owns their allowed
 * number of businesses. Archived businesses count: they keep their files and can
 * be restored at any time. Every path that creates a business for an end user
 * (manual create, backup import, Manager.io import) runs this inside the same
 * IMMEDIATE transaction as the insert (see `insertBusinessWithQuota`).
 */
export function assertBusinessQuota(userId: string) {
  const db = getSystemDb();
  const creator = db.select().from(users).where(eq(users.id, userId)).get();
  if (!creator || creator.status === "suspended") throw new Error("ACCOUNT_ACCESS_DENIED: This account is unavailable.");
  if (creator.isSuperAdmin) return;
  // Team members work inside their account's businesses; only account owners create new ones.
  if (!canCreateBusinesses(creator)) {
    throw new Error("Only the account owner can create businesses. Ask them to give you access to the business you need.");
  }
  // Creating, importing or restoring a business is a change like any other.
  const account = accountStateForUser(creator);
  if (account.readOnly) throw accountReadOnlyError(account);
  const existingCount = countOwnedBusinesses(userId);
  const maxAllowed = creator.maxBusinesses ?? 3;
  if (existingCount >= maxAllowed) {
    throw new Error(
      `You have reached your limit of ${maxAllowed} ${maxAllowed === 1 ? "business" : "businesses"}. Contact your administrator to raise it.`,
    );
  }
}

export type NewBusinessRow = {
  id: string;
  name: string;
  country: string;
  currency: string;
  financialYearStartMonth: number;
  directoryKey: string;
  createdAt: string;
};

/**
 * Inserts a new business owned by `userId` (with their administrator
 * membership) and its audit event, re-checking the business limit inside one
 * IMMEDIATE system transaction. Concurrent creates or imports by the same
 * owner — in this process, a worker thread or another process — serialise on
 * the system database's write lock, so the limit cannot be overshot.
 */
export function insertBusinessWithQuota(
  row: NewBusinessRow,
  userId: string,
  audit: { action: "business.created" | "business.backup_imported" | "business.manager_imported"; ip?: string | null; metadata?: Record<string, unknown> },
) {
  const sqlite = getSystemSqlite();
  const db = getSystemDb();
  sqlite.transaction(() => {
    assertBusinessQuota(userId);
    db.insert(businesses)
      .values({
        id: row.id,
        name: row.name,
        country: row.country,
        currency: row.currency,
        financialYearStartMonth: row.financialYearStartMonth,
        directoryKey: row.directoryKey,
        archived: false,
        status: "active",
        ownerUserId: userId,
        createdAt: row.createdAt,
        updatedAt: row.createdAt,
        lastOpenedAt: row.createdAt,
      })
      .run();
    db.insert(memberships)
      .values({
        id: randomUUID(),
        businessId: row.id,
        userId,
        role: "administrator",
        modulesJson: "[]",
        createdAt: row.createdAt,
      })
      .run();
    recordAuditEvent({
      action: audit.action,
      actorUserId: userId,
      businessId: row.id,
      targetType: "business",
      targetId: row.id,
      ip: audit.ip,
      metadata: { businessName: row.name, ...audit.metadata },
    });
  }).immediate();
}

export function createBusiness(
  input: BusinessInput,
  userId: string,
  options?: { auditAction?: "business.created" | "business.manager_imported"; ip?: string | null },
) {
  assertActiveUser(userId);
  const data = businessInputSchema.parse(input);
  // Fail fast before any file is written; the authoritative check runs again
  // inside the insert transaction.
  assertBusinessQuota(userId);
  const id = randomUUID();
  const directoryKey = randomUUID();
  const now = new Date().toISOString();
  const paths = getBusinessPaths(directoryKey);

  try {
    const context = openBusinessDatabase(directoryKey, { create: true });
    insertBusinessWithQuota(
      {
        id,
        name: data.name,
        country: data.country,
        currency: data.currency,
        financialYearStartMonth: data.financialYearStartMonth,
        directoryKey,
        createdAt: now,
      },
      userId,
      { action: options?.auditAction ?? "business.created", ip: options?.ip },
    );
    synchronizeBusinessBaseCurrency(context.sqlite, data.currency);
  } catch (error) {
    closeBusinessConnection(directoryKey);
    rmSync(paths.directory, { recursive: true, force: true });
    // A registry row without its database file would fail every deep check
    // (and so every deploy). The audit event stays: the attempt happened.
    try {
      const system = getSystemSqlite();
      system.transaction(() => {
        system.prepare("DELETE FROM business_memberships WHERE business_id = ?").run(id);
        system.prepare("DELETE FROM businesses WHERE id = ?").run(id);
      })();
    } catch (cleanupError) {
      console.error("[business] could not remove the registry row of a failed create", cleanupError);
    }
    throw error;
  }

  return { id, directoryKey };
}

const touchCache = new Map<string, number>();
const TOUCH_INTERVAL_MS = 5 * 60 * 1000; // 5 minutes

export function touchBusiness(businessId: string, userId: string) {
  const now = Date.now();
  const lastTouch = touchCache.get(businessId) || 0;
  if (now - lastTouch < TOUCH_INTERVAL_MS) return;

  if (!getBusinessForUser(businessId, userId)) throw new Error("BUSINESS_ACCESS_DENIED");

  getSystemDb()
    .update(businesses)
    .set({ lastOpenedAt: new Date(now).toISOString() })
    .where(eq(businesses.id, businessId))
    .run();

  touchCache.set(businessId, now);
}

export function renameBusiness(businessId: string, userId: string, name: string) {
  const access = requireBusinessAdministratorAccess(businessId, userId);
  const nextName = z.string().trim().min(2).max(100).parse(name);
  if (nextName === access.business.name) return;
  withAuditEvent(
    { action: "business.renamed", actorUserId: userId, businessId, targetType: "business", targetId: businessId, metadata: { from: access.business.name, to: nextName, businessName: nextName } },
    () => {
      getSystemDb()
        .update(businesses)
        .set({ name: nextName, updatedAt: new Date().toISOString() })
        .where(eq(businesses.id, businessId))
        .run();
    },
  );
}

export function archiveBusiness(businessId: string, userId: string) {
  // Archiving works on a read-only account too (see requireOwnerOrPlatformAdmin); renaming does not.
  const access = requireBusinessAdministratorAccess(businessId, userId, { allowReadOnly: true });
  // Archiving hides the business from everyone, so only its owner (or the platform admin) may do it.
  if (access.business.ownerUserId !== userId && !access.isSuperAdmin) {
    throw new Error("Only the business owner can archive this business.");
  }
  withAuditEvent(
    { action: "business.archived", actorUserId: userId, businessId, targetType: "business", targetId: businessId, metadata: { businessName: access.business.name } },
    () => {
      getSystemDb()
        .update(businesses)
        .set({ archived: true, updatedAt: new Date().toISOString() })
        .where(eq(businesses.id, businessId))
        .run();
    },
  );
}

/**
 * Deletes a business for its owner (active or archived). To them it is gone:
 * off their list, closed to the whole team and no longer counted against the
 * business limit. Nothing is removed: the row is marked deleted (status
 * 'trash') with its database, files and memberships kept, so the platform admin
 * can restore it or download a backup (see tenant-service). Only its owner or
 * the platform admin.
 */
/**
 * E-invoices of a business not sent yet, for the warning before deleting it
 * (the delete goes ahead either way). Its owner or the platform admin; 0 when
 * the count cannot be read, since the warning must never get in the way.
 */
export function getUnsentEInvoiceCount(businessId: string, userId: string): number {
  const { business } = requireOwnerOrPlatformAdmin(businessId, userId, "delete");
  try {
    return countUnsentEInvoices(openBusinessDatabase(business.directoryKey).sqlite);
  } catch (error) {
    logger.warn("[getUnsentEInvoiceCount] could not count unsent e-invoices", { businessId, userId, error });
    return 0;
  }
}

export function deleteBusiness(businessId: string, userId: string) {
  const { business, isSuperAdmin } = requireOwnerOrPlatformAdmin(businessId, userId, "delete");
  // A restore brings a business back active, so a suspension must be lifted first, not lost.
  if (business.status === "suspended") throw new Error("BUSINESS_SUSPENDED: Reactivate this business before deleting it.");
  const now = new Date().toISOString();
  // Its own activity log says who deleted it, for whoever opens it after a restore.
  try {
    recordActivity(businessId, {
      userId,
      action: "deleted",
      entityType: "business",
      entityId: businessId,
      summary: isSuperAdmin ? "Platform admin deleted this business" : "Business deleted",
      sqlite: openBusinessDatabase(business.directoryKey).sqlite,
      createdAt: now,
    });
  } catch (error) {
    logger.error("[deleteBusiness] activity log entry not written", { businessId, userId, error });
  }
  const db = getSystemDb();
  getSystemSqlite().transaction(() => {
    const marked = db.update(businesses)
      .set({ status: "trash", deletedAt: now, deletedByUserId: userId, updatedAt: now })
      .where(and(eq(businesses.id, businessId), eq(businesses.status, business.status)))
      .run();
    if (marked.changes !== 1) throw new Error("This business changed meanwhile. Reload and try again.");
    // Pins and list positions belong to a list it is no longer in.
    db.delete(userBusinessPreferences)
      .where(and(eq(userBusinessPreferences.businessId, businessId), inArray(userBusinessPreferences.key, [...BUSINESS_LIST_PREFERENCE_KEYS])))
      .run();
    recordAuditEvent({
      action: "business.deleted",
      actorUserId: userId,
      ...(isSuperAdmin ? { actorKind: "platform_admin" as const } : {}),
      businessId,
      targetType: "business",
      targetId: businessId,
      at: now,
      metadata: { businessName: business.name, ownerUserId: business.ownerUserId, wasArchived: business.archived, recoverable: true },
    });
  }).immediate();
  closeBusinessConnection(business.directoryKey);
}


export type BusinessQuickKpis = {
  liquidBalanceMinor: number;
  outstandingReceivablesMinor: number;
  overdueCount: number;
  overdueMinor: number;
  activeEmployeesCount: number;
};

export function getBusinessQuickKpis(businessId: string, userId: string): BusinessQuickKpis {
  try {
    const { sqlite } = getBusinessDb(businessId, userId);

    // 1. Bank & Cash balance from posted journal lines
    let liquidBalanceMinor = 0;
    try {
      const bankRow = sqlite
        .prepare(`
          SELECT COALESCE(SUM(jl.debit_minor - jl.credit_minor), 0) AS balance_minor
          FROM journal_lines jl
          INNER JOIN journal_entries je ON je.id = jl.journal_entry_id AND je.status = 'posted'
          INNER JOIN accounts a ON a.id = jl.account_id
          WHERE a.subtype IN ('bank', 'cash')
        `)
        .get() as { balance_minor: number } | undefined;
      liquidBalanceMinor = bankRow?.balance_minor ?? 0;
    } catch {
      liquidBalanceMinor = 0;
    }

    // 2. Open / Outstanding Receivables and Overdue Invoices
    let outstandingReceivablesMinor = 0;
    let overdueCount = 0;
    let overdueMinor = 0;
    try {
      const businessToday = getBusinessTodayIso();
      const arRow = sqlite
        .prepare(`
          WITH ${SALES_ALLOCATED_CTE}
          SELECT
            COALESCE(SUM(i.base_total_minor - (${SALES_ALLOCATED_BASE_EXPR})), 0) AS outstanding_minor,
            COALESCE(SUM(CASE
              WHEN (i.total_minor - (${SALES_ALLOCATED_FOREIGN_EXPR})) > 0 AND i.due_date < @today
              THEN 1 ELSE 0 END), 0) AS overdue_count,
            COALESCE(SUM(CASE
              WHEN (i.total_minor - (${SALES_ALLOCATED_FOREIGN_EXPR})) > 0 AND i.due_date < @today
              THEN (i.base_total_minor - (${SALES_ALLOCATED_BASE_EXPR})) ELSE 0 END), 0) AS overdue_minor
          FROM sales_invoices i
          LEFT JOIN receipt_alloc ra ON ra.invoice_id = i.id
          LEFT JOIN credit_alloc ca ON ca.invoice_id = i.id
          WHERE i.document_status = 'posted'
            AND (i.base_total_minor - (${SALES_ALLOCATED_BASE_EXPR})) > 0
        `)
        .get({ today: businessToday }) as
        | { outstanding_minor: number; overdue_count: number; overdue_minor: number }
        | undefined;
      outstandingReceivablesMinor = Number(arRow?.outstanding_minor ?? 0);
      overdueCount = Number(arRow?.overdue_count ?? 0);
      overdueMinor = Number(arRow?.overdue_minor ?? 0);
    } catch {
      // fallback
    }

    // 3. Active Employees count
    let activeEmployeesCount = 0;
    try {
      const empRow = sqlite
        .prepare(`SELECT COUNT(*) as c FROM employees WHERE is_active = 1`)
        .get() as { c: number } | undefined;
      activeEmployeesCount = empRow?.c ?? 0;
    } catch {
      activeEmployeesCount = 0;
    }

    return {
      liquidBalanceMinor,
      outstandingReceivablesMinor,
      overdueCount,
      overdueMinor,
      activeEmployeesCount,
    };
  } catch {
    return {
      liquidBalanceMinor: 0,
      outstandingReceivablesMinor: 0,
      overdueCount: 0,
      overdueMinor: 0,
      activeEmployeesCount: 0,
    };
  }
}

export function getPinnedBusinessIdsForUser(userId: string): Set<string> {
  try {
    const rows = getSystemDb()
      .select({ businessId: userBusinessPreferences.businessId, value: userBusinessPreferences.value })
      .from(userBusinessPreferences)
      .where(
        and(
          eq(userBusinessPreferences.userId, userId),
          eq(userBusinessPreferences.key, "business.pinned"),
        ),
      )
      .all();
    return new Set(rows.filter((r) => r.value === "true").map((r) => r.businessId));
  } catch {
    return new Set();
  }
}

export function setBusinessPinned(businessId: string, userId: string, pinned: boolean): void {
  const access = getBusinessForUser(businessId, userId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");

  const db = getSystemDb();
  if (pinned) {
    db.insert(userBusinessPreferences)
      .values({
        userId,
        businessId,
        key: "business.pinned",
        value: "true",
        updatedAt: new Date(),
      })
      .onConflictDoUpdate({
        target: [userBusinessPreferences.userId, userBusinessPreferences.businessId, userBusinessPreferences.key],
        set: { value: "true", updatedAt: new Date() },
      })
      .run();
  } else {
    db.delete(userBusinessPreferences)
      .where(
        and(
          eq(userBusinessPreferences.userId, userId),
          eq(userBusinessPreferences.businessId, businessId),
          eq(userBusinessPreferences.key, "business.pinned"),
        ),
      )
      .run();
  }
}

