import { Building2, Plus, Users } from "lucide-react";
import { EmptyState } from "@/components/empty-state";
import { ListPagination } from "@/components/list-pagination";
import { LiveRefresh } from "@/components/live-refresh";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import Link from "@/components/ui/link";
import { addDaysIso } from "@/core/dates";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { buildPreservedSearchParams, loadDirectoryListParams, sanitizePage, sanitizePageSize } from "@/lib/list-query-params";
import { CsvImportButton } from "@/modules/csv-import/csv-import-button";
import { getBaseCurrency } from "@/modules/currency/currency";
import { getCustomFieldValuesForEntities, listedCustomFields } from "@/modules/custom-fields/custom-field-service";
import { EmployeeTable } from "@/modules/payroll/components/employee-table";
import { listDepartments } from "@/modules/payroll/services/department-service";
import { EXPIRY_NOTICE_DAYS, listEmployeesPaginated } from "@/modules/payroll/services/employee-service";
import { nextOpenPeriod } from "@/modules/payroll/services/salary-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Employees" };

export default async function EmployeesPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<Record<string, string | string[] | undefined>>;
}) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const query = await loadDirectoryListParams(searchParams);
  const pageSize = sanitizePageSize(query.pageSize, 50);
  const { rows, summary, ...pagination } = listEmployeesPaginated(businessId, user.id, { ...query, page: sanitizePage(query.page), pageSize });
  const customFields = listedCustomFields(businessId, user.id, "employee");
  const customValues = rows.length && customFields.length
    ? Object.fromEntries(getCustomFieldValuesForEntities(businessId, user.id, "employee", rows.map((row) => row.id)))
    : {};
  const today = getBusinessTodayIso();
  const { sqlite } = getBusinessDb(businessId, user.id);
  const currency = getBaseCurrency(sqlite);
  const base = `/b/${businessId}/payroll`;
  const newEmployee = (
    <Button permission="create" asChild>
      <Link href={`${base}/employees/new`}><Plus className="size-4" /> New employee</Link>
    </Button>
  );

  return (
    <div className="page-container">
      <LiveRefresh />
      <PageHeader title="Employees">
        <CsvImportButton businessId={businessId} type="employees" />
        <Button asChild variant="secondary"><Link href={`${base}/departments`}><Building2 className="size-4" /> Departments</Link></Button>
        {newEmployee}
      </PageHeader>
      {summary.unfilteredTotal > 0 ? (
        <EmployeeTable
          businessId={businessId}
          currency={currency.code}
          minorUnit={currency.minor_unit}
          today={today}
          nextPeriod={nextOpenPeriod(sqlite)}
          expiringBefore={addDaysIso(today, EXPIRY_NOTICE_DAYS)}
          employees={rows}
          summary={summary}
          departments={listDepartments(businessId, user.id).map((row) => ({ value: row.id, label: row.name }))}
          customFields={customFields}
          customValues={customValues}
          serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["employees"]}
          footer={<ListPagination pathname={`${base}/employees`} searchParams={buildPreservedSearchParams({ q: query.q, status: query.status, departmentId: query.departmentId, sort: query.sort, dir: query.sort ? query.dir : undefined, pageSize })} info={pagination} />}
        />
      ) : (
        <EmptyState icon={<Users className="mx-auto mb-3 size-7 text-muted-foreground" />} title="No employees yet" action={newEmployee} />
      )}
    </div>
  );
}
