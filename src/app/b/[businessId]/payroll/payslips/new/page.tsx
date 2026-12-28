import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Button } from "@/components/ui/button";
import { Callout } from "@/components/ui/callout";
import Link from "@/components/ui/link";
import { validIsoDate } from "@/core/dates";
import { formatDate } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { PayslipForm } from "@/modules/payroll/components/payslip-form";
import { newPayslipFormData } from "@/modules/payroll/components/payslip-form-data";

export const metadata = { title: "New payslip" };

const days = (value: string | undefined) => (value && /^\d{1,4}(\.\d{1,2})?$/.test(value) ? Number(value) : undefined);

export default async function NewPayslipPage({ params, searchParams }: {
  params: Promise<{ businessId: string }>;
  /** From End of service: `final`, with the days of unpaid and of unused leave the settlement was worked out with. */
  searchParams: Promise<{ employeeId?: string; period?: string; date?: string; final?: string; unpaid?: string; unused?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user } = await requireModule(businessId, "payroll");
  const { form, correctInstead } = newPayslipFormData(businessId, user.id, { employeeId: query.employeeId, period: query.period, date: validIsoDate(query.date), final: query.final === "1", unpaidDays: days(query.unpaid), unusedDays: days(query.unused) });
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Payslips", href: `/b/${businessId}/payroll/payslips` }, { label: "New payslip" }]} />
      <PageHeader title={query.final === "1" ? "Final payslip" : "New payslip"} />
      {correctInstead ? (
        <Callout tone="warning">
          <p>{correctInstead.number} already paid more for this month than is due up to {formatDate(query.date!)}. Edit it so that it pays only the days up to then.</p>
          <Button permission={["edit", "post"]} asChild size="sm" className="mt-3"><Link href={`/b/${businessId}/payroll/payslips/${correctInstead.id}/edit`}>Edit {correctInstead.number}</Link></Button>
        </Callout>
      ) : <PayslipForm {...form} />}
    </div>
  );
}
