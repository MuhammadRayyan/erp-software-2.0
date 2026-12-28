import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { validIsoDate } from "@/core/dates";
import { requireModule } from "@/core/permissions/require-module";
import { EndOfServiceSettlement } from "@/modules/payroll/components/end-of-service-settlement";
import { END_OF_SERVICE_STATUS } from "@/modules/payroll/components/end-of-service-text";
import { getSettlement } from "@/modules/payroll/services/end-of-service-service";

export const metadata = { title: "End of service" };

export default async function EndOfServicePersonPage({ params, searchParams }: {
  params: Promise<{ businessId: string; employeeId: string }>;
  /** `lastDay`: the last working day the settlement is worked out for. */
  searchParams: Promise<{ lastDay?: string }>;
}) {
  const { businessId, employeeId } = await params;
  const { user, access } = await requireModule(businessId, "payroll");
  const settlement = getSettlement(businessId, user.id, employeeId, validIsoDate((await searchParams).lastDay));
  if (!settlement) notFound();
  const status = END_OF_SERVICE_STATUS[settlement.status];
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "End of service", href: `/b/${businessId}/payroll/end-of-service` }, { label: settlement.name }]} />
      <PageHeader title={settlement.name} badges={<Badge tone={status.tone}>{status.label}</Badge>} />
      <EndOfServiceSettlement businessId={businessId} currency={access.business.currency} settlement={settlement} />
    </div>
  );
}
