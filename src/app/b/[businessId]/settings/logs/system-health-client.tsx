"use client";

import { useTransition } from "react";
import { useRouter } from "next/navigation";
import { RefreshCw } from "lucide-react";
import { Button } from "@/components/ui/button";
import { AdminSection } from "@/app/admin/admin-ui";
import { formatBytes } from "@/core/format";

export type SystemHealthData = {
  uptimeSeconds: number;
  environment: string;
  nodeVersion: string;
  memory: {
    heapUsedMb: number;
    heapTotalMb: number;
    rssMb: number;
  };
  businessDb: {
    databaseSizeBytes: number;
    walSizeBytes: number;
    shmSizeBytes: number;
    totalSizeBytes: number;
    pageSize: number;
    pageCount: number;
    journalMode: string;
    busyTimeout: number;
    synchronous: number;
    foreignKeys: number;
    tableCount: number;
  };
  systemDb: {
    databaseSizeBytes: number;
    walSizeBytes: number;
    totalSizeBytes: number;
    tableCount: number;
  };
};

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

const SYNCHRONOUS: Record<number, string> = { 0: "OFF", 1: "NORMAL", 2: "FULL", 3: "EXTRA" };

/** Same label/value list as the platform admin System health page. */
function Facts({ rows }: { rows: [string, React.ReactNode][] }) {
  return (
    <dl className="divide-y divide-border text-[13px]">
      {rows.map(([label, value]) => (
        <div key={label} className="flex items-center justify-between gap-4 py-2 first:pt-0 last:pb-0">
          <dt className="text-muted-foreground">{label}</dt>
          <dd className="text-right font-medium text-foreground tabular-nums">{value}</dd>
        </div>
      ))}
    </dl>
  );
}

/** Measured figures for this server process and its databases (platform admins only). */
export function SystemHealthClient({ initialData: data }: { initialData: SystemHealthData }) {
  const router = useRouter();
  const [refreshing, startTransition] = useTransition();

  return (
    <div className="space-y-4">
      <div className="flex justify-end">
        <Button variant="secondary" size="sm" onClick={() => startTransition(() => router.refresh())} loading={refreshing}>
          <RefreshCw className="size-3.5" /> Refresh
        </Button>
      </div>
      <div className="grid items-start gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <AdminSection title="Server">
          <Facts
            rows={[
              ["Uptime", formatUptime(data.uptimeSeconds)],
              ["Environment", data.environment],
              ["Node.js", data.nodeVersion],
              ["Heap memory", `${data.memory.heapUsedMb} of ${data.memory.heapTotalMb} MB`],
              ["App memory", `${data.memory.rssMb} MB`],
            ]}
          />
        </AdminSection>

        <AdminSection title="Business database">
          <Facts
            rows={[
              ["Size", formatBytes(data.businessDb.databaseSizeBytes)],
              ["Write-ahead log", formatBytes(data.businessDb.walSizeBytes)],
              ["Journal mode", data.businessDb.journalMode.toUpperCase()],
              ["Tables", data.businessDb.tableCount],
              ["Pages", data.businessDb.pageCount],
              ["Busy timeout", `${data.businessDb.busyTimeout} ms`],
              ["Foreign keys", data.businessDb.foreignKeys ? "On" : "Off"],
              ["Synchronous", SYNCHRONOUS[data.businessDb.synchronous] ?? data.businessDb.synchronous],
            ]}
          />
        </AdminSection>

        <AdminSection title="System database">
          <Facts
            rows={[
              ["Size", formatBytes(data.systemDb.databaseSizeBytes)],
              ["Write-ahead log", formatBytes(data.systemDb.walSizeBytes)],
              ["Tables", data.systemDb.tableCount],
            ]}
          />
        </AdminSection>
      </div>
    </div>
  );
}
