import "server-only";

import { mkdirSync } from "node:fs";
import { cache } from "react";
import Database from "better-sqlite3";
import { and, eq, ne } from "drizzle-orm";
import { drizzle } from "drizzle-orm/better-sqlite3";
import { getUserRow } from "@/core/auth/user-row";
import { businesses, memberships, users } from "./system-schema";
import { getBusinessPaths } from "./paths";
import { getSystemDb } from "./system";
import { memoLookup } from "./lookup-memo";
import { migrateBusinessDatabase } from "./business-migrations";
import { applyStandardSqlitePragmas, checkpointAndOptimizeSqlite } from "./pragmas";
import { moduleKeys } from "@/core/permissions/module-access";
import { resolveAccountState } from "@/core/admin/plans";
import * as schema from "./business-schema";
import { businessMigrations } from "./business-migrations";
import { readMigrationState } from "./migrations/runner";
import { installStatementCache, type StatementCacheStats } from "./statement-cache";
import { RETIRED_CONNECTION_CLOSE_DELAY_MS, STATEMENT_CHURN_RECYCLE_THRESHOLD } from "./connection-limits";

const MAX_CONNECTIONS = 12;
const IDLE_TIMEOUT_MS = 5 * 60 * 1000;  // 5 minutes
// Never evict a connection that was used this recently: a request may hold
// the handle across an await boundary, and closing it would crash that
// request with "database is closed".
const MIN_AGE_BEFORE_EVICTION_MS = 10_000;

type Connection = {
  sqlite: Database.Database;
  db: ReturnType<typeof drizzle>;
  paths: ReturnType<typeof getBusinessPaths>;
  lastUsed: number;
  idleTimer: ReturnType<typeof setTimeout> | null;
  statementStats: StatementCacheStats;
};

const connections = new Map<string, Connection>();

function closeConnection(directoryKey: string) {
  const conn = connections.get(directoryKey);
  if (!conn) return;
  if (conn.idleTimer) clearTimeout(conn.idleTimer);
  checkpointAndOptimizeSqlite(conn.sqlite);
  conn.sqlite.close();
  connections.delete(directoryKey);
}

/**
 * Replaces a connection whose statement churn has retained too much native
 * memory. The retired handle closes after a grace period so requests still
 * holding it across an await keep working.
 */
function retireIfChurned(directoryKey: string) {
  const conn = connections.get(directoryKey);
  if (!conn || conn.statementStats.misses < STATEMENT_CHURN_RECYCLE_THRESHOLD) return;
  if (conn.sqlite.inTransaction) return;
  if (conn.idleTimer) clearTimeout(conn.idleTimer);
  connections.delete(directoryKey);
  const timer = setTimeout(() => {
    try {
      if (conn.sqlite.open) {
        checkpointAndOptimizeSqlite(conn.sqlite);
        conn.sqlite.close();
      }
    } catch {
      // Closing a retired handle is best-effort.
    }
  }, RETIRED_CONNECTION_CLOSE_DELAY_MS);
  timer.unref?.();
}

function scheduleIdleClose(directoryKey: string) {
  const conn = connections.get(directoryKey);
  if (!conn) return;
  if (conn.idleTimer) clearTimeout(conn.idleTimer);
  conn.idleTimer = setTimeout(() => {
    closeConnection(directoryKey);
  }, IDLE_TIMEOUT_MS);
  if (typeof conn.idleTimer.unref === "function") {
    conn.idleTimer.unref();
  }
}

function evictIfNeeded() {
  if (connections.size < MAX_CONNECTIONS) return;
  const now = Date.now();
  // Evict the least-recently-used connection that is old enough to be
  // safely closable. If every connection is currently active, allow the
  // pool to grow past the soft cap instead of yanking a live handle.
  let oldestKey: string | null = null;
  let oldestTime = Infinity;
  for (const [key, conn] of connections) {
    if (now - conn.lastUsed < MIN_AGE_BEFORE_EVICTION_MS) continue;
    if (conn.lastUsed < oldestTime) {
      oldestTime = conn.lastUsed;
      oldestKey = key;
    }
  }
  if (oldestKey) closeConnection(oldestKey);
}

export function openBusinessDatabase(directoryKey: string, options: { create?: boolean } = {}) {
  retireIfChurned(directoryKey);
  let conn = connections.get(directoryKey);
  if (!conn) {
    evictIfNeeded();
    const paths = getBusinessPaths(directoryKey);
    mkdirSync(paths.attachments, { recursive: true });
    const external = process.env.ERP_MIGRATION_MODE === "external" && !options.create;
    const sqlite = new Database(paths.database, { timeout: 5000, fileMustExist: external });
    try {
    applyStandardSqlitePragmas(sqlite);
    // Business files can come from an uploaded backup: functions in its schema
    // (triggers, views, CHECK and DEFAULT expressions, indexes) may only be
    // built-in innocuous ones, never application-defined or side-effecting ones.
    sqlite.pragma("trusted_schema = OFF");
    if (external) {
      if (!readMigrationState(sqlite, businessMigrations, `business database ${directoryKey}`).current) throw new Error("Business migrations are pending.");
    } else migrateBusinessDatabase(sqlite, `business database ${directoryKey}`);
    const statementStats = installStatementCache(sqlite);
    const db = drizzle(sqlite, { schema });
    conn = { sqlite, db, paths, lastUsed: Date.now(), idleTimer: null, statementStats };
    connections.set(directoryKey, conn);
    } catch (error) {
      sqlite.close();
      throw error;
    }
  }
  conn.lastUsed = Date.now();
  scheduleIdleClose(directoryKey);
  return { sqlite: conn.sqlite, db: conn.db, paths: conn.paths };
}

/**
 * Resolves the business a signed-in person may open: a member whose membership
 * is not suspended (or the platform admin), of an active, non-archived business
 * whose owner's account is not suspended.
 */
const resolveBusinessDbAccess = memoLookup("business-db", cache((businessId: string, userId: string) => {
  if (!userId) throw new Error("BUSINESS_ACCESS_DENIED");
  const row = getSystemDb()
    .select({ business: businesses, membership: memberships })
    .from(businesses)
    .innerJoin(
      memberships,
      and(eq(memberships.businessId, businesses.id), eq(memberships.userId, userId)),
    )
    .where(and(eq(businesses.id, businessId), eq(businesses.archived, false), ne(businesses.status, "trash")))
    .get();

  const user = getUserRow(userId);
  const isSuper = Boolean(user?.isSuperAdmin);
  if (!user || (user.status === "suspended" && !isSuper)) throw new Error("BUSINESS_ACCESS_DENIED");

  if (!row) {
    if (isSuper) {
      const b = getSystemDb()
        .select()
        .from(businesses)
        .where(and(eq(businesses.id, businessId), eq(businesses.archived, false), ne(businesses.status, "trash")))
        .get();
      if (b?.maintenanceReason) throw new Error(`BUSINESS_MAINTENANCE: ${b.maintenanceReason}`);
      if (b) {
        return {
          directoryKey: b.directoryKey,
          business: b,
          membership: {
            id: `super-admin-${userId}-${businessId}`,
            businessId,
            userId,
            role: "administrator" as const,
            modulesJson: JSON.stringify([...moduleKeys]),
            createdAt: b.createdAt,
          },
        };
      }
    }
    throw new Error("BUSINESS_ACCESS_DENIED");
  }

  // Being restored, or its database is damaged: closed to everyone, the platform admin included.
  if (row.business.maintenanceReason) throw new Error(`BUSINESS_MAINTENANCE: ${row.business.maintenanceReason}`);
  // Suspended from this business by one of its administrators.
  if (row.membership.status === "suspended" && !isSuper) throw new Error("BUSINESS_ACCESS_DENIED");
  if (row.business.status === "suspended" && !isSuper) {
    throw new Error("BUSINESS_SUSPENDED");
  }
  // A business whose owner's account is suspended is closed to its team too.
  if (!isSuper && row.business.ownerUserId && row.business.ownerUserId !== userId) {
    const owner = getSystemDb().select({ status: users.status, isSuperAdmin: users.isSuperAdmin }).from(users).where(eq(users.id, row.business.ownerUserId)).get();
    if (owner && !owner.isSuperAdmin && owner.status === "suspended") throw new Error("BUSINESS_SUSPENDED");
  }

  return {
    directoryKey: row.business.directoryKey,
    business: row.business,
    membership: isSuper
      ? {
          ...row.membership,
          role: "administrator" as const,
          modulesJson: JSON.stringify([...moduleKeys]),
        }
      : row.membership,
  };
}));

/**
 * The business database for a signed-in person, after checking that they may
 * open it (membership, suspensions, archive). Every user-facing read and write
 * goes through here; background work uses `getBusinessDbForSystem`.
 */
export function getBusinessDb(businessId: string, userId: string) {
  const resolved = resolveBusinessDbAccess(businessId, userId);
  return {
    ...openBusinessDatabase(resolved.directoryKey),
    business: resolved.business,
    membership: resolved.membership,
  };
}

/**
 * The business database for work no person is doing right now (background
 * jobs, maintenance). No membership check: callers must decide themselves
 * whether the business should be touched (see `isBusinessRunnable`).
 */
export function getBusinessDbForSystem(businessId: string) {
  const b = getSystemDb()
    .select()
    .from(businesses)
    .where(and(eq(businesses.id, businessId), eq(businesses.archived, false), ne(businesses.status, "trash")))
    .get();
  if (!b || b.status === "trash") throw new Error("BUSINESS_NOT_FOUND");
  if (b.maintenanceReason) throw new Error(`BUSINESS_MAINTENANCE: ${b.maintenanceReason}`);
  return { ...openBusinessDatabase(b.directoryKey), business: b };
}

/**
 * Background job kinds that keep running for a read-only account (trial ended
 * or switched by the platform admin): legal reporting of e-invoices already
 * issued must continue. Every other job waits until the account is writable.
 */
export const READ_ONLY_ACCOUNT_JOB_KINDS: readonly string[] = ["einvoice.validate", "einvoice.submit", "einvoice.poll"];

/**
 * Which background work may run for a business: "none" under the same rules
 * as opening it — archived, suspended (or in the trash), or its owner's
 * account suspended; "read_only" while its account is read-only (only
 * `READ_ONLY_ACCOUNT_JOB_KINDS` run, the rest wait and run once the account is
 * writable again); otherwise "all".
 */
export function businessJobMode(
  business: { archived: boolean; status: string; ownerUserId: string | null; maintenanceReason?: string | null },
  now: number = Date.now(),
): "all" | "read_only" | "none" {
  if (business.archived || business.status !== "active" || business.maintenanceReason) return "none";
  if (!business.ownerUserId) return "all";
  const owner = getSystemDb()
    .select({ status: users.status, isSuperAdmin: users.isSuperAdmin, planKey: users.planKey, accountStatus: users.accountStatus, trialEndsAt: users.trialEndsAt })
    .from(users)
    .where(eq(users.id, business.ownerUserId))
    .get();
  if (!owner || owner.isSuperAdmin) return "all";
  if (owner.status === "suspended") return "none";
  return resolveAccountState(owner, now).readOnly ? "read_only" : "all";
}

/** Whether every kind of background work may run for a business (see `businessJobMode`). */
export function isBusinessRunnable(business: { archived: boolean; status: string; ownerUserId: string | null }, now: number = Date.now()) {
  return businessJobMode(business, now) === "all";
}

export function closeBusinessConnection(directoryKey: string) {
  closeConnection(directoryKey);
}

// For testing / graceful shutdown
export function closeAllBusinessConnections() {
  for (const key of [...connections.keys()]) {
    closeConnection(key);
  }
}

export function runImmediateTransaction<T>(sqlite: Database.Database, fn: () => T): T {
  const tx = sqlite.transaction(fn);
  return sqlite.inTransaction ? tx() : tx.immediate();
}
