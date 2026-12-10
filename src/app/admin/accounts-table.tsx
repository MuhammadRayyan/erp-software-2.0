"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import { ListToolbar, SearchInput, StatusFilterSelect } from "@/components/list-toolbar";
import { ListTableCard } from "@/components/ui/data-table";
import { Badge } from "@/components/ui/badge";
import { moduleKeys } from "@/core/permissions/module-access";
import { formatDate } from "@/core/format";
import { planOf } from "@/core/admin/plans";
import type { TenantSummaryRow } from "@/core/admin/tenant-service";
import { AccountActionsMenu } from "./account-actions";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "invited", label: "Invited" },
  { value: "read_only", label: "Read-only" },
  { value: "suspended", label: "Suspended" },
];

function statusOf(row: TenantSummaryRow): "active" | "invited" | "read_only" | "suspended" {
  if (row.status === "suspended") return "suspended";
  if (row.plan.readOnly) return "read_only";
  return row.invited ? "invited" : "active";
}

const STATUS_BADGE = {
  active: { tone: "success", label: "Active" },
  invited: { tone: "info", label: "Invited" },
  read_only: { tone: "warning", label: "Read-only" },
  suspended: { tone: "warning", label: "Suspended" },
} as const;

/** "Trial · ends 23 Dec 2026", "Trial · ended 11 Dec 2026", or the plan name. */
function planText(plan: TenantSummaryRow["plan"]) {
  const label = planOf(plan.planKey).label;
  if (!plan.isTrial || !plan.trialLastDay) return label;
  const day = formatDate(plan.trialLastDay, "DD MMM YYYY");
  return `${label} · ${plan.readOnlyReason === "trial_ended" ? "ended" : "ends"} ${day}`;
}

function usage(used: number, max: number) {
  return (
    <span className="tabular-nums">
      {used}
      <span className="text-muted-foreground"> / {max}</span>
    </span>
  );
}

export function AccountsTable({ rows }: { rows: TenantSummaryRow[] }) {
  const router = useRouter();
  const [query, setQuery] = useState("");
  const [status, setStatus] = useState("");

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return rows.filter(
      (r) =>
        (!status || statusOf(r) === status) &&
        (!q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q)),
    );
  }, [rows, query, status]);

  return (
    <div>
      <ListToolbar>
        <SearchInput value={query} onChange={setQuery} placeholder="Search accounts…" />
        <StatusFilterSelect value={status} onChange={setStatus} options={STATUS_OPTIONS} />
      </ListToolbar>

      <ListTableCard>
        {filtered.length === 0 ? (
          <div className="px-4 py-12 text-center text-sm text-muted-foreground">
            {rows.length === 0 ? "No accounts yet." : "No accounts match your filters."}
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Status</th>
                  <th>Plan</th>
                  <th className="col-numeric">Businesses</th>
                  <th className="col-numeric">Team members</th>
                  <th>Modules</th>
                  <th className="col-numeric">Storage</th>
                  <th className="w-12" aria-label="Actions" />
                </tr>
              </thead>
              <tbody>
                {filtered.map((row) => (
                  <tr key={row.id} className="cursor-pointer" onClick={() => router.push(`/admin/tenants/${row.id}`)}>
                    <td className="py-2">
                      <Link href={`/admin/tenants/${row.id}`} className="font-medium text-foreground hover:underline" onClick={(e) => e.stopPropagation()}>
                        {row.name}
                      </Link>
                      <p className="text-xs text-muted-foreground">{row.email}</p>
                    </td>
                    <td>
                      <Badge tone={STATUS_BADGE[statusOf(row)].tone}>{STATUS_BADGE[statusOf(row)].label}</Badge>
                    </td>
                    <td className="whitespace-nowrap text-muted-foreground">{planText(row.plan)}</td>
                    <td className="col-numeric">{usage(row.businessCount, row.maxBusinesses)}</td>
                    <td className="col-numeric">{usage(row.subUsersCount, row.maxUsers)}</td>
                    <td className="text-muted-foreground">
                      {row.allowedModuleCount === null ? "All" : `${row.allowedModuleCount} of ${moduleKeys.length}`}
                    </td>
                    <td className="col-numeric text-muted-foreground">{row.storageFormatted}</td>
                    <td onClick={(e) => e.stopPropagation()} data-no-row-click>
                      <AccountActionsMenu account={{ id: row.id, name: row.name, email: row.email, status: row.status, invited: row.invited, accountStatus: row.plan.status }} />
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        )}
      </ListTableCard>
    </div>
  );
}
