import { notFound } from "next/navigation";
import { Breadcrumbs } from "@/components/breadcrumbs";
import { PageHeader } from "@/components/page-header";
import { Badge } from "@/components/ui/badge";
import { validIsoDate } from "@/core/dates";
import { formatDate } from "@/core/format";
import { requireModule } from "@/core/permissions/require-module";
import { EndOfServiceSettlement } from "@/modules/payroll/components/end-of-service-settlement";
import { END_OF_SERVICE_STATUS } from "@/modules/payroll/components/end-of-service-text";
import { getSettlement } from "@/modules/payroll/services/end-of-service-service";
import { settlementDays } from "@/modules/payroll/settlement";

export default async function EndOfServicePersonPage({ params, searchParams }: {
  params: Promise<{ businessId: string; employeeId: string }>;
  /** `lastDay`: the last working day the settlement is worked out for; `unpaid` and `unused`: days typed instead of the known ones. */
  searchParams: Promise<{ lastDay?: string; unpaid?: string; unused?: string }>;
}) {
  const { businessId, employeeId } = await params;
  const { lastDay, unpaid, unused } = await searchParams;
  const { user, access } = await requireModule(businessId, "payroll");
  const [unpaidDays, unusedDays] = [settlementDays(unpaid), settlementDays(unused)];
  const settlement = getSettlement(businessId, user.id, employeeId, validIsoDate(lastDay), { unpaidDays, unusedDays });
  if (!settlement) notFound();
  const status = END_OF_SERVICE_STATUS[settlement.status];
  return (
    <div className="page-container">
      <Breadcrumbs businessId={businessId} items={[{ label: "End of service", href: `/b/${businessId}/payroll/end-of-service` }, { label: settlement.name }]} />
      <PageHeader title={settlement.name} badges={<Badge tone={status.tone}>{settlement.status === "starting" ? `Starts ${formatDate(settlement.joiningDate)}` : status.label}</Badge>} />
      <EndOfServiceSettlement businessId={businessId} currency={access.business.currency} settlement={settlement} typed={{ unpaid: unpaidDays === undefined ? undefined : unpaid, unused: unusedDays === undefined ? undefined : unused }} />
    </div>
  );
}
