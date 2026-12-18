"use client";

import { usePathname, useRouter, useSearchParams } from "next/navigation";
import { ListToolbar, ToolbarSelect } from "@/components/list-toolbar";
import { ListPagination, type PaginationInfo } from "@/components/list-pagination";
import { ListTableCard } from "@/components/ui/data-table";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { formatDate, formatDateTime } from "@/core/format";
import { AUDIT_ACTIONS, type AuditEventRow } from "@/core/admin/audit-actions";
import { ACCOUNT_TYPE_LABELS, planOf } from "@/core/admin/plans";
import { ACCOUNT_FEATURES, type AccountFeatureDefinition } from "@/core/permissions/account-features";
import { getModuleDefinition } from "@/core/permissions/module-access";

const ACTION_GROUPS = [
  { value: "business.", label: "Businesses" },
  { value: "member.", label: "Team members" },
  { value: "account.", label: "Accounts" },
  { value: "platform_admin.", label: "Platform admins" },
  { value: "platform.", label: "Platform settings" },
  { value: "activity_log.", label: "Activity log" },
];

const ACTION_OPTIONS = [
  { value: "", label: "All actions" },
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
  const router = useRouter();
  const pathname = usePathname() ?? "/admin/audit";
  const searchParams = useSearchParams();
  const business = searchParams.get("business") ?? "";
  const actor = searchParams.get("actor") ?? "";
  const action = searchParams.get("action") ?? "";
  const filtered = Boolean(business || actor || action);

  const setParam = (key: string, value: string) => {
    const params = new URLSearchParams(searchParams.toString());
    if (value) params.set(key, value);
    else params.delete(key);
    params.delete("page");
    const query = params.toString();
    router.replace(query ? `${pathname}?${query}` : pathname, { scroll: false });
  };

  return (
    <div>
      <ListToolbar>
        <ToolbarSelect
          value={business}
          onChange={(value) => setParam("business", value)}
          ariaLabel="Business"
          options={[{ value: "", label: "All businesses" }, ...businesses.map((b) => ({ value: b.id, label: b.name }))]}
        />
        <ToolbarSelect
          value={actor}
          onChange={(value) => setParam("actor", value)}
          ariaLabel="Person"
          options={[{ value: "", label: "Everyone" }, ...actors.map((a) => ({ value: a.id, label: a.name || a.email || a.id }))]}
        />
        <ToolbarSelect value={action} onChange={(value) => setParam("action", value)} ariaLabel="Action" options={ACTION_OPTIONS} />
      </ListToolbar>
      {rows.length === 0 ? (
        <EmptyState title={filtered ? "No events match these filters" : "No events yet"} />
      ) : (
        <ListTableCard>
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl">
              <thead>
                <tr>
                  <th className="w-44">Time</th>
                  <th className="w-56">Action</th>
                  <th>Details</th>
                  <th className="w-52">By</th>
                  <th className="w-48">Business</th>
                </tr>
              </thead>
              <tbody>
                {rows.map((row) => (
                  <tr key={row.id}>
                    <td className="whitespace-nowrap text-muted-foreground tabular-nums">{formatDateTime(row.at)}</td>
                    <td className="col-wrap py-2 text-foreground">{row.actionLabel}</td>
                    <td className="col-wrap py-2 text-muted-foreground">{describe(row) ?? "—"}</td>
                    <td className="col-wrap py-2">
                      {row.actorUserId ? (
                        <>
                          <p className="flex flex-wrap items-center gap-1.5 text-foreground">
                            {row.actorName ?? "Deleted user"}
                            {row.actorKind === "platform_admin" ? <Badge tone="info">Platform admin</Badge> : null}
                          </p>
                          <p className="text-xs text-muted-foreground">{row.actorEmail}</p>
                        </>
                      ) : (
                        <span className="text-muted-foreground">System</span>
                      )}
                    </td>
                    <td className="col-wrap text-muted-foreground">{row.businessName ?? "—"}</td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ListTableCard>
      )}
      {pagination.total > 0 ? (
        <ListPagination pathname={pathname} searchParams={new URLSearchParams(searchParams.toString())} info={pagination} className="mt-3" />
      ) : null}
    </div>
  );
}
