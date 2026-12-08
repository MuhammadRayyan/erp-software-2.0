"use client";

import { useMemo, useState } from "react";
import { ListToolbar, SearchInput, StatusFilterSelect } from "@/components/list-toolbar";
import { ListTableCard } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { formatDateTime } from "@/core/format";

export type AuditLogRow = {
  id: string;
  level: "debug" | "info" | "warn" | "error";
  message: string;
  userId: string | null;
  businessId: string | null;
  createdAt: string;
  actorName?: string | null;
  actorEmail?: string | null;
  businessName?: string | null;
};

const LEVEL_OPTIONS = [
  { value: "", label: "All levels" },
  { value: "info", label: "Info" },
  { value: "warn", label: "Warning" },
  { value: "error", label: "Error" },
];

const LEVEL_BADGE = {
  debug: { tone: "neutral", label: "Debug" },
  info: { tone: "info", label: "Info" },
  warn: { tone: "warning", label: "Warning" },
  error: { tone: "danger", label: "Error" },
} as const;

export function AuditLogTable({ logs }: { logs: AuditLogRow[] }) {
  const [query, setQuery] = useState("");
  const [level, setLevel] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return logs.filter(
      (l) =>
        (!level || l.level === level) &&
        (!q || [l.message, l.actorName ?? "", l.actorEmail ?? "", l.businessName ?? ""].some((v) => v.toLowerCase().includes(q))),
    );
  }, [logs, query, level]);

  return (
    <div>
      <ListToolbar>
        <SearchInput value={query} onChange={setQuery} placeholder="Search events, people, businesses…" />
        <StatusFilterSelect value={level} onChange={setLevel} options={LEVEL_OPTIONS} ariaLabel="Filter by level" />
      </ListToolbar>
      <ListTableCard>
        {filtered.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted-foreground">
            {logs.length === 0 ? "No events yet." : "No events match your filters."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl">
              <thead>
                <tr>
                  <th className="w-44">Time</th>
                  <th className="w-28">Level</th>
                  <th>Event</th>
                  <th className="w-48">By</th>
                  <th className="w-48">Business</th>
                </tr>
              </thead>
              <tbody>
                {filtered.map((log) => {
                  const badge = LEVEL_BADGE[log.level] ?? LEVEL_BADGE.info;
                  return (
                    <tr key={log.id}>
                      <td className="whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(log.createdAt)}</td>
                      <td><Badge tone={badge.tone}>{badge.label}</Badge></td>
                      <td className="col-wrap py-2">{log.message}</td>
                      <td className="col-wrap py-2">
                        {log.actorName ? (
                          <>
                            <p className="text-foreground">{log.actorName}</p>
                            <p className="text-xs text-muted-foreground">{log.actorEmail}</p>
                          </>
                        ) : (
                          <span className="text-muted-foreground">System</span>
                        )}
                      </td>
                      <td className="col-wrap text-muted-foreground">{log.businessName ?? "—"}</td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </ListTableCard>
    </div>
  );
}
