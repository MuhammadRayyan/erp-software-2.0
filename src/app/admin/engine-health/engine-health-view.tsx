"use client";

import { useState } from "react";
import { RefreshCw } from "lucide-react";
import Link from "@/components/ui/link";
import { toast } from "@/lib/toast";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { PageHeader } from "@/components/page-header";
import { formatBytes } from "@/core/format";
import { AdminSection, SummaryStrip } from "../admin-ui";
import { getEngineDiagnosticsAction, type EngineDiagnostics } from "./actions";

function formatUptime(seconds: number): string {
  const d = Math.floor(seconds / 86400);
  const h = Math.floor((seconds % 86400) / 3600);
  const m = Math.floor((seconds % 3600) / 60);
  if (d > 0) return `${d}d ${h}h`;
  if (h > 0) return `${h}h ${m}m`;
  return `${m}m`;
}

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

export function EngineHealthView({ initialData }: { initialData: EngineDiagnostics }) {
  const [data, setData] = useState(initialData);
  const [refreshing, setRefreshing] = useState(false);

  async function refresh() {
    setRefreshing(true);
    try {
      setData(await getEngineDiagnosticsAction());
    } catch {
      toast.error("Couldn't refresh. Try again.");
    } finally {
      setRefreshing(false);
    }
  }

  const healthy = data.status === "ok";
  const usedSystemMb = data.processInfo.totalSystemMemoryMb - data.processInfo.freeSystemMemoryMb;
  const email = data.emailSystem;
  const emailState = !email.configured
    ? { tone: "warning" as const, label: "Not set up" }
    : { tone: "success" as const, label: email.source === "platform" ? "Platform mailbox" : "Server settings" };

  return (
    <div className="space-y-5">
      <PageHeader
        title="System health"
        badges={<Badge tone={healthy ? "success" : "danger"}>{healthy ? "Healthy" : "Needs attention"}</Badge>}
        meta={<div className="mt-2">
          <SummaryStrip
            items={[
              { label: "uptime", value: formatUptime(data.uptimeSeconds) },
              { label: "database response", value: `${data.database.latencyMs} ms` },
              { label: "app memory", value: `${Math.round(data.memory.rssMb)} MB` },
            ]}
          />
        </div>}
      >
        <Button variant="secondary" onClick={refresh} loading={refreshing}>
          <RefreshCw className="size-4" /> Refresh
        </Button>
      </PageHeader>

      <div className="grid items-start gap-5 lg:grid-cols-2 xl:grid-cols-3">
        <AdminSection title="Server">
          <Facts
            rows={[
              ["App version", data.processInfo.version],
              ["Environment", data.processInfo.environment],
              ["Node.js", data.processInfo.nodeVersion],
              ["CPU cores", data.processInfo.cpuCores],
              ["Server memory", `${(usedSystemMb / 1024).toFixed(1)} GB of ${(data.processInfo.totalSystemMemoryMb / 1024).toFixed(1)} GB`],
              ["Bill reading", data.billReader ? <Badge key="b" tone="success">On</Badge> : <span key="b">Off: no GEMINI_API_KEY</span>],
            ]}
          />
        </AdminSection>

        <AdminSection title="Database">
          <Facts
            rows={[
              [
                "Status",
                <Badge key="db" tone={data.database.status === "connected" ? "success" : "danger"}>
                  {data.database.status === "connected" ? "Connected" : "Error"}
                </Badge>,
              ],
              ["Journal mode", data.database.journalMode.toUpperCase()],
              ["System database", formatBytes(data.database.totalSizeBytes)],
              ["Business databases", `${data.tenancy.totalBusinesses} · ${formatBytes(data.businessDataBytes)}`],
            ]}
          />
        </AdminSection>

        <AdminSection
          title="Email"
          actions={
            <Link href="/admin/settings" className="text-xs font-medium text-primary hover:underline">
              Settings
            </Link>
          }
        >
          <Facts
            rows={[
              ["Sending", <Badge key="s" tone={emailState.tone}>{emailState.label}</Badge>],
              ["Sender", email.fromEmail ?? "—"],
              ["Server", email.host ? `${email.host}:${email.port}` : "—"],
            ]}
          />
        </AdminSection>
      </div>
    </div>
  );
}
