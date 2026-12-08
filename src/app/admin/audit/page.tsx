import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { listSystemAuditLogs } from "@/core/admin/tenant-service";
import { AuditLogTable } from "../audit-log-table";

export const metadata = { title: "Audit log | Platform admin" };

export default async function AdminAuditPage() {
  await requireSuperAdmin();
  return (
    <div className="page-container space-y-5">
      <PageHeader title="Audit log" description="Latest 500 platform events." />
      <AuditLogTable logs={listSystemAuditLogs(500)} />
    </div>
  );
}
