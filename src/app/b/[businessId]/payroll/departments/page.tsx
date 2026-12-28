import { Breadcrumbs } from "@/components/breadcrumbs";
import { requireModule } from "@/core/permissions/require-module";
import { DepartmentManager } from "@/modules/payroll/components/department-manager";
import { listDepartments } from "@/modules/payroll/services/department-service";
import { listPreferences } from "@/modules/preferences/preference-service";
import { decodeColumnSnapshots } from "@/modules/preferences/snapshot-codec";

export const metadata = { title: "Departments" };

export default async function DepartmentsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  return (
    <div className="page-container max-w-4xl">
      <Breadcrumbs businessId={businessId} items={[{ label: "Employees", href: `/b/${businessId}/payroll/employees` }, { label: "Departments" }]} />
      <DepartmentManager businessId={businessId} departments={listDepartments(businessId, user.id)} serverSnapshot={decodeColumnSnapshots(listPreferences(businessId, user.id))["payroll-departments"]} />
    </div>
  );
}
