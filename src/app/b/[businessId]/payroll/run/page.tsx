import { Breadcrumbs } from "@/components/breadcrumbs";
import { getBusinessDb } from "@/core/db/business";
import { getBusinessTodayIso } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { getBaseCurrency } from "@/modules/currency/currency";
import { PayRunScreen } from "@/modules/payroll/components/pay-run-screen";
import { isPeriod } from "@/modules/payroll/payroll-periods";
import { getPayRun } from "@/modules/payroll/services/pay-run-service";

export const metadata = { title: "Pay run" };

export default async function PayRunPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<{ month?: string }> }) {
  const { businessId } = await params;
  const { month } = await searchParams;
  const { user } = await requireModule(businessId, "payroll");
  const run = getPayRun(businessId, user.id, isPeriod(month) ? month : getBusinessTodayIso().slice(0, 7));
  const currency = getBaseCurrency(getBusinessDb(businessId, user.id).sqlite);
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "Payslips", href: `/b/${businessId}/payroll/payslips` }, { label: "Pay run" }]} />
      {/* What is typed belongs to one month. */}
      <PayRunScreen key={run.period} businessId={businessId} run={run} currency={currency.code} minorUnit={currency.minor_unit} />
    </div>
  );
}
