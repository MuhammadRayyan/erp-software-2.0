import { PageHeader } from "@/components/page-header";
import { ErrorLogTable } from "@/components/error-log-table";
import { requireSuperAdmin } from "@/core/auth/session";
import { errorLogFilters, listLogs, listLogUsers } from "@/core/logging/log-query";
import { loadLogListParams } from "@/lib/list-query-params";

export const metadata = { title: "Error log | Platform admin" };

/** Errors from every business and account; search by message, person or business. */
export default async function AdminErrorLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSuperAdmin();
  const { rows, ...pagination } = listLogs(errorLogFilters(await loadLogListParams(searchParams)));
  return (
    <div className="page-container space-y-5">
      <PageHeader title="Error log" />
      <ErrorLogTable rows={rows} pagination={pagination} users={listLogUsers()} platform />
    </div>
  );
}
