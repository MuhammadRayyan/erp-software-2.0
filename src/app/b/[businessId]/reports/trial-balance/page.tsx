import { ReportExportButtons } from "@/components/reports/report-export-buttons";
import { PageHeader } from "@/components/page-header";
import Link from "@/components/ui/link";
import { Badge } from "@/components/ui/badge";
import { Button } from "@/components/ui/button";
import { Input } from "@/components/ui/input";
import { validIsoDate } from "@/core/dates";
import { requireModule } from "@/core/permissions/require-module";
import { formatMoney, getBusinessTodayIso } from "@/core/format";
import { getTrialBalance } from "@/modules/reports/report-service";
import { listSavedReports } from "@/modules/reports/saved-report-service";
import { sortByChart } from "@/modules/accounting/chart-layout";
import { getChartLayout } from "@/modules/accounting/services/account-group-service";
import { BackLink } from "@/components/back-link";
import { ReportDrilldownButton } from "@/components/reports/report-drilldown-button";
import { SavedReportToolbar } from "@/components/reports/saved-report-toolbar";
import { Label } from "@/components/ui/label";

export default async function TrialBalancePage({
  params,
  searchParams,
}: {
  params: Promise<{ businessId: string }>;
  searchParams: Promise<{ throughDate?: string; viewId?: string }>;
}) {
  const { businessId } = await params;
  const query = await searchParams;
  const { user, access } = await requireModule(businessId, "reports");
  const throughDate = validIsoDate(query.throughDate) ?? getBusinessTodayIso();
  const report = getTrialBalance(businessId, user.id, throughDate);
  const layout = getChartLayout(businessId, user.id);
  const accounts = sortByChart(report.accounts, layout.groups, layout.membership);
  const savedViews = listSavedReports(businessId, user.id, "trial_balance");
  const balanced = report.debitMinor === report.creditMinor;

  return (
    <div className="page-container">
      <BackLink href={`/b/${businessId}/reports`}>Reports</BackLink>
      <PageHeader
        className="flex-wrap"
        title="Trial balance"
        badges={
          <Badge tone={balanced ? "success" : "danger"}>
            {balanced ? "Balanced" : "Out of balance"}
          </Badge>
        }
      >
        <SavedReportToolbar
          businessId={businessId}
          reportType="trial_balance"
          currentConfig={{ throughDate }}
          savedViews={savedViews}
          activeViewId={query.viewId}
          basePath={`/b/${businessId}/reports/trial-balance`}
        />
        <ReportExportButtons businessId={businessId} report="trial-balance" />
      </PageHeader>
      <form className="mb-3 flex flex-wrap items-end gap-3">
        <Label className="space-y-1 text-xs font-normal text-muted-foreground">
          Through date
          <Input name="throughDate" type="date" defaultValue={throughDate} className="mt-1 w-44 text-foreground" />
        </Label>
        <Button type="submit" variant="secondary">Apply</Button>
      </form>
      <div className="data-panel overflow-x-auto">
        <table className="data-table min-w-table-md">
          <thead>
            <tr>
              <th>Account</th>
              <th>Type</th>
              <th className="text-right!">Debit</th>
              <th className="text-right!">Credit</th>
            </tr>
          </thead>
          <tbody>
            {accounts.map((account) => (
              <tr key={account.id}>
                <td>
                  <Link
                    href={`/b/${businessId}/reports/general-ledger?accountId=${encodeURIComponent(account.id)}&dateTo=${encodeURIComponent(throughDate)}`}
                    className="font-medium text-foreground hover:underline"
                  >
                    {account.name}
                  </Link>
                </td>
                <td className="capitalize text-muted-foreground">{account.type}</td>
                <td className="money text-right">
                  {account.debitMinor ? (
                    <ReportDrilldownButton
                      businessId={businessId}
                      currency={access.business.currency}
                      label={formatMoney(account.debitMinor, access.business.currency)}
                      query={{ kind: "account", accountId: account.id, dateTo: throughDate }}
                    />
                  ) : (
                    "—"
                  )}
                </td>
                <td className="money text-right">
                  {account.creditMinor ? (
                    <ReportDrilldownButton
                      businessId={businessId}
                      currency={access.business.currency}
                      label={formatMoney(account.creditMinor, access.business.currency)}
                      query={{ kind: "account", accountId: account.id, dateTo: throughDate }}
                    />
                  ) : (
                    "—"
                  )}
                </td>
              </tr>
            ))}
          </tbody>
          <tfoot>
            <tr className="border-t border-border-strong bg-surface font-semibold">
              <td colSpan={2} className="h-11 px-3">Total</td>
              <td className="money h-11 px-3 text-right">{formatMoney(report.debitMinor, access.business.currency)}</td>
              <td className="money h-11 px-3 text-right">{formatMoney(report.creditMinor, access.business.currency)}</td>
            </tr>
          </tfoot>
        </table>
      </div>
    </div>
  );
}
