import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { EmployeeForm } from "@/modules/payroll/components/employee-form";
import { employeeFormData } from "@/modules/payroll/components/employee-form-data";

export const metadata = { title: "Edit employee" };

export default async function EditEmployeePage({ params }: { params: Promise<{ businessId: string; employeeId: string }> }) {
  const { businessId, employeeId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const data = employeeFormData(businessId, user.id, employeeId);
  if (!data) notFound();
  const listHref = `/b/${businessId}/payroll/employees`;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Employees", href: listHref }, { label: data.employee!.name, href: `${listHref}/${employeeId}` }, { label: "Edit" }]} />
      <PageHeader title="Edit employee" />
      <EmployeeForm {...data.form} />
    </div>
  );
}
