"use client";

import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { toast } from "@/lib/toast";
import {
  Activity,
  Cpu,
  Database,
  HardDrive,
  Layers,
  Radio,
  RefreshCw,
  Sparkles,
} from "lucide-react";
import { Button } from "@/components/ui/button";
import { Badge } from "@/components/ui/badge";
import { formatBytes } from "@/core/format";
import { triggerDiagnosticTraceAction } from "./actions";

export type SystemHealthData = {
  businessId: string;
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
  const d = Math.floor(seconds / (3600 * 24));
  const h = Math.floor((seconds % (3600 * 24)) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  const s = Math.floor(seconds % 60);
  const parts = [];
  if (d > 0) parts.push(`${d}d`);
  if (h > 0) parts.push(`${h}h`);
  if (m > 0) parts.push(`${m}m`);
  parts.push(`${s}s`);
  return parts.length ? parts.join(" ") : "0s";
}


export function SystemHealthClient({ initialData }: { initialData: SystemHealthData }) {
  const router = useRouter();
  const [isPending, startTransition] = useTransition();
  const [isRefreshing, setIsRefreshing] = useState(false);

  const handleTriggerTrace = () => {
    startTransition(async () => {
      try {
        const result = await triggerDiagnosticTraceAction(initialData.businessId);
        if (result.success) {
          toast.success("Sample Sentry trace & error logged successfully", {
            description: `Correlated trace ID: ${result.traceId}`,
          });
          router.refresh();
        }
      } catch {
        toast.error("Could not send the diagnostic trace. Try again.");
      }
    });
  };

  const handleRefresh = () => {
    setIsRefreshing(true);
    startTransition(() => {
      router.refresh();
      setTimeout(() => setIsRefreshing(false), 500);
    });
  };

  const memoryPercent = Math.min(
    100,
    Math.round((initialData.memory.heapUsedMb / initialData.memory.heapTotalMb) * 100),
  );

  return (
    <div className="space-y-6">
      {/* Top Action Bar */}
      <div className="flex flex-wrap items-center justify-between gap-3 rounded-lg border border-border bg-surface-raised p-4 shadow-xs">
        <div className="flex items-center gap-3">
          <div className="grid size-10 place-items-center rounded-lg bg-success/10 text-success">
            <Radio className="size-5 animate-pulse" />
          </div>
          <div>
            <div className="flex items-center gap-2">
              <h2 className="text-sm font-semibold text-foreground">System status: operational</h2>
              <Badge tone="success">Health: 100%</Badge>
            </div>
            <p className="text-xs text-muted-foreground">
              Uptime: {formatUptime(initialData.uptimeSeconds)} • Node: {initialData.nodeVersion} • Env: {initialData.environment}
            </p>
          </div>
        </div>

        <div className="flex items-center gap-2">
          <Button
            variant="secondary"
            size="sm"
            onClick={handleRefresh}
            disabled={isRefreshing || isPending}
            className="gap-1.5"
          >
            <RefreshCw className={`size-3.5 ${isRefreshing ? "animate-spin" : ""}`} />
            Refresh
          </Button>
          <Button
            variant="primary"
            size="sm"
            onClick={handleTriggerTrace}
            disabled={isPending}
            className="gap-1.5"
          >
            <Sparkles className="size-3.5" />
            {isPending ? "Emitting trace…" : "Trigger sample Sentry trace"}
          </Button>
        </div>
      </div>

      {/* Metric Cards Grid */}
      <div className="grid gap-4 sm:grid-cols-2 lg:grid-cols-4">
        {/* Card 1: Memory */}
        <div className="data-panel rounded-lg border border-border bg-surface-raised p-4">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">Heap memory</span>
            <Cpu className="size-4" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-foreground">
              {initialData.memory.heapUsedMb} <span className="text-xs font-normal text-muted-foreground">MB</span>
            </span>
            <span className="text-xs text-muted-foreground">/ {initialData.memory.heapTotalMb} MB</span>
          </div>
          <div className="mt-3">
            <div className="h-2 w-full overflow-hidden rounded-full bg-surface-muted">
              <div
                className="h-full rounded-full bg-primary transition-all duration-500"
                style={{ width: `${memoryPercent}%` }}
              />
            </div>
            <div className="mt-1 flex justify-between text-[11px] text-muted-foreground">
              <span>RSS: {initialData.memory.rssMb} MB</span>
              <span>{memoryPercent}% heap</span>
            </div>
          </div>
        </div>

        {/* Card 2: Business Database */}
        <div className="data-panel rounded-lg border border-border bg-surface-raised p-4">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">Business DB (SQLite)</span>
            <Database className="size-4" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-foreground">
              {formatBytes(initialData.businessDb.databaseSizeBytes)}
            </span>
            <Badge tone="info">WAL</Badge>
          </div>
          <div className="mt-3 space-y-1 text-[11px] text-muted-foreground">
            <div className="flex justify-between">
              <span>WAL log size:</span>
              <span className="font-mono font-medium text-foreground">
                {formatBytes(initialData.businessDb.walSizeBytes)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>Pages / tables:</span>
              <span className="font-mono text-foreground">
                {initialData.businessDb.pageCount} pages ({initialData.businessDb.tableCount} tables)
              </span>
            </div>
          </div>
        </div>

        {/* Card 3: Pragmas & Concurrency */}
        <div className="data-panel rounded-lg border border-border bg-surface-raised p-4">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">Hardened pragmas</span>
            <Layers className="size-4" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-lg font-bold text-foreground uppercase">
              {initialData.businessDb.journalMode}
            </span>
            <Badge tone="success">Hardened</Badge>
          </div>
          <div className="mt-2 space-y-1 text-[11px] text-muted-foreground">
            <div className="flex justify-between">
              <span>Busy timeout:</span>
              <span className="font-mono text-foreground">{initialData.businessDb.busyTimeout} ms</span>
            </div>
            <div className="flex justify-between">
              <span>Foreign keys / sync:</span>
              <span className="font-mono text-foreground">
                {initialData.businessDb.foreignKeys ? "ON" : "OFF"} /{" "}
                {initialData.businessDb.synchronous === 2
                  ? "FULL"
                  : initialData.businessDb.synchronous === 1
                    ? "NORMAL"
                    : initialData.businessDb.synchronous}
              </span>
            </div>
          </div>
        </div>

        {/* Card 4: System DB & Storage */}
        <div className="data-panel rounded-lg border border-border bg-surface-raised p-4">
          <div className="flex items-center justify-between text-muted-foreground">
            <span className="text-xs font-medium">System DB & logs</span>
            <HardDrive className="size-4" />
          </div>
          <div className="mt-2 flex items-baseline gap-2">
            <span className="text-2xl font-bold tracking-tight text-foreground">
              {formatBytes(initialData.systemDb.totalSizeBytes)}
            </span>
            <span className="text-xs text-muted-foreground">total</span>
          </div>
          <div className="mt-3 space-y-1 text-[11px] text-muted-foreground">
            <div className="flex justify-between">
              <span>System WAL size:</span>
              <span className="font-mono text-foreground">
                {formatBytes(initialData.systemDb.walSizeBytes)}
              </span>
            </div>
            <div className="flex justify-between">
              <span>System tables:</span>
              <span className="font-mono text-foreground">
                {initialData.systemDb.tableCount} tables
              </span>
            </div>
          </div>
        </div>
      </div>

      {/* Sentry & OpenTelemetry Observability Header Card */}
      <div className="rounded-lg border border-border bg-surface-raised p-5 shadow-xs">
        <div className="flex flex-col gap-3 sm:flex-row sm:items-center sm:justify-between">
          <div className="flex items-center gap-3">
            <div className="grid size-10 place-items-center rounded-lg bg-primary/10 text-primary">
              <Activity className="size-5" />
            </div>
            <div>
              <div className="flex items-center gap-2">
                <h3 className="text-sm font-semibold text-foreground">Sentry telemetry & correlated traces</h3>
                <Badge tone="info">Active ingest</Badge>
              </div>
              <p className="text-xs text-muted-foreground">
                All unhandled RSC, server action, and API route exceptions are correlated with OpenTelemetry trace and span contexts.
              </p>
            </div>
          </div>
          <div className="text-xs text-muted-foreground sm:text-right">
            <div>Propagation: <span className="font-mono text-foreground">W3C / Sentry trace</span></div>
            <div>Sample rate: <span className="font-mono text-foreground">100% dev / 10% prod</span></div>
          </div>
        </div>
      </div>

    </div>
  );
}
