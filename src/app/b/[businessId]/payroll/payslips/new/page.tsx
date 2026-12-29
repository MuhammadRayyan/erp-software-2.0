import { withMade } from "@/lib/way-back";
import { redirect } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { validIsoDate } from "@/core/dates";
import { requireModule } from "@/core/permissions/require-module";
import { PayslipForm } from "@/modules/payroll/components/payslip-form";
import { newPayslipFormData } from "@/modules/payroll/components/payslip-form-data";
import { settlementDays } from "@/modules/payroll/settlement";

export const metadata = { title: "New payslip" };

export default async function NewPayslipPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  /** From End of service: `final`, with the days of unpaid and of unused leave the settlement was worked out with. */
  searchParams: Promise<{ made?: string; employeeId?: string; period?: string; date?: string; final?: string; unpaid?: string; unused?: string }>;
}) {
  const { businessId } = await params;
  const query = withMade(await searchParams);
  const { user } = await requireModule(businessId, "payroll");
  const { form, isBlocked } = newPayslipFormData(businessId, user.id, { employeeId: query.employeeId, period: query.period, date: validIsoDate(query.date), final: query.final === "1", unpaidDays: settlementDays(query.unpaid), unusedDays: settlementDays(query.unused) });
  if (isBlocked) redirect(`/b/${businessId}/payroll/end-of-service/${query.employeeId}?lastDay=${query.date}`);
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Payslips", href: `/b/${businessId}/payroll/payslips` }, { label: "New payslip" }]} />
      <PageHeader title={query.final === "1" ? "Final payslip" : "New payslip"} />
      <PayslipForm {...form} />
    </div>
  );
}
