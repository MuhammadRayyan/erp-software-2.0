import { randomUUID } from "node:crypto";
import { getSystemSqlite } from "@/core/db/system";
import { AUDIT_ACTIONS, auditActionLabel, type AuditAction, type AuditActorKind, type AuditEventRow } from "./audit-actions";

export { AUDIT_ACTIONS, auditActionLabel, type AuditAction, type AuditActorKind, type AuditEventRow };

/**
 * Append-only audit trail (system table `audit_events`, v11). Triggers refuse
 * UPDATE and DELETE, so a recorded event cannot be changed or removed from the
 * application.
 *
 * Writes are synchronous on the system connection. Called inside a system
 * transaction, the event commits or rolls back with the action itself; a
 * failed write throws, so a security-relevant action never happens without
 * its record. `recordAuditEventOrLog` is for the few events recorded after an
 * effect that cannot be undone (files already streamed): it never throws but
 * reports the failure loudly (console + system log).
 */

export type AuditEventInput = {
  action: AuditAction;
  /** null for events with no person behind them (background work, migrations). */
  actorUserId: string | null;
  /** Defaults to platform_admin / user from the actor's account, or system without an actor. */
  actorKind?: AuditActorKind;
  businessId?: string | null;
  targetType?: string | null;
  targetId?: string | null;
  ip?: string | null;
  metadata?: Record<string, unknown> | null;
  at?: string;
};

function resolveActorKind(actorUserId: string | null): AuditActorKind {
  if (!actorUserId) return "system";
  const row = getSystemSqlite()
    .prepare(`SELECT "is_super_admin" AS isSuperAdmin FROM "user" WHERE "id" = ?`)
    .get(actorUserId) as { isSuperAdmin: number } | undefined;
  return row?.isSuperAdmin ? "platform_admin" : "user";
}

/** Records one event; throws when it cannot be stored. */
export function recordAuditEvent(input: AuditEventInput): string {
  if (!(input.action in AUDIT_ACTIONS)) throw new Error(`Unknown audit action: ${input.action}`);
  const id = randomUUID();
  getSystemSqlite()
    .prepare(`
      INSERT INTO "audit_events" (
        "id", "at", "actor_user_id", "actor_kind", "business_id", "action",
        "target_type", "target_id", "ip", "metadata_json"
      ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `)
    .run(
      id,
      input.at ?? new Date().toISOString(),
      input.actorUserId,
      input.actorKind ?? resolveActorKind(input.actorUserId),
      input.businessId ?? null,
      input.action,
      input.targetType ?? null,
      input.targetId ?? null,
      input.ip && input.ip !== "unknown" ? input.ip.slice(0, 64) : null,
      input.metadata ? JSON.stringify(input.metadata) : null,
    );
  return id;
}

/** Reports a failed audit or activity-log write loudly: console plus the platform error log. */
export function reportAuditWriteFailure(
  message: string,
  context: { businessId?: string | null; userId?: string | null; error?: unknown; metadata?: Record<string, unknown> },
) {
  console.error(`[audit] ${message}`, context);
  try {
    getSystemSqlite()
      .prepare(`INSERT INTO "system_logs" ("id", "level", "message", "business_id", "user_id", "metadata_json", "created_at") VALUES (?, 'error', ?, ?, ?, ?, ?)`)
      .run(
        randomUUID(),
        message,
        context.businessId ?? null,
        context.userId ?? null,
        JSON.stringify({
          ...context.metadata,
          error: context.error instanceof Error ? { name: context.error.name, message: context.error.message } : context.error ?? null,
        }),
        new Date().toISOString(),
      );
  } catch {
    // The console line above is the last resort.
  }
}

/**
 * For events recorded after an effect that has already happened: never throws,
 * but a failure is written to the console and (if possible) the system log.
 */
export function recordAuditEventOrLog(input: AuditEventInput): string | null {
  try {
    return recordAuditEvent(input);
  } catch (error) {
    reportAuditWriteFailure(`AUDIT_WRITE_FAILED: could not record ${input.action}`, {
      businessId: input.businessId,
      userId: input.actorUserId,
      error,
      metadata: { action: input.action, targetId: input.targetId ?? null },
    });
    return null;
  }
}

/** Runs `fn` and records the event in one IMMEDIATE system transaction (all or nothing). */
export function withAuditEvent<T>(input: AuditEventInput | ((result: T) => AuditEventInput), fn: () => T): T {
  const sqlite = getSystemSqlite();
  const run = sqlite.transaction(() => {
    const result = fn();
    recordAuditEvent(typeof input === "function" ? input(result) : input);
    return result;
  });
  return sqlite.inTransaction ? run() : run.immediate();
}

export type AuditEventFilters = {
  businessId?: string;
  actorUserId?: string;
  action?: string;
  page?: number;
  pageSize?: number;
};

/** One page of audit events, newest first, with people and business names resolved. */
export function listAuditEvents(filters: AuditEventFilters = {}) {
  const sqlite = getSystemSqlite();
  const pageSize = Math.min(Math.max(Math.trunc(filters.pageSize ?? 50) || 50, 1), 200);
  const conditions: string[] = [];
  const params: unknown[] = [];
  if (filters.businessId) {
    conditions.push(`e."business_id" = ?`);
    params.push(filters.businessId);
  }
  if (filters.actorUserId) {
    conditions.push(`e."actor_user_id" = ?`);
    params.push(filters.actorUserId);
  }
  if (filters.action) {
    // A prefix ("member.") filters a group; a full key filters one action.
    if (filters.action.endsWith(".")) {
      conditions.push(`e."action" LIKE ? ESCAPE '\\'`);
      params.push(`${filters.action.replace(/[\\%_]/g, (c) => `\\${c}`)}%`);
    } else {
      conditions.push(`e."action" = ?`);
      params.push(filters.action);
    }
  }
  const where = conditions.length ? `WHERE ${conditions.join(" AND ")}` : "";
  const total = (sqlite.prepare(`SELECT COUNT(*) AS n FROM "audit_events" e ${where}`).get(...params) as { n: number }).n;
  const pageCount = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(Math.max(Math.trunc(filters.page ?? 1) || 1, 1), pageCount);
  const rows = sqlite
    .prepare(`
      SELECT e."id", e."at", e."action", e."actor_kind" AS actorKind, e."actor_user_id" AS actorUserId,
             a."name" AS actorName, a."email" AS actorEmail,
             e."business_id" AS businessId, b."name" AS businessName,
             e."target_type" AS targetType, e."target_id" AS targetId,
             CASE WHEN e."target_type" = 'user' THEN t."email" END AS targetName,
             e."ip", e."metadata_json" AS metadataJson
      FROM "audit_events" e
      LEFT JOIN "user" a ON a."id" = e."actor_user_id"
      LEFT JOIN "businesses" b ON b."id" = e."business_id"
      LEFT JOIN "user" t ON t."id" = e."target_id"
      ${where}
      ORDER BY e."at" DESC, e."rowid" DESC
      LIMIT ? OFFSET ?
    `)
    .all(...params, pageSize, (page - 1) * pageSize) as (Omit<AuditEventRow, "metadata" | "actionLabel"> & { metadataJson: string | null })[];

  return {
    total,
    page,
    pageSize,
    pageCount,
    rows: rows.map(({ metadataJson, ...row }): AuditEventRow => {
      let metadata: Record<string, unknown> | null = null;
      try {
        metadata = metadataJson ? JSON.parse(metadataJson) : null;
      } catch {
        metadata = null;
      }
      return {
        ...row,
        actionLabel: auditActionLabel(row.action),
        // A deleted business keeps its name in the event.
        businessName: row.businessName ?? (typeof metadata?.businessName === "string" ? metadata.businessName : null),
        targetName: row.targetName ?? (typeof metadata?.targetEmail === "string" ? metadata.targetEmail : null),
        metadata,
      };
    }),
  };
}

/** Options for the audit log filters: businesses and people that appear in events. */
export function listAuditFilterOptions() {
  const sqlite = getSystemSqlite();
  const businesses = sqlite
    .prepare(`
      SELECT DISTINCT e."business_id" AS id, COALESCE(b."name", json_extract(e."metadata_json", '$.businessName'), e."business_id") AS name
      FROM "audit_events" e LEFT JOIN "businesses" b ON b."id" = e."business_id"
      WHERE e."business_id" IS NOT NULL
    `)
    .all() as { id: string; name: string }[];
  const actors = sqlite
    .prepare(`
      SELECT DISTINCT e."actor_user_id" AS id, COALESCE(u."name", e."actor_user_id") AS name, u."email" AS email
      FROM "audit_events" e LEFT JOIN "user" u ON u."id" = e."actor_user_id"
      WHERE e."actor_user_id" IS NOT NULL
    `)
    .all() as { id: string; name: string; email: string | null }[];
  const byName = (a: { name: string }, b: { name: string }) => a.name.localeCompare(b.name);
  return { businesses: dedupe(businesses).sort(byName), actors: dedupe(actors).sort(byName) };
}

function dedupe<T extends { id: string }>(rows: T[]) {
  return [...new Map(rows.map((row) => [row.id, row])).values()];
}

/** Platform admin visits are recorded at most once per this window per admin and business. */
export const ADMIN_VIEW_WINDOW_MS = 30 * 60 * 1000;

/**
 * Records a platform admin opening a business they are not a member of, unless
 * the same admin's visit to it was already recorded within the window. The
 * check and insert share one IMMEDIATE transaction, so concurrent page renders
 * (or several server processes) record one event. Returns true when recorded.
 */
export function recordAdminViewIfDue(input: { adminUserId: string; businessId: string; ip?: string | null; now?: number }): boolean {
  const sqlite = getSystemSqlite();
  const now = input.now ?? Date.now();
  const since = new Date(now - ADMIN_VIEW_WINDOW_MS).toISOString();
  const recentVisit = () =>
    sqlite
      .prepare(`
        SELECT 1 FROM "audit_events"
        WHERE "business_id" = ? AND "actor_user_id" = ? AND "action" = 'business.admin_viewed' AND "at" > ?
        LIMIT 1
      `)
      .get(input.businessId, input.adminUserId, since);
  // Most page renders fall inside the window: a plain read, no write lock.
  if (recentVisit()) return false;
  const run = sqlite.transaction(() => {
    if (recentVisit()) return false;
    recordAuditEvent({
      action: "business.admin_viewed",
      actorUserId: input.adminUserId,
      actorKind: "platform_admin",
      businessId: input.businessId,
      targetType: "business",
      targetId: input.businessId,
      ip: input.ip,
      at: new Date(now).toISOString(),
    });
    return true;
  });
  return sqlite.inTransaction ? run() : run.immediate();
}
