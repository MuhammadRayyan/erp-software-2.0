import { payslipName } from "@/modules/documents/record-names";
import { notFound, redirect } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { PayslipForm } from "@/modules/payroll/components/payslip-form";
import { editPayslipFormData } from "@/modules/payroll/components/payslip-form-data";

export default async function EditPayslipPage({ params }: { params: Promise<{ businessId: string; payslipId: string }> }) {
  const { businessId, payslipId } = await params;
  const { user } = await requireModule(businessId, "payroll");
  const data = editPayslipFormData(businessId, user.id, payslipId);
  if (!data) notFound();
  const listHref = `/b/${businessId}/payroll/payslips`;
  const { payslip } = data.record;
  if (payslip.documentStatus === "void") redirect(`${listHref}/${payslipId}`);
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Payslips", href: listHref }, { label: payslipName(data.record.employee.name, payslip.period), href: `${listHref}/${payslipId}` }, { label: "Edit" }]} />
      <PageHeader title="Edit payslip" />
      <PayslipForm {...data.form} />
    </div>
  );
}
