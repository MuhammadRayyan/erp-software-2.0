import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { openableLinks } from "@/modules/accounting/services/source-links";
import { BackLink } from "@/components/back-link";
import {
  getCashFlowForecast,
  type CashFlowHorizon,
} from "@/modules/reports/cash-flow-forecast-service";
import { CashFlowForecastView } from "@/modules/reports/cash-flow-forecast-view";

export const metadata = {
  title: "Cash flow forecast",
};

export default async function CashFlowForecastPage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ horizon?: string; asOfDate?: string }>;
}) {
  const { businessId } = await params;
  const { horizon, asOfDate } = await searchParams;
  const { user, access } = await requireModule(businessId, "financials");

  const horizonDays: CashFlowHorizon =
    horizon === "60" ? 60 : horizon === "90" ? 90 : 30;

  const data = getCashFlowForecast(businessId, user.id, {
    horizonDays,
    asOfDate,
  });

  const links = openableLinks(businessId, user.id);
  const openable = <Item extends { href?: string | null }>(item: Item) => (item.href ? { ...item, href: links.open(item.href) } : item);

  return (
    <div className="page-container space-y-6">
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader title="Cash flow forecast" />

      <CashFlowForecastView
        businessId={businessId}
        data={{ ...data, inflows: data.inflows.map(openable), outflows: data.outflows.map(openable) }}
        currency={access.business.currency}
        open={{ sales: links.page("sales/invoices") !== null, purchases: links.page("purchases/invoices") !== null }}
      />
    </div>
  );
}
