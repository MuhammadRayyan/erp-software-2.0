import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { withMade } from "@/lib/way-back";
import { validIsoDate } from "@/core/dates";
import { requireModule } from "@/core/permissions/require-module";
import { AdvanceForm } from "@/modules/payroll/components/advance-form";
import { advanceFormData } from "@/modules/payroll/components/advance-form-data";

export const metadata = { title: "Give advance" };

export default async function NewAdvancePage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ made?: string; employeeId?: string; date?: string; amount?: string; bankAccountId?: string; reference?: string; statementLineId?: string }> }) {
  const { businessId } = await params;
  const { statementLineId, ...query } = withMade(await searchParams);
  const { user } = await requireModule(businessId, "payroll");
  const { form } = advanceFormData(businessId, user.id, { ...query, date: validIsoDate(query.date) })!;
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Advances", href: `/b/${businessId}/payroll/advances` }, { label: "Give advance" }]} />
      <PageHeader title="Give advance" />
      <AdvanceForm {...form} statementLineId={statementLineId} />
    </div>
  );
}
