import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { formatDate } from "@/core/format";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getReceivablesAging } from "@/modules/reports/aging-service";
import { AgingReportView } from "@/modules/reports/aging-report-view";
import { BackLink } from "@/components/back-link";

export default async function AccountsReceivablePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ asOf?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "reports");
  const report = getReceivablesAging(businessId, user.id, query.asOf);
  const settings = getCurrencySettings(businessId, user.id);
  const minorUnits = new Map(settings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  return <div className="page-container">
    <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
    <PageHeader title="Accounts receivable" description={<>Aged as of {formatDate(report.asOfDate)}. Foreign open amounts stay in document currency; carrying amounts and totals are shown in {access.business.currency}.</>} />
    <AgingReportView businessId={businessId} side="receivable" report={report} baseCurrency={access.business.currency} minorUnits={minorUnits} />
  </div>;
}
