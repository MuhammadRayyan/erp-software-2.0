import { redirect } from "next/navigation";
import { requireSuperAdmin } from "@/core/auth/session";
import { formatBytes, getAdminOverviewStats, listTenantsWithStats } from "@/core/admin/tenant-service";
import { AccountsTable } from "./accounts-table";
import { CreateTenantDialog } from "./create-tenant-dialog";
import { SummaryStrip } from "./admin-ui";
import { PageHeader } from "@/components/page-header";

export const metadata = { title: "Accounts | Platform admin" };

export default async function AdminAccountsPage({
  searchParams,
}: {
  searchParams?: Promise<{ tab?: string }>;
}) {
  await requireSuperAdmin();
  const params = searchParams ? await searchParams : {};
  // Old links used ?tab=…; keep them working.
  if (params.tab === "audit") redirect("/admin/audit");

  const stats = getAdminOverviewStats();
  const rows = listTenantsWithStats();
  // Platform admins' own accounts are listed first and counted; only the others can be invited.
  const clients = rows.filter((r) => !r.isSuperAdmin);
  const invited = clients.filter((r) => r.invited && r.status !== "suspended").length;

  return (
    <div className="page-container space-y-5">
      <PageHeader
        title="Accounts"
        meta={<div className="mt-2">
          <SummaryStrip
            items={[
              { label: rows.length === 1 ? "account" : "accounts", value: rows.length },
              ...(invited ? [{ label: "invited", value: invited }] : []),
              ...(stats.suspendedTenantsCount ? [{ label: "suspended", value: stats.suspendedTenantsCount }] : []),
              { label: stats.totalBusinessesCount === 1 ? "business" : "businesses", value: stats.totalBusinessesCount },
              { label: stats.totalUsersCount === 1 ? "user" : "users", value: stats.totalUsersCount },
              { label: "storage", value: formatBytes(stats.totalStorageBytes) },
            ]}
          />
        </div>}
      >
        <CreateTenantDialog />
      </PageHeader>

      <AccountsTable rows={rows} />
    </div>
  );
}
