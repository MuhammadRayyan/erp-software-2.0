"use client";

import { LogList } from "@/components/log-list";
import type { PaginationInfo } from "@/components/list-pagination";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime } from "@/core/format";
import { AUDIT_ACTIONS, type AuditEventRow } from "@/core/admin/audit-actions";
import { ACCOUNT_TYPE_LABELS, planOf } from "@/core/admin/plans";
import { ACCOUNT_FEATURES, type AccountFeatureDefinition } from "@/core/permissions/account-features";
import { getModuleDefinition } from "@/core/permissions/module-access";
import type { CsvColumn } from "@/lib/export-csv";

const ACTION_GROUPS = [
  { value: "business.", label: "Businesses" },
  { value: "member.", label: "Team members" },
  { value: "account.", label: "Accounts" },
  { value: "platform_admin.", label: "Platform admins" },
  { value: "platform.", label: "Platform settings" },
  { value: "activity_log.", label: "Activity log" },
];

const ACTION_OPTIONS = [
  ...ACTION_GROUPS.map((group) => ({ value: group.value, label: `All: ${group.label.toLowerCase()}`, group: group.label })),
  ...Object.entries(AUDIT_ACTIONS).map(([value, label]) => ({
    value,
    label,
    group: ACTION_GROUPS.find((group) => value.startsWith(group.value))?.label,
  })),
];

function text(value: unknown) {
  return typeof value === "string" || typeof value === "number" ? String(value) : null;
}

/** A feature's name; one that several modules share ("Attachments") says which module's it is. */
function featureLabel(key: string) {
  const features = ACCOUNT_FEATURES as readonly AccountFeatureDefinition[];
  const feature = features.find((entry) => entry.key === key);
  if (!feature) return key;
  const shared = features.filter((entry) => entry.label === feature.label).length > 1;
  return shared && feature.module ? `${getModuleDefinition(feature.module)?.label ?? feature.module} ${feature.label.toLowerCase()}` : feature.label;
}

const onOff = (value: unknown) => (value === true ? "on" : value === false ? "off" : "?");

/** "Name “A” → “B”, email a@x → b@x": only what is in `from`/`to`. */
function ownerChanges(from: Record<string, unknown>, to: Record<string, unknown>) {
  const parts: string[] = [];
  if ("name" in to) parts.push(`Name “${text(from.name)}” → “${text(to.name)}”`);
  if ("email" in to) parts.push(`${parts.length ? "email" : "Email"} ${text(from.email)} → ${text(to.email)}`);
  return parts.join(", ") || null;
}

/** "Full" or "Trial · ends 23 Dec 2026", from an account type snapshot. */
function accountTypeText(snapshot: Record<string, unknown>) {
  const label = ACCOUNT_TYPE_LABELS[snapshot.type === "trial" ? "trial" : "full"];
  const lastDay = text(snapshot.trialLastDay);
  return lastDay ? `${label} · ends ${formatDate(lastDay, "DD MMM YYYY")}` : label;
}

/** One short line about what changed, from the event's details. */
function describe(row: AuditEventRow): string | null {
  const m = row.metadata ?? {};
  const from = (m.from ?? {}) as Record<string, unknown>;
  const to = (m.to ?? {}) as Record<string, unknown>;
  switch (row.action) {
    case "business.renamed":
      return `“${text(m.from)}” to “${text(m.to)}”`;
    case "account.limits_changed": {
      const below = m.belowUsage ? " · below what the account uses" : "";
      return `Businesses ${text(from.maxBusinesses)} → ${text(to.maxBusinesses)}, users ${text(from.maxUsers)} → ${text(to.maxUsers)}${below}`;
    }
    case "account.created": {
      // Since 2026-12-18 `type` (Full or Trial); older entries carry `plan`.
      const type = m.type === "trial" ? `Trial · ${text(m.trialDays)} days` : m.type ? null : m.plan ? planOf(text(m.plan)).label : null;
      return [row.targetName, type].filter(Boolean).join(" · ") || null;
    }
    case "account.type_changed":
    case "account.trial_changed":
      return `${accountTypeText(from)} → ${accountTypeText(to)}`;
    case "account.features_changed":
      return Object.keys(to).map((key) => `${featureLabel(key)} ${onOff(from[key])} → ${onOff(to[key])}`).join(", ") || null;
    case "account.owner_updated":
      return ownerChanges(from, to);
    case "account.deleted": {
      const removed = Number(m.teamUsersRemoved ?? 0);
      return `${row.targetName ?? ""}${removed ? ` · ${removed} team ${removed === 1 ? "user" : "users"} removed` : ""}` || null;
    }
    case "account.modules_changed":
      return `Modules: ${Array.isArray(m.to) ? (m.to as string[]).join(", ") : "all"}`;
    case "member.access_changed":
      return `${row.targetName ?? ""} · ${text(from.role)} → ${text(to.role)}`.replace(/^ · /, "");
    case "member.invited":
      return m.refused ? `${row.targetName ?? ""} · not added` : row.targetName;
    case "member.suspended":
    case "member.reactivated": {
      const count = Array.isArray(m.businessIds) ? m.businessIds.length : 1;
      return `${row.targetName ?? ""}${count > 1 ? ` · ${count} businesses` : ""}`;
    }
    case "activity_log.purged":
      return `${text(m.deletedCount)} entries older than ${text(m.retentionDays)} days`;
    case "business.backup_imported":
      return m.originalBusinessName ? `From “${text(m.originalBusinessName)}”` : null;
    case "business.deleted":
      return m.recoverable ? "Kept for restore" : null;
    case "business.backup_downloaded":
      return m.deleted ? "Of a deleted business" : null;
    default:
      return row.targetType === "user" ? row.targetName : null;
  }
}

const byWhom = (row: AuditEventRow) => (row.actorUserId ? row.actorName ?? "Deleted user" : "System");

const COLUMNS = (() => {
  type Cell = { row: { original: AuditEventRow } };
  return [
    { accessorKey: "at", header: "Time", enableHiding: false, meta: { className: "whitespace-nowrap text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => formatDateTime(row.at) },
    { accessorKey: "actionLabel", header: "Action" },
    { id: "details", header: "Details", accessorFn: describe, enableSorting: false, meta: { wrap: true, className: "w-[32%]" }, cell: ({ row: { original: row } }: Cell) => describe(row) ?? <span className="text-muted-foreground">—</span> },
    {
      accessorKey: "actorName",
      header: "By",
      cell: ({ row: { original: row } }: Cell) => (
        <span title={row.actorEmail ?? undefined} className="inline-flex items-center gap-1.5">
          {byWhom(row)}
          {row.actorKind === "platform_admin" ? <Badge tone="info">Platform admin</Badge> : null}
        </span>
      ),
    },
    { accessorKey: "actorEmail", header: "Email", meta: { defaultHidden: true, className: "text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => row.actorEmail ?? "—" },
    { accessorKey: "businessName", header: "Business", cell: ({ row: { original: row } }: Cell) => row.businessName ?? <span className="text-muted-foreground">—</span> },
    { accessorKey: "ip", header: "IP address", enableSorting: false, meta: { defaultHidden: true, className: "text-muted-foreground" }, cell: ({ row: { original: row } }: Cell) => row.ip ?? "—" },
  ];
})();

const CSV: CsvColumn<AuditEventRow>[] = [
  { header: "Time", accessorFn: (row) => formatDateTime(row.at) },
  { header: "Action", accessorKey: "actionLabel" },
  { header: "Details", accessorFn: (row) => describe(row) ?? "" },
  { header: "By", accessorFn: byWhom },
  { header: "Email", accessorFn: (row) => row.actorEmail ?? "" },
  { header: "Business", accessorFn: (row) => row.businessName ?? "" },
  { header: "IP address", accessorFn: (row) => row.ip ?? "" },
];

export function AuditLogTable({
  rows,
  pagination,
  businesses,
  actors,
}: {
  rows: AuditEventRow[];
  pagination: PaginationInfo;
  businesses: { id: string; name: string }[];
  actors: { id: string; name: string; email: string | null }[];
}) {
  return (
    <LogList
      storageKey="admin-audit-log"
      rows={rows}
      pagination={pagination}
      columns={COLUMNS}
      noun="events"
      empty="No events yet"
      filters={[
        { key: "business", label: "Business", all: "All businesses", options: businesses.map((business) => ({ value: business.id, label: business.name })) },
        { key: "user", label: "Person", all: "Everyone", options: actors.map((actor) => ({ value: actor.id, label: actor.name || actor.email || actor.id })) },
        { key: "action", label: "Action", all: "All actions", options: ACTION_OPTIONS },
      ]}
      csv={CSV}
    />
  );
}
