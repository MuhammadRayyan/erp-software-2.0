import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { validIsoDate } from "@/core/dates";
import { requireModule } from "@/core/permissions/require-module";
import { PayslipForm } from "@/modules/payroll/components/payslip-form";
import { newPayslipFormData } from "@/modules/payroll/components/payslip-form-data";

export const metadata = { title: "New payslip" };

const amount = (value: string | undefined) => (value && /^\d{1,14}$/.test(value) ? Number(value) : undefined);

export default async function NewPayslipPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  /** From the end-of-service calculator: `final`, with `gratuity` and `leave` in minor units. */
  searchParams: Promise<{ employeeId?: string; period?: string; date?: string; final?: string; gratuity?: string; leave?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user } = await requireModule(businessId, "payroll");
  const form = newPayslipFormData(businessId, user.id, { employeeId: query.employeeId, period: query.period, date: validIsoDate(query.date), final: query.final === "1", gratuityMinor: amount(query.gratuity), leaveMinor: amount(query.leave) });
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Payslips", href: `/b/${businessId}/payroll/payslips` }, { label: "New payslip" }]} />
      <PageHeader title="New payslip" />
      <PayslipForm {...form} />
    </div>
  );
}
