import "server-only";
import { headers } from "next/headers";
import { auth } from "@/core/auth/auth";
import { getSystemSqlite } from "@/core/db/system";
import { logger } from "@/core/logger";

const LOG_RETENTION_DAYS = 90;

function businessIdFromPath(path: string | undefined): string | undefined {
  return path?.match(/\/b\/([^/?#]+)/)?.[1];
}

function pathOf(url: string | null | undefined): string | undefined {
  if (!url) return undefined;
  try {
    return new URL(url, "http://local").pathname;
  } catch {
    return undefined;
  }
}

/** The signed-in person (if any) for a set of request headers. Never throws. */
export async function userIdFromHeaders(requestHeaders: Headers): Promise<string | undefined> {
  try {
    const session = await auth.api.getSession({ headers: requestHeaders });
    return session?.user.id;
  } catch {
    return undefined;
  }
}

/** Who and where for the current request: the person, the business and the page they were on. */
export async function currentLogContext(): Promise<{ userId?: string; businessId?: string; path?: string }> {
  try {
    const h = await headers();
    const path = pathOf(h.get("referer")) ?? pathOf(h.get("next-url"));
    return { userId: await userIdFromHeaders(h), businessId: businessIdFromPath(path), path };
  } catch {
    return {};
  }
}

/** Logs an error a server action caught and turned into a plain message for the person. */
export async function logActionError(error: unknown): Promise<void> {
  const context = await currentLogContext();
  const message = error instanceof Error ? error.message : String(error);
  logger.error(`Action failed: ${message.split("\n")[0].slice(0, 300)}`, {
    userId: context.userId,
    businessId: context.businessId,
    error: error instanceof Error ? error : undefined,
    metadata: { path: context.path },
  });
}

export { businessIdFromPath, pathOf };

/** Deletes log lines older than the retention period. */
export function pruneOldLogs(): void {
  try {
    const cutoff = new Date(Date.now() - LOG_RETENTION_DAYS * 86_400_000).toISOString();
    getSystemSqlite().prepare("DELETE FROM system_logs WHERE created_at < ?").run(cutoff);
  } catch (error) {
    console.error("[logs] Could not prune old log lines:", error);
  }
}
