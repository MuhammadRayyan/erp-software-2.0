import Link from "@/components/ui/link";
import { statSync } from "node:fs";
import { notFound } from "next/navigation";
import { Button } from "@/components/ui/button";
import { ErrorLogTable } from "@/components/error-log-table";
import { SettingsShell } from "@/components/settings-shell";
import { SettingsTabs, type SettingsTab } from "@/components/settings-tabs";
import { requireModule } from "@/core/permissions/require-module";
import { getBusinessPaths, SYSTEM_DB_PATH } from "@/core/db/paths";
import { openBusinessDatabase } from "@/core/db/business";
import { getSystemSqlite } from "@/core/db/system";
import { listLogs, listLogUsers, type LogFilters } from "@/core/logging/log-query";
import { SystemHealthClient, type SystemHealthData } from "./system-health-client";

export const metadata = { title: "Error log" };

function systemHealthData(businessId: string, directoryKey: string): SystemHealthData {
  // 1. Process & Memory Metrics
  const uptimeSeconds = Math.round(process.uptime());
  const mem = process.memoryUsage();
  const memory = {
    heapUsedMb: Math.round((mem.heapUsed / 1024 / 1024) * 10) / 10,
    heapTotalMb: Math.round((mem.heapTotal / 1024 / 1024) * 10) / 10,
    rssMb: Math.round((mem.rss / 1024 / 1024) * 10) / 10,
  };

  // 2. Business Database & WAL Metrics
  const paths = getBusinessPaths(directoryKey);
  const dbFileStat = statSync(paths.database, { throwIfNoEntry: false });
  const walFileStat = statSync(paths.database + "-wal", { throwIfNoEntry: false });
  const shmFileStat = statSync(paths.database + "-shm", { throwIfNoEntry: false });

  const { sqlite: businessSqlite } = openBusinessDatabase(directoryKey);

  const pageSize = (businessSqlite.prepare("PRAGMA page_size").get() as { page_size: number } | undefined)?.page_size ?? 4096;
  const pageCount = (businessSqlite.prepare("PRAGMA page_count").get() as { page_count: number } | undefined)?.page_count ?? 0;
  const journalMode = (businessSqlite.prepare("PRAGMA journal_mode").get() as { journal_mode: string } | undefined)?.journal_mode ?? "wal";
  const busyTimeout = (businessSqlite.prepare("PRAGMA busy_timeout").get() as { timeout: number } | undefined)?.timeout ?? 5000;
  const synchronous = (businessSqlite.prepare("PRAGMA synchronous").get() as { synchronous: number } | undefined)?.synchronous ?? 1;
  const foreignKeys = (businessSqlite.prepare("PRAGMA foreign_keys").get() as { foreign_keys: number } | undefined)?.foreign_keys ?? 1;
  const bizTablesRow = businessSqlite.prepare("SELECT count(*) as count FROM sqlite_master WHERE type='table'").get() as { count: number } | undefined;

  const dbSizeBytes = dbFileStat?.size ?? 0;
  const walSizeBytes = walFileStat?.size ?? 0;
  const shmSizeBytes = shmFileStat?.size ?? 0;

  // 3. System Database & WAL Metrics
  const sysDbStat = statSync(SYSTEM_DB_PATH, { throwIfNoEntry: false });
  const sysWalStat = statSync(SYSTEM_DB_PATH + "-wal", { throwIfNoEntry: false });
  const sysSqlite = getSystemSqlite();
  const sysTablesRow = sysSqlite.prepare("SELECT count(*) as count FROM sqlite_master WHERE type='table'").get() as { count: number } | undefined;

  const sysDbSizeBytes = sysDbStat?.size ?? 0;
  const sysWalSizeBytes = sysWalStat?.size ?? 0;

  return {
    businessId,
    uptimeSeconds,
    environment: process.env.NODE_ENV ?? "development",
    nodeVersion: process.version,
    memory,
    businessDb: {
      databaseSizeBytes: dbSizeBytes,
      walSizeBytes,
      shmSizeBytes,
      totalSizeBytes: dbSizeBytes + walSizeBytes + shmSizeBytes,
      pageSize,
      pageCount,
      journalMode,
      busyTimeout,
      synchronous,
      foreignKeys,
      tableCount: bizTablesRow?.count ?? 0,
    },
    systemDb: {
      databaseSizeBytes: sysDbSizeBytes,
      walSizeBytes: sysWalSizeBytes,
      totalSizeBytes: sysDbSizeBytes + sysWalSizeBytes,
      tableCount: sysTablesRow?.count ?? 0,
    },
  };
}

/**
 * Errors recorded in this business, for its administrators: who hit them, on
 * which page, and the likely cause in plain words. Platform admins also get the
 * server's health (memory, databases, telemetry).
 */
export default async function ErrorLogPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "settings");
  const isSuperAdmin = Boolean(user.isSuperAdmin);
  if (access.membership.role !== "administrator" && !isSuperAdmin) notFound();

  const sp = await searchParams;
  const text = (key: string) => (typeof sp[key] === "string" ? (sp[key] as string) : undefined);
  const level = text("level");
  const rows = listLogs({
    businessId,
    userId: text("user"),
    level: level === "warn" || level === "all" ? (level as LogFilters["level"]) : "error",
    search: text("q"),
  });

  const tabs: SettingsTab[] = [
    { value: "log", label: "Error log", content: <ErrorLogTable rows={rows} users={listLogUsers(businessId)} /> },
  ];
  if (isSuperAdmin) {
    tabs.push({
      value: "health",
      label: "System health",
      content: (
        <div className="space-y-4">
          <div className="flex justify-end">
            <Button asChild variant="secondary" size="sm">
              <Link href="/admin/engine-health">Platform engine health</Link>
            </Button>
          </div>
          <SystemHealthClient initialData={systemHealthData(businessId, access.business.directoryKey)} />
        </div>
      ),
    });
  }

  return (
    <SettingsShell businessId={businessId} title="Error log">
      <SettingsTabs ariaLabel="Error log sections" tabs={tabs} />
    </SettingsShell>
  );
}
