"use client";

import { useMemo, useState } from "react";
import { useRouter } from "next/navigation";
import Link from "@/components/ui/link";
import { ListToolbar, SearchInput, StatusFilterSelect } from "@/components/list-toolbar";
import { ListTableCard } from "@/components/ui/data-table";
import { EmptyState } from "@/components/empty-state";
import { Badge } from "@/components/ui/badge";
import { moduleKeys } from "@/core/permissions/module-access";
import type { TenantSummaryRow } from "@/core/admin/tenant-service";
import { AccountActionsMenu } from "./account-actions";
import { AccountStatusBadge, accountStatusOf, trialSummary } from "./admin-ui";

const STATUS_OPTIONS = [
  { value: "", label: "All statuses" },
  { value: "active", label: "Active" },
  { value: "invited", label: "Invited" },
  { value: "not_invited", label: "Not invited" },
  { value: "read_only", label: "Read-only" },
  { value: "suspended", label: "Suspended" },
];

/** "2 / 3"; a platform admin's own account has no limit, so just "2". */
function usage(used: number, max: number | null) {
  return (
    <span className="tabular-nums">
      {used}
      {max !== null && <span className="text-muted-foreground"> / {max}</span>}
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
        (!status || accountStatusOf(r) === status) &&
        (!q || r.name.toLowerCase().includes(q) || r.email.toLowerCase().includes(q)),
    );
  }, [rows, query, status]);

  return (
    <div>
      <ListToolbar>
        <SearchInput value={query} onChange={setQuery} />
        <StatusFilterSelect value={status} onChange={setStatus} options={STATUS_OPTIONS} />
      </ListToolbar>

      {filtered.length === 0 ? (
        <EmptyState title={rows.length === 0 ? "No accounts yet" : "No accounts match these filters"} />
      ) : (
        <ListTableCard>
          <div className="overflow-x-auto">
            <table className="data-table min-w-table-xl">
              <thead>
                <tr>
                  <th>Account</th>
                  <th>Status</th>
                  <th className="col-numeric">Businesses</th>
                  <th className="col-numeric">Users</th>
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
                      {row.isSuperAdmin && <Badge tone="info" className="ml-2">Platform admin</Badge>}
                      <p className="text-xs text-muted-foreground">{row.email}</p>
                    </td>
                    <td className="whitespace-nowrap">
                      <AccountStatusBadge status={accountStatusOf(row)} />
                      {trialSummary(row.plan) && <span className="ml-2 text-xs text-muted-foreground">{trialSummary(row.plan)}</span>}
                    </td>
                    <td className="col-numeric">{usage(row.businessCount, row.isSuperAdmin ? null : row.maxBusinesses)}</td>
                    <td className="col-numeric">{usage(row.subUsersCount, row.isSuperAdmin ? null : row.maxUsers)}</td>
                    <td className="text-muted-foreground">
                      {row.allowedModuleCount === null ? "All" : `${row.allowedModuleCount} of ${moduleKeys.length}`}
                    </td>
                    <td className="col-numeric text-muted-foreground">{row.storageFormatted}</td>
                    <td onClick={(e) => e.stopPropagation()} data-no-row-click>
                      {/* A platform admin is managed on the admins page. */}
                      {!row.isSuperAdmin && (
                        <AccountActionsMenu account={{ id: row.id, name: row.name, email: row.email, status: row.status, invited: row.invited, inviteSent: row.inviteSent, accountStatus: row.plan.status }} />
                      )}
                    </td>
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        </ListTableCard>
      )}
    </div>
  );
}
