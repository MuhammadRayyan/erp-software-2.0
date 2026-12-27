import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { DepartmentManager } from "@/modules/payroll/components/department-manager";
import { listDepartments } from "@/modules/payroll/services/department-service";

export const metadata = { title: "Departments" };

export default async function DepartmentsPage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  return (
    <div className="page-container max-w-4xl">
      <Breadcrumbs businessId={businessId} items={[{ label: "Employees", href: `/b/${businessId}/payroll/employees` }, { label: "Departments" }]} />
      <PageHeader title="Departments" />
      <DepartmentManager businessId={businessId} departments={listDepartments(businessId, user.id)} />
    </div>
  );
}
