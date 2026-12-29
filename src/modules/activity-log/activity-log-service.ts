import { randomUUID } from "node:crypto";
import { assertBusinessAdministrator } from "@/core/permissions/mutation-permissions";
import { eq } from "drizzle-orm";
import type Database from "better-sqlite3";
import { getBusinessDb } from "@/core/db/business";
import { getSystemDb } from "@/core/db/system";
import { users } from "@/core/db/system-schema";
import { getBusinessAccess } from "@/core/permissions/permissions";
import { listBusinessUsers } from "@/core/permissions/membership-service";
import { recordAuditEvent, reportAuditWriteFailure } from "@/core/admin/audit-service";
import { whatChanged } from "./what-changed";
import type { ListSortDir } from "@/lib/list-query-params";
import { buildLikePattern, pushDayRangeConditions, resolvePage, resolveSortSql } from "@/modules/shared/list-query-helpers";

type ActivityAction =
  | "created"
  | "updated"
  | "posted"
  | "voided"
  | "deleted"
  | "emailed"
  | "reconciled"
  | "imported"
  | "settings_changed";

export interface RecordActivityInput {
  userId: string;
  userName?: string;
  userEmail?: string;
  action: ActivityAction | string;
  entityType: string;
  entityId?: string | null;
  entityNumber?: string | null;
  summary: string;
  details?: Record<string, unknown> | null;
  ipAddress?: string | null;
  createdAt?: string;
  sqlite?: Database.Database;
}

export interface ActivityLogItem {
  /** Deleted for good, with its history kept: that has a page. */
  hasHistory?: boolean;
  id: string;
  businessId: string;
  userId: string;
  userName: string;
  userEmail: string;
  action: string;
  entityType: string;
  entityId: string | null;
  entityNumber: string | null;
  summary: string;
  details: Record<string, unknown> | null;
  ipAddress: string | null;
  createdAt: string;
}

export interface ActivityLogFilters {
  userId?: string;
  action?: string;
  entityType?: string;
  search?: string;
  /** Business days (YYYY-MM-DD), both included. */
  from?: string;
  to?: string;
  sort?: string;
  dir?: ListSortDir;
  page?: number;
  pageSize?: number;
}

export interface ListActivityLogsResult {
  logs: ActivityLogItem[];
  isAdmin: boolean;
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
}

const ACTIVITY_SORT_COLUMNS: Record<string, string> = {
  createdAt: "created_at",
  userName: "user_name COLLATE NOCASE",
  userEmail: "user_email COLLATE NOCASE",
  action: "action",
  entityType: "entity_type",
  entityNumber: "entity_number COLLATE NOCASE",
};

/**
 * Resolves user metadata (name, email) from system DB if not provided.
 */
function resolveUserInfo(userId: string, userName?: string, userEmail?: string): { name: string; email: string } {
  if (userName && userEmail) {
    return { name: userName, email: userEmail };
  }
  try {
    const userRow = getSystemDb()
      .select({ name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, userId))
      .get();
    if (userRow) {
      return {
        name: userName || userRow.name,
        email: userEmail || userRow.email,
      };
    }
  } catch {
    // Ignore error and fall back to defaults
  }
  return {
    name: userName || "Team Member",
    email: userEmail || "user@workspace.local",
  };
}

/**
 * Records an activity log entry (the business's own history, shown to its
 * administrators). Safe to call inside or outside transactions. A failure
 * never blocks the operation being logged, but it is reported loudly (console
 * and the platform's error log). Security-relevant actions are also recorded
 * in the append-only audit trail (core/admin/audit-service), which does block.
 */
export function recordActivity(
  businessId: string,
  input: RecordActivityInput,
): ActivityLogItem | null {
  try {
    const id = randomUUID();
    const createdAt = input.createdAt || new Date().toISOString();
    const userInfo = resolveUserInfo(input.userId, input.userName, input.userEmail);
    const detailsJson = input.details ? JSON.stringify(input.details) : null;

    const sqlite = input.sqlite || getBusinessDb(businessId, input.userId).sqlite;

    sqlite
      .prepare(`
        INSERT INTO activity_logs (
          id, business_id, user_id, user_name, user_email,
          action, entity_type, entity_id, entity_number,
          summary, details_json, ip_address, created_at
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
      `)
      .run(
        id,
        businessId,
        input.userId,
        userInfo.name,
        userInfo.email,
        input.action,
        input.entityType,
        input.entityId || null,
        input.entityNumber || null,
        input.summary,
        detailsJson,
        input.ipAddress || null,
        createdAt,
      );

    return {
      id,
      businessId,
      userId: input.userId,
      userName: userInfo.name,
      userEmail: userInfo.email,
      action: input.action,
      entityType: input.entityType,
      entityId: input.entityId || null,
      entityNumber: input.entityNumber || null,
      summary: input.summary,
      details: input.details || null,
      ipAddress: input.ipAddress || null,
      createdAt,
    };
  } catch (error) {
    reportAuditWriteFailure(`ACTIVITY_LOG_WRITE_FAILED: could not record "${input.summary.slice(0, 120)}"`, {
      businessId,
      userId: input.userId,
      error,
    });
    return null;
  }
}

/**
 * Retrieves activity logs respecting role-based visibility:
 * - Administrators can see logs from ALL users or filter by any user.
 * - Standard users can ONLY ever see their OWN activity logs.
 */
export function listActivityLogs(
  businessId: string,
  requestingUserId: string,
  filters: ActivityLogFilters = {},
): ListActivityLogsResult {
  const access = getBusinessAccess(businessId, requestingUserId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");

  const isAdmin = access.membership.role === "administrator";

  // Strict role isolation: non-admins cannot query other users
  const effectiveUserId = isAdmin ? filters.userId : requestingUserId;

  const sqlite = getBusinessDb(businessId, requestingUserId).sqlite;

  // Build WHERE conditions
  const conditions: string[] = ["business_id = ?"];
  const params: unknown[] = [businessId];

  if (effectiveUserId) {
    conditions.push("user_id = ?");
    params.push(effectiveUserId);
  }

  if (filters.action) {
    conditions.push("action = ?");
    params.push(filters.action);
  }

  if (filters.entityType) {
    conditions.push("entity_type = ?");
    params.push(filters.entityType);
  }

  const like = buildLikePattern(filters.search);
  if (like) {
    const columns = ["summary", "COALESCE(entity_number, '')", "user_name", "user_email"];
    conditions.push(`(${columns.map((column) => `lower(${column}) LIKE ? ESCAPE '\\'`).join(" OR ")})`);
    params.push(...columns.map(() => like));
  }

  pushDayRangeConditions("created_at", filters, conditions, params);

  const whereClause = conditions.join(" AND ");
  const { n } = sqlite.prepare(`SELECT COUNT(*) AS n FROM activity_logs WHERE ${whereClause}`).get(...params) as { n: number };
  const { offset, ...pagination } = resolvePage(n, filters);

  const rows = sqlite
    .prepare(`
      SELECT id, business_id, user_id, user_name, user_email,
             action, entity_type, entity_id, entity_number,
             summary, details_json, ip_address, created_at,
             action = 'deleted' AND EXISTS (SELECT 1 FROM document_history h WHERE h.document_type = activity_logs.entity_type AND h.document_id = activity_logs.entity_id) AS has_history
      FROM activity_logs
      WHERE ${whereClause}
      ORDER BY ${resolveSortSql(filters.sort, filters.dir, ACTIVITY_SORT_COLUMNS, "created_at DESC, rowid DESC")}
      LIMIT ? OFFSET ?
    `)
    .all(...params, pagination.pageSize, offset) as {
      id: string;
      business_id: string;
      user_id: string;
      user_name: string;
      user_email: string;
      action: string;
      entity_type: string;
      entity_id: string | null;
      entity_number: string | null;
      summary: string;
      details_json: string | null;
      has_history: number;
      ip_address: string | null;
      created_at: string;
    }[];

  const logs: ActivityLogItem[] = rows.map((r) => {
    let details: Record<string, unknown> | null = null;
    if (r.details_json) {
      try {
        details = JSON.parse(r.details_json);
      } catch {
        details = null;
      }
    }
    return {
      id: r.id,
      businessId: r.business_id,
      userId: r.user_id,
      userName: r.user_name,
      userEmail: r.user_email,
      action: r.action,
      entityType: r.entity_type,
      entityId: r.entity_id,
      entityNumber: r.entity_number,
      summary: r.summary,
      details,
      hasHistory: Boolean(r.has_history),
      ipAddress: r.ip_address,
      createdAt: r.created_at,
    };
  });

  return { logs, isAdmin, ...pagination };
}

/** The types and actions found in the log someone may see (an administrator everyone's, others their own), for its filters. */
export function listActivityLogValues(businessId: string, requestingUserId: string): { types: string[]; actions: string[] } {
  const access = getBusinessAccess(businessId, requestingUserId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");
  const isAdmin = access.membership.role === "administrator";
  const sqlite = getBusinessDb(businessId, requestingUserId).sqlite;
  const distinct = (column: "entity_type" | "action") =>
    sqlite
      .prepare(`SELECT DISTINCT ${column} FROM activity_logs WHERE business_id = ?${isAdmin ? "" : " AND user_id = ?"}`)
      .pluck()
      .all(...(isAdmin ? [businessId] : [businessId, requestingUserId])) as string[];
  return { types: distinct("entity_type"), actions: distinct("action") };
}

/**
 * Returns available user list for activity log filtering:
 * - Admin receives all business members.
 * - Standard user receives only their own user entry.
 */
export function getActivityLogUsers(
  businessId: string,
  requestingUserId: string,
): { id: string; name: string; email: string; role: string }[] {
  const access = getBusinessAccess(businessId, requestingUserId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");

  if (access.membership.role !== "administrator") {
    const userRow = getSystemDb()
      .select({ id: users.id, name: users.name, email: users.email })
      .from(users)
      .where(eq(users.id, requestingUserId))
      .get();
    return userRow
      ? [{ id: userRow.id, name: userRow.name, email: userRow.email, role: "standard" }]
      : [];
  }

  return listBusinessUsers(businessId, requestingUserId).map(({ user, membership }) => ({
    id: user.id,
    name: user.name,
    email: user.email,
    role: membership.role,
  }));
}

/**
 * Seven years: how long the corporate tax law wants records kept (tax.gov.ae,
 * 28 August 2025, looked up on 29 December 2026). VAT alone asks for five.
 */
const DEFAULT_RETENTION_DAYS = 2555;

/**
 * The entries a clean-up may delete: about papers that never reach the books,
 * lists and preferences, and who looked at something. Any other type stays for good, also one added later:
 * the law wants the corrections of accounts and tax invoices on record. "employee" stays because salaries,
 * monthly pay and leave are logged under it; "business" because a restored backup replaces the books.
 */
const CLEANED_TYPES = [
  "sales_quote", "sales_order", "sales_proforma", "purchase_quote", "purchase_order", "purchase_proforma",
  "customer", "supplier", "inventory_item", "inventory_location", "project", "department",
  "email", "email_dispatch", "email_settings", "email_template", "bill_scan", "bank_rule",
  "custom_field", "payment_term", "unit_of_measure", "document_template", "settings",
  "user_access", "platform_admin_access",
];

export interface ActivityLogSettings {
  retentionEnabled: boolean;
  retentionDays: number;
  lastCleanupAt: string | null;
  lastCleanupCount: number;
}

/**
 * Fetches activity log retention policy settings.
 */
export function getActivityLogSettings(
  businessId: string,
  requestingUserId: string,
): ActivityLogSettings {
  const access = getBusinessAccess(businessId, requestingUserId);
  if (!access) throw new Error("BUSINESS_ACCESS_DENIED");

  const sqlite = getBusinessDb(businessId, requestingUserId).sqlite;
  const row = sqlite
    .prepare(`
      SELECT retention_enabled, retention_days, last_cleanup_at, last_cleanup_count
      FROM activity_log_settings
      WHERE business_id = ?
      LIMIT 1
    `)
    .get(businessId) as {
      retention_enabled: number;
      retention_days: number;
      last_cleanup_at: string | null;
      last_cleanup_count: number;
    } | undefined;

  if (!row) {
    return {
      retentionEnabled: false,
      retentionDays: DEFAULT_RETENTION_DAYS,
      lastCleanupAt: null,
      lastCleanupCount: 0,
    };
  }

  return {
    retentionEnabled: Boolean(row.retention_enabled),
    retentionDays: row.retention_days ?? DEFAULT_RETENTION_DAYS,
    lastCleanupAt: row.last_cleanup_at ?? null,
    lastCleanupCount: row.last_cleanup_count ?? 0,
  };
}

/**
 * Updates activity log retention policy settings (Admin only).
 */
export function updateActivityLogSettings(
  businessId: string,
  requestingUserId: string,
  input: { retentionEnabled: boolean; retentionDays: number },
): ActivityLogSettings {
  assertBusinessAdministrator(businessId, requestingUserId);

  const days = Math.min(Math.max(Number(input.retentionDays) || DEFAULT_RETENTION_DAYS, 7), 3650);
  const enabled = Boolean(input.retentionEnabled);
  const now = new Date().toISOString();
  const before = getActivityLogSettings(businessId, requestingUserId);

  const sqlite = getBusinessDb(businessId, requestingUserId).sqlite;

  const existing = sqlite
    .prepare("SELECT id FROM activity_log_settings WHERE business_id = ?")
    .get(businessId) as { id: string } | undefined;

  if (existing) {
    sqlite
      .prepare(`
        UPDATE activity_log_settings
        SET retention_enabled = ?, retention_days = ?, updated_at = ?
        WHERE business_id = ?
      `)
      .run(enabled ? 1 : 0, days, now, businessId);
  } else {
    sqlite
      .prepare(`
        INSERT INTO activity_log_settings (
          id, business_id, retention_enabled, retention_days,
          last_cleanup_at, last_cleanup_count, created_at, updated_at
        ) VALUES (?, ?, ?, ?, NULL, 0, ?, ?)
      `)
      .run(randomUUID(), businessId, enabled ? 1 : 0, days, now, now);
  }

  recordActivity(businessId, {
    userId: requestingUserId,
    action: "settings_changed",
    entityType: "activity_log_retention",
    entityId: "retention-policy",
    summary: `Changed how long activity is kept: ${whatChanged([
      { label: "Delete old activity automatically", from: before.retentionEnabled, to: enabled },
      { label: "Keep activity for", from: `${before.retentionDays} days`, to: `${days} days` },
    ]) || "nothing changed"}`,
    details: { retentionEnabled: enabled, retentionDays: days },
    sqlite,
  });

  return getActivityLogSettings(businessId, requestingUserId);
}

/**
 * Executes log retention pruning, deleting logs older than specified retention days.
 */
export function runActivityLogCleanup(
  businessId: string,
  requestingUserId: string,
  overrideDays?: number,
): { deletedCount: number; cutoffDate: string; lastCleanupAt: string } {
  assertBusinessAdministrator(businessId, requestingUserId);

  const sqlite = getBusinessDb(businessId, requestingUserId).sqlite;
  const currentSettings = getActivityLogSettings(businessId, requestingUserId);

  const rawDays = overrideDays ?? currentSettings.retentionDays;
  const days = Math.min(3650, Math.max(7, Number.isFinite(rawDays) ? Math.trunc(rawDays) : DEFAULT_RETENTION_DAYS));
  const cutoffTime = Date.now() - days * 24 * 60 * 60 * 1000;
  const cutoffDate = new Date(cutoffTime).toISOString();
  const now = new Date().toISOString();

  // The purge and its audit event go together: if the event cannot be stored
  // in the platform's append-only audit trail, nothing is deleted.
  const deletedCount = sqlite.transaction(() => {
    const deleteResult = sqlite
      .prepare(`
        DELETE FROM activity_logs
        WHERE business_id = ? AND created_at < ? AND (action = 'viewed' OR entity_type IN (${CLEANED_TYPES.map(() => "?").join(", ")}))
      `)
      .run(businessId, cutoffDate, ...CLEANED_TYPES);
    const removed = deleteResult.changes;

    // Update settings record with cleanup timestamp and count
    const existing = sqlite
      .prepare("SELECT id FROM activity_log_settings WHERE business_id = ?")
      .get(businessId) as { id: string } | undefined;

    if (existing) {
      sqlite
        .prepare(`
          UPDATE activity_log_settings
          SET last_cleanup_at = ?, last_cleanup_count = ?, updated_at = ?
          WHERE business_id = ?
        `)
        .run(now, removed, now, businessId);
    } else {
      sqlite
        .prepare(`
          INSERT INTO activity_log_settings (
            id, business_id, retention_enabled, retention_days,
            last_cleanup_at, last_cleanup_count, created_at, updated_at
          ) VALUES (?, ?, 0, ?, ?, ?, ?, ?)
        `)
        .run(randomUUID(), businessId, days, now, removed, now, now);
    }

    recordAuditEvent({
      action: "activity_log.purged",
      actorUserId: requestingUserId,
      businessId,
      targetType: "activity_log",
      targetId: businessId,
      at: now,
      metadata: { deletedCount: removed, cutoffDate, retentionDays: days, overrideDays: overrideDays ?? null },
    });
    return removed;
  }).immediate();

  if (deletedCount > 0) {
    recordActivity(businessId, {
      userId: requestingUserId,
      action: "deleted",
      entityType: "activity_log_retention",
      entityId: "retention-cleanup",
      summary: `Deleted ${deletedCount} activity ${deletedCount === 1 ? "entry" : "entries"} older than ${days} days`,
      details: { deletedCount, cutoffDate, retentionDays: days },
      sqlite,
    });
  }

  return {
    deletedCount,
    cutoffDate,
    lastCleanupAt: now,
  };
}
