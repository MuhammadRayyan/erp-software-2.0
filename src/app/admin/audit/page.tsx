import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { listAuditEvents, listAuditFilterOptions } from "@/core/admin/audit-service";
import { loadLogListParams } from "@/lib/list-query-params";
import { AuditLogTable } from "../audit-log-table";

export const metadata = { title: "Audit log | Platform admin" };

/** Append-only record of security-relevant actions; filters and pages live in the URL. */
export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSuperAdmin();
  const sp = await loadLogListParams(searchParams);
  const { rows, ...pagination } = listAuditEvents({
    search: sp.q,
    businessId: sp.business,
    actorUserId: sp.user,
    action: sp.action,
    from: sp.from,
    to: sp.to,
    sort: sp.sort,
    dir: sp.dir,
    page: sp.page,
    pageSize: sp.pageSize,
  });
  return (
    <div className="page-container space-y-5">
      <PageHeader title="Audit log" />
      <AuditLogTable rows={rows} pagination={pagination} {...listAuditFilterOptions()} />
    </div>
  );
}
