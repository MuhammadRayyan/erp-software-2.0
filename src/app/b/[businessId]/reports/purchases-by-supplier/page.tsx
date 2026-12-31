import { requireModule } from "@/core/permissions/require-module";
import { PartyTradeReportPage, type TradeReportQuery } from "@/modules/reports/trade-report-page";

export default async function PurchasesBySupplierPage({ params, searchParams }: { params: Promise<{ businessId: string }>; searchParams: Promise<TradeReportQuery> }) {
  const { businessId } = await params;
  const { user, access } = await requireModule(businessId, "purchase-reports");
  return <PartyTradeReportPage report="purchases-by-supplier" business={access.business} modules={access.modules} userId={user.id} query={await searchParams} />;
}
