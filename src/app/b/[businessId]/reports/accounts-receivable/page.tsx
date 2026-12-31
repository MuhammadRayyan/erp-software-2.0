import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { PageHeader } from "@/components/page-header";
import { requireModule } from "@/core/permissions/require-module";
import { getFxRevaluationChange } from "@/modules/accounting/services/fx-revaluation-service";
import { getCurrencySettings } from "@/modules/currency/exchange-rate";
import { getReceivablesAging } from "@/modules/reports/aging-service";
import { AgingReportView } from "@/modules/reports/aging-report-view";
import { BackLink } from "@/components/back-link";

export default async function AccountsReceivablePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ asOf?: string; page?: string; pageSize?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "sales-reports");
  const report = getReceivablesAging(businessId, user.id, query.asOf);
  const changedRevaluations = access.modules.includes("accounting")
    ? new Set(report.tieOut.revaluations.filter((run) => getFxRevaluationChange(businessId, user.id, run.id)).map((run) => run.id))
    : null;
  const settings = getCurrencySettings(businessId, user.id);
  const minorUnits = new Map(settings.currencies.map((currency) => [currency.code, currency.minor_unit]));
  return <div className="page-container">
    <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
    <PageHeader title="Customers who owe you"><ReportExportButtons businessId={businessId} report="accounts-receivable" /></PageHeader>
    <AgingReportView businessId={businessId} userId={user.id} side="receivable" report={report} baseCurrency={access.business.currency} minorUnits={minorUnits} query={query} changedRevaluations={changedRevaluations} />
  </div>;
}
