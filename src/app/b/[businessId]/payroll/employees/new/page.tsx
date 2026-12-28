import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { EmployeeForm } from "@/modules/payroll/components/employee-form";
import { employeeFormData } from "@/modules/payroll/components/employee-form-data";

export const metadata = { title: "New employee" };

export default async function NewEmployeePage({ params }: { params: Promise<{ businessId: string }> }) {
  const { businessId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const { form } = employeeFormData(businessId, user.id)!;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Employees", href: `/b/${businessId}/payroll/employees` }, { label: "New employee" }]} />
      <PageHeader title="New employee" />
      <EmployeeForm {...form} />
    </div>
  );
}
