import { PageHeader } from "@/components/page-header";
import { requireSuperAdmin } from "@/core/auth/session";
import { listAuditEvents, listAuditFilterOptions } from "@/core/admin/audit-service";
import { AuditLogTable } from "../audit-log-table";

export const metadata = { title: "Audit log | Platform admin" };

/** Append-only record of security-relevant actions; filters and pages live in the URL. */
export default async function AdminAuditPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const text = (key: string) => (typeof sp[key] === "string" ? (sp[key] as string) : undefined);
  const filters = {
    businessId: text("business"),
    actorUserId: text("actor"),
    action: text("action"),
    page: Number(text("page") ?? 1),
    pageSize: Number(text("pageSize") ?? 50),
  };
  const result = listAuditEvents(filters);
  const options = listAuditFilterOptions();
  return (
    <div className="page-container space-y-5">
      <PageHeader title="Audit log" />
      <AuditLogTable
        rows={result.rows}
        pagination={{ page: result.page, pageSize: result.pageSize, total: result.total, totalPages: result.pageCount }}
        businesses={options.businesses}
        actors={options.actors}
      />
    </div>
  );
}
