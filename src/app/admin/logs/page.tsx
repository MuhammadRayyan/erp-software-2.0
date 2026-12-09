import { PageHeader } from "@/components/page-header";
import { ErrorLogTable } from "@/components/error-log-table";
import { requireSuperAdmin } from "@/core/auth/session";
import { listLogs, listLogUsers, type LogFilters } from "@/core/logging/log-query";

export const metadata = { title: "Error log | Platform admin" };

/** Errors from every business and account; search by message, person or business. */
export default async function AdminErrorLogPage({
  searchParams,
}: {
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  await requireSuperAdmin();
  const sp = await searchParams;
  const text = (key: string) => (typeof sp[key] === "string" ? (sp[key] as string) : undefined);
  const level = text("level");
  const rows = listLogs({
    userId: text("user"),
    level: level === "warn" || level === "all" ? (level as LogFilters["level"]) : "error",
    search: text("q"),
    limit: 500,
  });
  return (
    <div className="page-container space-y-5">
      <PageHeader title="Error log" />
      <ErrorLogTable rows={rows} users={listLogUsers()} showBusiness />
    </div>
  );
}
