import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { AdvanceForm } from "@/modules/payroll/components/advance-form";
import { advanceFormData } from "@/modules/payroll/components/advance-form-data";

export const metadata = { title: "New advance" };

export default async function NewAdvancePage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ employeeId?: string }> }) {
  const { businessId } = await params;
  const { employeeId } = await searchParams;
  const { user } = await requireModule(businessId, "payroll");
  const { form } = advanceFormData(businessId, user.id, { employeeId })!;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Advances", href: `/b/${businessId}/payroll/advances` }, { label: "New advance" }]} />
      <PageHeader title="New advance" />
      <AdvanceForm {...form} />
    </div>
  );
}
