import "server-only";
import { getSystemSqlite } from "@/core/db/system";
import type { LogLevel } from "@/core/logger";
import { redactLogEntry } from "./describe-log";

export interface LogRow {
  id: string;
  level: LogLevel;
  message: string;
  traceId: string | null;
  businessId: string | null;
  businessName: string | null;
  userId: string | null;
  userName: string | null;
  userEmail: string | null;
  metadataJson: string | null;
  createdAt: string;
}

export interface LogFilters {
  /** Limit to one business (a business admin's view). */
  businessId?: string;
  userId?: string;
  /** "error" (default) = errors only; "warn" = warnings and errors; "all" = everything stored. */
  level?: "error" | "warn" | "all";
  /** Matches the message, details, person (name or email), business name or reference. */
  search?: string;
  /**
   * A business administrator's view: rows come back without stack traces or
   * server paths (redactLogEntry), and search never matches the hidden details.
   */
  redacted?: boolean;
  limit?: number;
}

/** Newest first, with the person's and business's names for display and filtering. */
export function listLogs(filters: LogFilters = {}): LogRow[] {
  const where: string[] = [];
  const args: unknown[] = [];
  if (filters.businessId) {
    where.push("l.business_id = ?");
    args.push(filters.businessId);
  }
  if (filters.userId) {
    where.push("l.user_id = ?");
    args.push(filters.userId);
  }
  if (filters.level === "warn") where.push("l.level IN ('error', 'warn')");
  else if (filters.level !== "all") where.push("l.level = 'error'");
  const search = filters.search?.trim();
  if (search) {
    const like = `%${search.replace(/[%_]/g, "")}%`;
    if (filters.redacted) {
      where.push("(l.message LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR l.trace_id = ? OR l.id = ? OR (json_valid(l.metadata_json) AND json_extract(l.metadata_json, '$.digest') = ?))");
      args.push(like, like, like, search, search, search);
    } else {
      where.push("(l.message LIKE ? OR l.metadata_json LIKE ? OR u.name LIKE ? OR u.email LIKE ? OR b.name LIKE ? OR l.trace_id = ? OR l.id = ?)");
      args.push(like, like, like, like, like, search, search);
    }
  }
  const limit = Math.min(Math.max(filters.limit ?? 200, 1), 500);
  const rows = getSystemSqlite()
    .prepare(
      `SELECT l.id, l.level, l.message, l.trace_id AS traceId, l.business_id AS businessId, b.name AS businessName,
              l.user_id AS userId, u.name AS userName, u.email AS userEmail, l.metadata_json AS metadataJson,
              l.created_at AS createdAt
         FROM system_logs l
         LEFT JOIN "user" u ON u.id = l.user_id
         LEFT JOIN businesses b ON b.id = l.business_id
        ${where.length ? `WHERE ${where.join(" AND ")}` : ""}
        ORDER BY l.created_at DESC
        LIMIT ${limit}`,
    )
    .all(...args) as LogRow[];
  return filters.redacted ? rows.map(redactLogEntry) : rows;
}

/** People who appear in the logs (for the person filter), optionally for one business. */
export function listLogUsers(businessId?: string): Array<{ id: string; name: string; email: string }> {
  return getSystemSqlite()
    .prepare(
      `SELECT DISTINCT u.id, u.name, u.email FROM system_logs l JOIN "user" u ON u.id = l.user_id
        ${businessId ? "WHERE l.business_id = ?" : ""} ORDER BY u.name`,
    )
    .all(...(businessId ? [businessId] : [])) as Array<{ id: string; name: string; email: string }>;
}
